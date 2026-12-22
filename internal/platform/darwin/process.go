//go:build darwin

package darwin

import (
	"bytes"
	"encoding/binary"
	"net/netip"
	"path/filepath"
	"sync"

	"github.com/ebitengine/purego"
	"github.com/xninet/hy2scale-desktop/internal/platform"
	"golang.org/x/sys/unix"
)

var _ platform.ProcessFinder = (*darwinPlatform)(nil)

const (
	procAllPIDs      = 1
	procPIDListFDs   = 1
	procPIDFDSocket  = 3
	procFDTypeSocket = 2
	procPathMax      = 4096
	procListMax      = 1 << 20
	procFDStatus     = 4
	procFDShared     = 1

	// LP64 socket_fdinfo, socket_info and in_sockinfo in XNU bsd/sys/proc_info.h.
	// For SOCKINFO_TCP, tcp_sockinfo starts with the same in_sockinfo.
	socketHandle     = 160
	socketProtocol   = 180
	socketFamily     = 184
	socketKind       = 256
	socketIN         = 1
	socketTCP        = 2
	socketRemotePort = 264
	socketLocalPort  = 268
	socketIPFlags    = 288
	socketRemoteAddr = 296
	socketLocalAddr  = 312
	socketInfoPrefix = 328
	inpIPv4          = 1
	inpIPv6          = 2
)

type procFD struct {
	fd   int32
	kind uint32
}

type procAPI struct {
	listPIDs func(uint32, uint32, *int32, int32) int32
	pidInfo  func(int32, int32, uint64, *procFD, int32) int32
	fdInfo   func(int32, int32, int32, *byte, int32) int32
	pidPath  func(int32, *byte, uint32) int32
	// responsible: the process macOS holds responsible for another (the one
	// its privacy prompts name); not a public API, so it may be missing.
	responsible func(int32) int32
}

var processLib = sync.OnceValue(func() *procAPI {
	library, err := purego.Dlopen("/usr/lib/libproc.dylib", purego.RTLD_NOW|purego.RTLD_LOCAL)
	if err != nil {
		return nil
	}
	api := new(procAPI)
	for _, symbol := range []struct {
		name string
		fn   any
	}{
		{"proc_listpids", &api.listPIDs},
		{"proc_pidinfo", &api.pidInfo},
		{"proc_pidfdinfo", &api.fdInfo},
		{"proc_pidpath", &api.pidPath},
	} {
		address, err := purego.Dlsym(library, symbol.name)
		if err != nil {
			_ = purego.Dlclose(library)
			return nil
		}
		purego.RegisterFunc(symbol.fn, address)
	}
	if address, err := purego.Dlsym(purego.RTLD_DEFAULT, "responsibility_get_pid_responsible_for_pid"); err == nil {
		purego.RegisterFunc(&api.responsible, address)
	}
	return api
})

// FindProcess matches both TCP endpoints but only the UDP local endpoint, so a
// cached UDP result is independent of the peer. Do not guess when multiple
// visible PIDs match. Snapshots can race, and other users' FDs need privileges.
func (*darwinPlatform) FindProcess(network string, local, remote netip.AddrPort) (platform.Process, bool) {
	var protocol uint32
	switch network {
	case "tcp", "tcp4", "tcp6":
		protocol = unix.IPPROTO_TCP
	case "udp", "udp4", "udp6":
		protocol = unix.IPPROTO_UDP
	default:
		return platform.Process{}, false
	}
	localIP := local.Addr().Unmap()
	if !validProcessEndpoint(localIP, local.Port()) ||
		(network[len(network)-1] == '4' && !localIP.Is4()) ||
		(network[len(network)-1] == '6' && !localIP.Is6()) {
		return platform.Process{}, false
	}
	local = netip.AddrPortFrom(localIP, local.Port())
	if protocol == unix.IPPROTO_TCP {
		remoteIP := remote.Addr().Unmap()
		if !validProcessEndpoint(remoteIP, remote.Port()) || remoteIP.Is4() != localIP.Is4() {
			return platform.Process{}, false
		}
		remote = netip.AddrPortFrom(remoteIP, remote.Port())
	}
	candidate, usable := pcbSnapshotCandidate(protocol, local, remote)
	if usable && candidate.pid == 0 {
		return platform.Process{}, false
	}
	api := processLib()
	if api == nil {
		return platform.Process{}, false
	}
	if usable {
		if process, ok := api.verifyCandidate(candidate, protocol, local, remote); ok {
			return process, true
		}
	}
	return api.scanProcessSockets(protocol, local, remote)
}

func (api *procAPI) verifyCandidate(candidate pcbCandidate, protocol uint32, local, remote netip.AddrPort) (platform.Process, bool) {
	fds, count := api.readFDs(candidate.pid, make([]procFD, 128))
	if count <= 0 {
		return platform.Process{}, false
	}
	var socket [1024]byte
	for _, descriptor := range fds[:count] {
		if descriptor.kind != procFDTypeSocket {
			continue
		}
		matches := func() bool {
			return api.fdInfo(candidate.pid, descriptor.fd, procPIDFDSocket, &socket[0], int32(len(socket))) >= socketInfoPrefix &&
				binary.NativeEndian.Uint64(socket[socketHandle:]) == candidate.socket &&
				binary.NativeEndian.Uint32(socket[procFDStatus:])&procFDShared == 0 &&
				matchProcessSocket(socket[:], protocol, local, remote)
		}
		if matches() {
			process := api.processDetails(candidate.pid)
			return process, matches()
		}
	}
	return platform.Process{}, false
}

func (api *procAPI) scanProcessSockets(protocol uint32, local, remote netip.AddrPort) (platform.Process, bool) {
	size := api.listPIDs(procAllPIDs, 0, nil, 0)
	if size <= 0 || size > procListMax*4 {
		return platform.Process{}, false
	}
	pids := make([]int32, int(size)/4+32)
	pids, pidCount := readProcList(pids, 4, func(buffer *int32, size int32) int32 {
		return api.listPIDs(procAllPIDs, 0, buffer, size)
	})
	if pidCount <= 0 {
		return platform.Process{}, false
	}
	fds := make([]procFD, 128)
	var socket [1024]byte
	var bestPID, bestFD int32
	for _, pid := range pids[:pidCount] {
		if pid <= 0 {
			continue
		}
		var fdCount int
		fds, fdCount = api.readFDs(pid, fds)
		if fdCount < 0 {
			return platform.Process{}, false
		}
		for _, fd := range fds[:fdCount] {
			if fd.kind != procFDTypeSocket || api.fdInfo(pid, fd.fd, procPIDFDSocket, &socket[0], int32(len(socket))) < socketInfoPrefix {
				continue
			}
			if matchProcessSocket(socket[:], protocol, local, remote) {
				if bestPID != 0 && pid != bestPID {
					return platform.Process{}, false
				}
				bestPID, bestFD = pid, fd.fd
			}
		}
	}
	if bestPID == 0 {
		return platform.Process{}, false
	}
	process := api.processDetails(bestPID)
	if api.fdInfo(bestPID, bestFD, procPIDFDSocket, &socket[0], int32(len(socket))) < socketInfoPrefix ||
		!matchProcessSocket(socket[:], protocol, local, remote) {
		return platform.Process{}, false
	}
	return process, true
}

func (api *procAPI) readFDs(pid int32, fds []procFD) ([]procFD, int) {
	return readProcList(fds, 8, func(buffer *procFD, size int32) int32 {
		return api.pidInfo(pid, procPIDListFDs, 0, buffer, size)
	})
}

// processDetails names the program of pid and the app it belongs to.
func (api *procAPI) processDetails(pid int32) platform.Process {
	process := api.program(pid)
	var responsible platform.Process
	if api.responsible != nil {
		if owner := api.responsible(pid); owner > 0 && owner != pid {
			responsible = api.program(owner)
		}
	}
	return platform.MacOwner(process, responsible)
}

func (api *procAPI) program(pid int32) platform.Process {
	process := platform.Process{PID: int(pid)}
	process.Path = procArgsPath(pid)
	if process.Path == "" {
		var pathBuffer [procPathMax]byte
		if pathLen := api.pidPath(pid, &pathBuffer[0], procPathMax); pathLen > 0 && pathLen < procPathMax {
			process.Path = string(pathBuffer[:pathLen])
		}
	}
	process.Path = platform.MacAppPath(process.Path)
	if process.Path != "" {
		process.Name = filepath.Base(process.Path)
	}
	return process
}

// kern.procargs2 prefixes the saved executable path with a native int argc.
// Do not inspect or expose the arguments or environment trailing the path.
func procArgsPath(pid int32) string {
	const argcSize = 4
	data, err := unix.SysctlRaw("kern.procargs2", int(pid))
	if err != nil || len(data) <= argcSize || data[argcSize] != '/' {
		return ""
	}
	path := data[argcSize:]
	if end := bytes.IndexByte(path, 0); end > 0 && end < procPathMax {
		return string(path[:end])
	}
	return ""
}

// readProcList grows a full snapshot, or returns -1 if it cannot fit the limit.
func readProcList[T any](items []T, itemSize int32, read func(*T, int32) int32) ([]T, int) {
	for len(items) <= procListMax {
		capacity := int32(len(items)) * itemSize
		used := read(&items[0], capacity)
		if used <= 0 || used%itemSize != 0 {
			return items, 0
		}
		if used < capacity {
			return items, int(used / itemSize)
		}
		items = make([]T, len(items)*2)
	}
	return items, -1
}

func validProcessEndpoint(address netip.Addr, port uint16) bool {
	return port != 0 && address.IsValid() && !address.IsUnspecified() &&
		address.Zone() == "" && !(address.Is6() && address.IsLinkLocalUnicast())
}

func matchProcessSocket(info []byte, protocol uint32, local, remote netip.AddrPort) bool {
	word := binary.NativeEndian.Uint32
	family := word(info[socketFamily:])
	kind := word(info[socketKind:])
	if word(info[socketProtocol:]) != protocol || (family != unix.AF_INET && family != unix.AF_INET6) ||
		(local.Addr().Is6() && family != unix.AF_INET6) ||
		(protocol == unix.IPPROTO_TCP && kind != socketTCP) || (protocol == unix.IPPROTO_UDP && kind != socketIN) {
		return false
	}
	// Both supported Darwin architectures are little-endian. XNU assigns a
	// network-order uint16_t port to each native-order int in in_sockinfo.
	return matchPCBEndpoints(protocol, local, remote, info[socketIPFlags],
		info[socketLocalPort:], info[socketRemotePort:],
		info[socketLocalAddr:], info[socketRemoteAddr:])
}

func matchPCBEndpoints(protocol uint32, local, remote netip.AddrPort, flags byte, localPort, remotePort, localAddr, remoteAddr []byte) bool {
	if binary.BigEndian.Uint16(localPort) != local.Port() {
		return false
	}
	address := func(raw []byte) netip.Addr {
		if local.Addr().Is4() {
			if flags&inpIPv4 == 0 {
				return netip.Addr{}
			}
			return netip.AddrFrom4([4]byte(raw[12:16]))
		}
		if flags&inpIPv6 == 0 {
			return netip.Addr{}
		}
		return netip.AddrFrom16([16]byte(raw[:16]))
	}
	bound := address(localAddr)
	if protocol == unix.IPPROTO_UDP {
		return bound == local.Addr() || bound.IsUnspecified()
	}
	return bound == local.Addr() && address(remoteAddr) == remote.Addr() &&
		binary.BigEndian.Uint16(remotePort) == remote.Port()
}
