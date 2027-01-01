//go:build windows

package windows

import (
	"encoding/binary"
	"net"
	"net/netip"
	"path/filepath"
	"strconv"
	"strings"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/FrankoonG/hy2scale/clientkit/platform"
)

var (
	processIPHelperDLL      = windows.NewLazySystemDLL("iphlpapi.dll")
	procGetExtendedTCPTable = processIPHelperDLL.NewProc("GetExtendedTcpTable")
	procGetExtendedUDPTable = processIPHelperDLL.NewProc("GetExtendedUdpTable")
)

const (
	tcpTableOwnerPIDAll = 5
	udpTableOwnerPID    = 1
	tcpStateListen      = 2
	maxOwnerTableSize   = 64 << 20
)

var _ platform.ProcessFinder = (*plat)(nil)

func (*plat) FindProcess(network string, local, remote netip.AddrPort) (platform.Process, bool) {
	if !local.IsValid() || local.Port() == 0 {
		return platform.Process{}, false
	}
	local = netip.AddrPortFrom(local.Addr().Unmap(), local.Port())
	remote = netip.AddrPortFrom(remote.Addr().Unmap(), remote.Port())
	ipv6 := local.Addr().Is6()
	if (strings.HasSuffix(network, "4") && ipv6) || (strings.HasSuffix(network, "6") && !ipv6) {
		return platform.Process{}, false
	}
	var tcp bool
	switch network {
	case "tcp", "tcp4", "tcp6":
		tcp = true
		if !remote.IsValid() || remote.Port() == 0 || ipv6 != remote.Addr().Is6() {
			return platform.Process{}, false
		}
	case "udp", "udp4", "udp6":
	default:
		return platform.Process{}, false
	}
	localScope, ok := processScope(local.Addr())
	if !ok {
		return platform.Process{}, false
	}
	var remoteScope uint32
	if tcp {
		remoteScope, ok = processScope(remote.Addr())
		if !ok {
			return platform.Process{}, false
		}
	}
	pid := socketOwner(tcp, ipv6, local, remote, localScope, remoteScope)
	if pid == 0 {
		return platform.Process{}, false
	}
	process := platform.Process{PID: int(pid), Path: processImagePath(pid)}
	if process.Path != "" {
		process.Name = programName(process.Path)
	}
	setOwner(&process)
	return process, true
}

// setOwner fills in the app p belongs to.
func setOwner(p *platform.Process) {
	p.App, p.AppPath = p.Name, p.Path
	if p.Path != "" {
		p.App = AppTitle(p.Path)
	}
	owner, service, ok := platform.WindowsOwner(uint32(p.PID), readProcess)
	if !ok || owner.Path == "" {
		return
	}
	p.App, p.AppPath = AppTitle(owner.Path), owner.Path
	if service {
		p.AppRoot = platform.WindowsAppRoot(owner.Path)
	}
}

func programName(file string) string {
	name := filepath.Base(file)
	if ext := filepath.Ext(name); strings.EqualFold(ext, ".exe") {
		name = strings.TrimSuffix(name, ext)
	}
	return name
}

// sectionImageInformation is SECTION_IMAGE_INFORMATION up to the field
// needed here, padded to its full size (64 bytes).
type sectionImageInformation struct {
	TransferAddress    uintptr
	ZeroBits           uint32
	MaximumStackSize   uintptr
	CommittedStackSize uintptr
	SubSystemType      uint32
	_                  [28]byte
}

const (
	processImageInformation = 37 // PROCESSINFOCLASS
	subsystemConsole        = 3  // IMAGE_SUBSYSTEM_WINDOWS_CUI
)

func readProcess(pid uint32) (platform.WinProcess, bool) {
	if pid == 0 {
		return platform.WinProcess{}, false
	}
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return platform.WinProcess{}, false
	}
	defer windows.CloseHandle(handle)
	var basic windows.PROCESS_BASIC_INFORMATION
	if windows.NtQueryInformationProcess(handle, windows.ProcessBasicInformation, unsafe.Pointer(&basic), uint32(unsafe.Sizeof(basic)), nil) != nil {
		return platform.WinProcess{}, false
	}
	var created, exited, kernel, user windows.Filetime
	if windows.GetProcessTimes(handle, &created, &exited, &kernel, &user) != nil {
		return platform.WinProcess{}, false
	}
	p := platform.WinProcess{
		PID: pid, Parent: uint32(basic.InheritedFromUniqueProcessId),
		Created: time.Unix(0, created.Nanoseconds()), Path: imagePath(handle),
	}
	var image sectionImageInformation
	if windows.NtQueryInformationProcess(handle, processImageInformation, unsafe.Pointer(&image), uint32(unsafe.Sizeof(image)), nil) == nil {
		p.Console = image.SubSystemType == subsystemConsole
	}
	return p, true
}

func socketOwner(tcp, ipv6 bool, local, remote netip.AddrPort, localScope, remoteScope uint32) uint32 {
	family, endpointSize := uintptr(windows.AF_INET), 8
	if ipv6 {
		family, endpointSize = windows.AF_INET6, 24
	}
	proc, tableClass := procGetExtendedUDPTable, uintptr(udpTableOwnerPID)
	rowSize, localOffset := endpointSize+4, 0
	if tcp {
		proc, tableClass = procGetExtendedTCPTable, tcpTableOwnerPIDAll
		rowSize = 2*endpointSize + 8
		if !ipv6 {
			localOffset = 4
		}
	}
	table := readSocketOwnerTable(proc, family, tableClass)
	if len(table) < 4 {
		return 0
	}
	count := binary.LittleEndian.Uint32(table[:4])
	if count > uint32((len(table)-4)/rowSize) {
		return 0
	}
	var bestPID uint32
	bestRank, ambiguous := 0, false
	for offset := 4; offset < 4+int(count)*rowSize; offset += rowSize {
		row := table[offset : offset+rowSize]
		pid := binary.LittleEndian.Uint32(row[rowSize-4:])
		if pid == 0 {
			continue
		}
		localAddr, port, scope := ownerEndpoint(row[localOffset:], ipv6)
		if port != local.Port() {
			continue
		}
		rank := 2
		if !ownerAddressMatches(localAddr, scope, local.Addr(), localScope) {
			if tcp || !localAddr.IsUnspecified() || scope != 0 {
				continue
			}
			rank = 1
		}
		if tcp {
			stateOffset := 0
			if ipv6 {
				stateOffset = 2 * endpointSize
			}
			if binary.LittleEndian.Uint32(row[stateOffset:]) == tcpStateListen {
				continue
			}
			addr, port, scope := ownerEndpoint(row[localOffset+endpointSize:], ipv6)
			if port != remote.Port() || !ownerAddressMatches(addr, scope, remote.Addr(), remoteScope) {
				continue
			}
		}
		if rank > bestRank {
			bestPID, bestRank, ambiguous = pid, rank, false
		} else if rank == bestRank && pid != bestPID {
			ambiguous = true
		}
	}
	if ambiguous {
		return 0
	}
	return bestPID
}

func ownerEndpoint(data []byte, ipv6 bool) (netip.Addr, uint16, uint32) {
	if ipv6 {
		return netip.AddrFrom16([16]byte(data[:16])), binary.BigEndian.Uint16(data[20:22]), binary.BigEndian.Uint32(data[16:20])
	}
	return netip.AddrFrom4([4]byte(data[:4])), binary.BigEndian.Uint16(data[4:6]), 0
}

func ownerAddressMatches(addr netip.Addr, scope uint32, want netip.Addr, wantScope uint32) bool {
	return addr == want.WithZone("") && (want.Zone() == "" || scope == wantScope)
}

func processScope(addr netip.Addr) (uint32, bool) {
	zone := addr.Zone()
	if zone == "" {
		return 0, true
	}
	if index, err := strconv.ParseUint(zone, 10, 32); err == nil {
		return uint32(index), true
	}
	iface, err := net.InterfaceByName(zone)
	if err != nil {
		return 0, false
	}
	return uint32(iface.Index), true
}

func readSocketOwnerTable(proc *windows.LazyProc, family, tableClass uintptr) []byte {
	if err := proc.Find(); err != nil {
		return nil
	}
	var table []byte
	var size uint32
	for range 4 {
		result, _, _ := proc.Call(uintptr(unsafe.Pointer(unsafe.SliceData(table))), uintptr(unsafe.Pointer(&size)), 0, family, tableClass, 0)
		switch result {
		case 0:
			if size > uint32(len(table)) {
				return nil
			}
			return table[:size]
		case uintptr(windows.ERROR_INSUFFICIENT_BUFFER):
			if size <= uint32(len(table)) || size > maxOwnerTableSize {
				return nil
			}
			table = make([]byte, size)
		default:
			return nil
		}
	}
	return nil
}

func processImagePath(pid uint32) string {
	handle, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return ""
	}
	defer windows.CloseHandle(handle)
	return imagePath(handle)
}

func imagePath(handle windows.Handle) string {
	for capacity := windows.MAX_PATH; capacity <= 32768; capacity = min(capacity*2, 32768) {
		buffer := make([]uint16, capacity)
		size := uint32(len(buffer))
		err := windows.QueryFullProcessImageName(handle, 0, &buffer[0], &size)
		if err == nil && size <= uint32(len(buffer)) {
			return windows.UTF16ToString(buffer[:size])
		}
		if err != windows.ERROR_INSUFFICIENT_BUFFER || capacity == 32768 {
			break
		}
	}
	return ""
}
