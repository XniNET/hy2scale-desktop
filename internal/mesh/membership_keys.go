package mesh

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hpke"
	"crypto/rand"
	"crypto/sha256"
	"crypto/sha512"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"math/big"
	"slices"
)

const epochSealSize = 32 + 32 + 16

type GroupKey [32]byte

type SealedEpochKey struct {
	Recipient  DeviceID `json:"recipient" yaml:"recipient"`
	Ciphertext []byte   `json:"ciphertext" yaml:"ciphertext"`
}

type MembershipEpoch struct {
	Number     uint64           `json:"number" yaml:"number"`
	Commitment MembershipHash   `json:"commitment" yaml:"commitment"`
	Seals      []SealedEpochKey `json:"seals" yaml:"seals"`
}

func NewGroupKey() GroupKey {
	var key GroupKey
	rand.Read(key[:])
	return key
}

func EpochKeyCommitment(network RoomID, epoch uint64, key GroupKey) MembershipHash {
	input := append([]byte(membershipDomain+"epoch-key\x00"), network[:]...)
	input = binary.BigEndian.AppendUint64(input, epoch)
	input = append(input, key[:]...)
	defer clear(input)
	return sha256.Sum256(input)
}

func ValidateEpochKey(network RoomID, epoch uint64, commitment MembershipHash, key GroupKey) bool {
	actual := EpochKeyCommitment(network, epoch, key)
	return epoch != 0 && key != (GroupKey{}) && subtle.ConstantTimeCompare(actual[:], commitment[:]) == 1
}

// Ed25519ToX25519Public maps the public Edwards point to its Montgomery u coordinate (RFC 7748).
func Ed25519ToX25519Public(public ed25519.PublicKey) (*ecdh.PublicKey, error) {
	if len(public) != ed25519.PublicKeySize {
		return nil, errors.New("invalid Ed25519 public key length")
	}
	encoded := slices.Clone([]byte(public))
	encoded[31] &= 127
	slices.Reverse(encoded)
	edwardsY := new(big.Int).SetBytes(encoded)
	prime := new(big.Int).Lsh(big.NewInt(1), 255)
	prime.Sub(prime, big.NewInt(19))
	one := big.NewInt(1)
	inverse := new(big.Int).ModInverse(new(big.Int).Sub(one, edwardsY), prime)
	if edwardsY.Cmp(prime) >= 0 || inverse == nil {
		return nil, errors.New("invalid Ed25519 public key")
	}
	montgomeryU := new(big.Int).Add(one, edwardsY)
	montgomeryU.Mul(montgomeryU, inverse).Mod(montgomeryU, prime)
	square := new(big.Int).Mul(montgomeryU, montgomeryU)
	rhs := new(big.Int).Add(montgomeryU, big.NewInt(486662))
	rhs.Mul(rhs, square).Add(rhs, montgomeryU).Mod(rhs, prime)
	if big.Jacobi(rhs, prime) != 1 {
		return nil, errors.New("invalid Ed25519 curve point")
	}
	montgomeryU.FillBytes(encoded)
	slices.Reverse(encoded)
	converted, err := ecdh.X25519().NewPublicKey(encoded)
	if err != nil {
		return nil, err
	}
	probe, err := ecdh.X25519().NewPrivateKey(make([]byte, 32))
	if err != nil {
		return nil, err
	}
	if _, err := probe.ECDH(converted); err != nil {
		return nil, errors.New("small-order Ed25519 public key")
	}
	return converted, nil
}

func Ed25519ToX25519Private(private ed25519.PrivateKey) (*ecdh.PrivateKey, error) {
	if _, err := MembershipDeviceID(private); err != nil {
		return nil, err
	}
	digest := sha512.Sum512(private[:ed25519.SeedSize])
	defer clear(digest[:])
	digest[0] &= 248
	digest[31] &= 127
	digest[31] |= 64
	return ecdh.X25519().NewPrivateKey(digest[:32])
}

func epochSealInfo(network RoomID, epoch uint64, commitment MembershipHash, recipient DeviceID) []byte {
	info := append([]byte(membershipDomain+"sealed-epoch-key\x00"), network[:]...)
	info = binary.BigEndian.AppendUint64(info, epoch)
	info = append(info, commitment[:]...)
	return append(info, recipient...)
}

func SealEpochKey(network RoomID, epoch uint64, recipient DeviceID, key GroupKey) (SealedEpochKey, error) {
	public, ok := parseDevice(recipient)
	if !ok || epoch == 0 || key == (GroupKey{}) {
		return SealedEpochKey{}, errors.New("invalid recipient or epoch key")
	}
	converted, err := Ed25519ToX25519Public(public)
	if err != nil {
		return SealedEpochKey{}, err
	}
	hpkePublic, err := hpke.NewDHKEMPublicKey(converted)
	if err != nil {
		return SealedEpochKey{}, err
	}
	defer clear(key[:])
	info := epochSealInfo(network, epoch, EpochKeyCommitment(network, epoch, key), recipient)
	ciphertext, err := hpke.Seal(hpkePublic, hpke.HKDFSHA256(), hpke.AES256GCM(), info, key[:])
	if err != nil {
		return SealedEpochKey{}, err
	}
	return SealedEpochKey{Recipient: recipient, Ciphertext: ciphertext}, nil
}

func OpenEpochKey(network RoomID, epoch uint64, commitment MembershipHash, seal SealedEpochKey, private ed25519.PrivateKey) (GroupKey, error) {
	recipient, err := MembershipDeviceID(private)
	if err != nil || recipient != seal.Recipient || len(seal.Ciphertext) != epochSealSize || epoch == 0 {
		return GroupKey{}, errors.New("invalid epoch key recipient or seal")
	}
	converted, err := Ed25519ToX25519Private(private)
	if err != nil {
		return GroupKey{}, err
	}
	hpkePrivate, err := hpke.NewDHKEMPrivateKey(converted)
	if err != nil {
		return GroupKey{}, err
	}
	info := epochSealInfo(network, epoch, commitment, recipient)
	plain, err := hpke.Open(hpkePrivate, hpke.HKDFSHA256(), hpke.AES256GCM(), info, seal.Ciphertext)
	defer clear(plain)
	if err != nil || len(plain) != len(GroupKey{}) {
		return GroupKey{}, errors.New("invalid epoch key ciphertext")
	}
	key := GroupKey(plain)
	if !ValidateEpochKey(network, epoch, commitment, key) {
		return GroupKey{}, errors.New("epoch key commitment mismatch")
	}
	return key, nil
}

func MembershipDerive(label string, room RoomID, key []byte) [32]byte {
	hash := sha256.New()
	hash.Write([]byte(membershipDomain + label + "\x00"))
	hash.Write(room[:])
	hash.Write(key)
	var output [32]byte
	copy(output[:], hash.Sum(nil))
	return output
}

func (invite Invite) LobbyID() RoomID {
	return MembershipLobbyID(invite.NetworkID, invite.Founder)
}

func MembershipLobbyID(room RoomID, founder DeviceID) RoomID {
	public, valid := parseDevice(founder)
	if !valid {
		return RoomID{}
	}
	return RoomID(MembershipDerive("lobby", room, public))
}
