//go:build darwin

package darwin

import (
	"bytes"
	"encoding/binary"
	"net/netip"

	"golang.org/x/sys/unix"
)

const (
	// LP64, #pragma pack(4): XNU bsd/netinet/in_pcb.h and
	// bsd/sys/socketvar.h. in_pcblist.c rounds records up to eight bytes.
	pcbGenerationSize = 24
	pcbRecordSize     = 104
	pcbRemotePort     = 16
	pcbLocalPort      = 18
	pcbIPFlags        = 44
	pcbRemoteAddr     = 48
	pcbLocalAddr      = 64
	pcbKind           = 0x10
	pcbSocketKind     = 0x01
	pcbSocketSize     = 104
	pcbSocketHandle   = 8
	pcbSocketProtocol = 36
	pcbSocketLastPID  = 68
)

type pcbCandidate struct {
	pid    int32
	socket uint64
}

// pcbSnapshotCandidate returns an authoritative miss or the most recent
// accessor to verify. A false result leaves attribution to the FD scan.
func pcbSnapshotCandidate(protocol uint32, local, remote netip.AddrPort) (pcbCandidate, bool) {
	name := "net.inet.tcp.pcblist_n"
	if protocol == unix.IPPROTO_UDP {
		name = "net.inet.udp.pcblist_n"
	}
	snapshot, err := unix.SysctlRaw(name)
	if err != nil {
		return pcbCandidate{}, false
	}
	return pcbListCandidate(snapshot, protocol, local, remote)
}

func pcbListCandidate(snapshot []byte, protocol uint32, local, remote netip.AddrPort) (pcbCandidate, bool) {
	word := binary.NativeEndian.Uint32
	if len(snapshot) < pcbGenerationSize || word(snapshot) != pcbGenerationSize {
		return pcbCandidate{}, false
	}
	header := snapshot[:pcbGenerationSize]
	count := word(header[4:])
	records := snapshot[pcbGenerationSize:]
	if len(records) == 0 {
		return pcbCandidate{}, count == 0
	}
	if len(records) < pcbGenerationSize {
		return pcbCandidate{}, false
	}
	footer := records[len(records)-pcbGenerationSize:]
	if !bytes.Equal(header, footer) {
		return pcbCandidate{}, false
	}
	var seen uint32
	var candidate pcbCandidate
	var wantSocket, matches bool
	for records = records[:len(records)-pcbGenerationSize]; len(records) > 0; {
		if len(records) < 8 {
			return pcbCandidate{}, false
		}
		size := int(word(records))
		aligned := (size + 7) &^ 7
		if size < 8 || aligned > len(records) {
			return pcbCandidate{}, false
		}
		kind := word(records[4:])
		if wantSocket {
			if kind != pcbSocketKind || size != pcbSocketSize {
				return pcbCandidate{}, false
			}
			if matches {
				pid := int32(word(records[pcbSocketLastPID:]))
				socket := binary.NativeEndian.Uint64(records[pcbSocketHandle:])
				next := pcbCandidate{pid, socket}
				if word(records[pcbSocketProtocol:]) != protocol || pid <= 0 || socket == 0 ||
					(candidate.pid != 0 && candidate != next) {
					return pcbCandidate{}, false
				}
				candidate = next
			}
			wantSocket = false
		} else if kind == pcbKind {
			if size != pcbRecordSize {
				return pcbCandidate{}, false
			}
			matches = matchPCBEndpoints(protocol, local, remote, records[pcbIPFlags],
				records[pcbLocalPort:], records[pcbRemotePort:], records[pcbLocalAddr:], records[pcbRemoteAddr:])
			wantSocket = true
			seen++
		}
		records = records[aligned:]
	}
	return candidate, !wantSocket && seen == count
}
