package overlay

import (
	"crypto/ecdh"
	"crypto/ed25519"

	"github.com/xninets/hy2scale-desktop/internal/mesh"
)

type (
	GroupKey        = mesh.GroupKey
	SealedEpochKey  = mesh.SealedEpochKey
	MembershipEpoch = mesh.MembershipEpoch
)

func NewGroupKey() GroupKey { return mesh.NewGroupKey() }

func EpochKeyCommitment(network RoomID, epoch uint64, key GroupKey) MembershipHash {
	return mesh.EpochKeyCommitment(network, epoch, key)
}

func ValidateEpochKey(network RoomID, epoch uint64, commitment MembershipHash, key GroupKey) bool {
	return mesh.ValidateEpochKey(network, epoch, commitment, key)
}

func Ed25519ToX25519Public(public ed25519.PublicKey) (*ecdh.PublicKey, error) {
	return mesh.Ed25519ToX25519Public(public)
}

func Ed25519ToX25519Private(private ed25519.PrivateKey) (*ecdh.PrivateKey, error) {
	return mesh.Ed25519ToX25519Private(private)
}

func SealEpochKey(network RoomID, epoch uint64, recipient DeviceID, key GroupKey) (SealedEpochKey, error) {
	return mesh.SealEpochKey(network, epoch, recipient, key)
}

func OpenEpochKey(network RoomID, epoch uint64, commitment MembershipHash, seal SealedEpochKey, private ed25519.PrivateKey) (GroupKey, error) {
	return mesh.OpenEpochKey(network, epoch, commitment, seal, private)
}

func membershipDerive(label string, room RoomID, key []byte) [32]byte {
	return mesh.MembershipDerive(label, room, key)
}
