//go:build windows

// The WFP structure layouts and constants below follow
// golang.zx2c4.com/wireguard/windows/tunnel/firewall (MIT, Copyright (C)
// 2019-2026 WireGuard LLC). That package only exports a firewall that,
// once it restricts DNS, also blocks all other traffic, so the few pieces
// needed for a DNS-only block are reproduced here.

package windows

import (
	"encoding/binary"
	"fmt"
	"net/netip"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	modfwpuclnt = windows.NewLazySystemDLL("fwpuclnt.dll")

	procFwpmEngineOpen0           = modfwpuclnt.NewProc("FwpmEngineOpen0")
	procFwpmEngineClose0          = modfwpuclnt.NewProc("FwpmEngineClose0")
	procFwpmTransactionBegin0     = modfwpuclnt.NewProc("FwpmTransactionBegin0")
	procFwpmTransactionCommit0    = modfwpuclnt.NewProc("FwpmTransactionCommit0")
	procFwpmTransactionAbort0     = modfwpuclnt.NewProc("FwpmTransactionAbort0")
	procFwpmProviderAdd0          = modfwpuclnt.NewProc("FwpmProviderAdd0")
	procFwpmSubLayerAdd0          = modfwpuclnt.NewProc("FwpmSubLayerAdd0")
	procFwpmFilterAdd0            = modfwpuclnt.NewProc("FwpmFilterAdd0")
	procFwpmFilterGetByKey0       = modfwpuclnt.NewProc("FwpmFilterGetByKey0")
	procFwpmFreeMemory0           = modfwpuclnt.NewProc("FwpmFreeMemory0")
	procFwpmGetAppIdFromFileName0 = modfwpuclnt.NewProc("FwpmGetAppIdFromFileName0")
)

// fwpCall calls a fwpuclnt function that returns a Win32 error code.
func fwpCall(p *windows.LazyProc, args ...uintptr) error {
	if err := p.Find(); err != nil {
		return err
	}
	r, _, _ := syscall.SyscallN(p.Addr(), args...)
	if r != 0 {
		return syscall.Errno(r)
	}
	return nil
}

const (
	fwpmSessionFlagDynamic = 0x00000001
	rpcCAuthnWinNT         = 10

	fwpUint8           = 1
	fwpUint16          = 2
	fwpUint32          = 3
	fwpByteArray16Type = 11
	fwpByteBlobType    = 12
	fwpMatchEqual      = 0
	fwpActionFlagTerm  = 0x00001000
	fwpActionBlock     = 0x00000001 | fwpActionFlagTerm
	fwpActionPermit    = 0x00000002 | fwpActionFlagTerm
	ipprotoTCP         = 6
	ipprotoUDP         = 17
)

type fwpByteBlob struct {
	size uint32
	data *uint8
}

type fwpValue0 struct {
	typ   uint32
	value uintptr
}

type fwpmDisplayData0 struct {
	name        *uint16
	description *uint16
}

type fwpmFilterCondition0 struct {
	fieldKey       windows.GUID
	matchType      uint32
	conditionValue fwpValue0
}

type fwpmAction0 struct {
	typ        uint32
	filterType windows.GUID
}

// fwpmFilter0 is FWPM_FILTER0 (amd64/arm64 layout, 200 bytes).
type fwpmFilter0 struct {
	filterKey           windows.GUID
	displayData         fwpmDisplayData0
	flags               uint32
	providerKey         *windows.GUID
	providerData        fwpByteBlob
	layerKey            windows.GUID
	subLayerKey         windows.GUID
	weight              fwpValue0
	numFilterConditions uint32
	filterCondition     *fwpmFilterCondition0
	action              fwpmAction0
	_                   [4]byte
	providerContextKey  windows.GUID
	reserved            *windows.GUID
	filterID            uint64
	effectiveWeight     fwpValue0
}

type fwpmSession0 struct {
	sessionKey           windows.GUID
	displayData          fwpmDisplayData0
	flags                uint32
	txnWaitTimeoutInMSec uint32
	processID            uint32
	sid                  *windows.SID
	username             *uint16
	kernelMode           uint8
}

type fwpmProvider0 struct {
	providerKey  windows.GUID
	displayData  fwpmDisplayData0
	flags        uint32
	providerData fwpByteBlob
	serviceName  *uint16
}

type fwpmSublayer0 struct {
	subLayerKey  windows.GUID
	displayData  fwpmDisplayData0
	flags        uint32
	providerKey  *windows.GUID
	providerData fwpByteBlob
	weight       uint16
}

var (
	condIPRemoteAddress = windows.GUID{Data1: 0xb235ae9a, Data2: 0x1d64, Data3: 0x49b8, Data4: [8]byte{0xa4, 0x4c, 0x5f, 0xf3, 0xd9, 0x09, 0x50, 0x45}}
	condIPProtocol      = windows.GUID{Data1: 0x3971ef2b, Data2: 0x623e, Data3: 0x4f9a, Data4: [8]byte{0x8c, 0xb1, 0x6e, 0x79, 0xb8, 0x06, 0xb9, 0xa7}}
	condIPRemotePort    = windows.GUID{Data1: 0xc35a604d, Data2: 0xd22b, Data3: 0x4e1a, Data4: [8]byte{0x91, 0xb4, 0x68, 0xf6, 0x74, 0xee, 0x67, 0x4b}}
	condALEAppID        = windows.GUID{Data1: 0xd78e1e87, Data2: 0x8644, Data3: 0x4ea5, Data4: [8]byte{0x94, 0x37, 0xd8, 0x09, 0xec, 0xef, 0xc9, 0x71}}

	layerConnectV4    = windows.GUID{Data1: 0xc38d57d1, Data2: 0x05a7, Data3: 0x4c33, Data4: [8]byte{0x90, 0x4f, 0x7f, 0xbc, 0xee, 0xe6, 0x0e, 0x82}}
	layerRecvAcceptV4 = windows.GUID{Data1: 0xe1cd9fe7, Data2: 0xf4b5, Data3: 0x4273, Data4: [8]byte{0x96, 0xc0, 0x59, 0x2e, 0x48, 0x7b, 0x86, 0x50}}
	layerConnectV6    = windows.GUID{Data1: 0x4a72393b, Data2: 0x319f, Data3: 0x44bc, Data4: [8]byte{0x84, 0xc3, 0xba, 0x54, 0xdc, 0xb3, 0xb6, 0xb4}}
	layerRecvAcceptV6 = windows.GUID{Data1: 0xa3b42c97, Data2: 0x9f04, Data3: 0x4672, Data4: [8]byte{0xb8, 0x7e, 0xce, 0xe9, 0xc4, 0x83, 0x25, 0x7f}}
)

// dnsBlock is one dynamic WFP session that blocks port 53 (TCP and UDP)
// except to a set of resolvers and from this executable. Every object
// lives in the session: closing the engine handle, or the process dying,
// removes them all.
type dnsBlock struct {
	engine  uintptr
	allowed []netip.Addr
	filters []windows.GUID
}

func displayData(name string) fwpmDisplayData0 {
	n, _ := windows.UTF16PtrFromString(name)
	d, _ := windows.UTF16PtrFromString("hy2scale-desktop")
	return fwpmDisplayData0{name: n, description: d}
}

// openDNSBlock installs the filters in a new dynamic session.
func openDNSBlock(allowed []netip.Addr) (*dnsBlock, error) {
	sess := fwpmSession0{
		displayData:          displayData("hy2scale DNS"),
		flags:                fwpmSessionFlagDynamic,
		txnWaitTimeoutInMSec: windows.INFINITE,
	}
	var engine uintptr
	if err := fwpCall(procFwpmEngineOpen0, 0, rpcCAuthnWinNT, 0,
		uintptr(unsafe.Pointer(&sess)), uintptr(unsafe.Pointer(&engine))); err != nil {
		return nil, fmt.Errorf("FwpmEngineOpen0: %w", err)
	}
	b := &dnsBlock{engine: engine, allowed: append([]netip.Addr(nil), allowed...)}
	if err := b.install(); err != nil {
		b.close()
		return nil, err
	}
	return b, nil
}

func (b *dnsBlock) close() {
	if b != nil && b.engine != 0 {
		fwpCall(procFwpmEngineClose0, b.engine)
		b.engine = 0
	}
}

// intact reports whether every filter of the session is still installed.
func (b *dnsBlock) intact() bool {
	for i := range b.filters {
		var f *fwpmFilter0
		if err := fwpCall(procFwpmFilterGetByKey0, b.engine, uintptr(unsafe.Pointer(&b.filters[i])),
			uintptr(unsafe.Pointer(&f))); err != nil {
			return false
		}
		fwpCall(procFwpmFreeMemory0, uintptr(unsafe.Pointer(&f)))
	}
	return true
}

func (b *dnsBlock) install() error {
	if err := fwpCall(procFwpmTransactionBegin0, b.engine, 0); err != nil {
		return fmt.Errorf("FwpmTransactionBegin0: %w", err)
	}
	if err := b.add(); err != nil {
		fwpCall(procFwpmTransactionAbort0, b.engine)
		return err
	}
	if err := fwpCall(procFwpmTransactionCommit0, b.engine); err != nil {
		fwpCall(procFwpmTransactionAbort0, b.engine)
		return fmt.Errorf("FwpmTransactionCommit0: %w", err)
	}
	return nil
}

func (b *dnsBlock) add() error {
	providerKey, err := windows.GenerateGUID()
	if err != nil {
		return err
	}
	sublayerKey, err := windows.GenerateGUID()
	if err != nil {
		return err
	}
	prov := fwpmProvider0{providerKey: providerKey, displayData: displayData("hy2scale")}
	if err := fwpCall(procFwpmProviderAdd0, b.engine, uintptr(unsafe.Pointer(&prov)), 0); err != nil {
		return fmt.Errorf("FwpmProviderAdd0: %w", err)
	}
	sl := fwpmSublayer0{
		subLayerKey: sublayerKey,
		displayData: displayData("hy2scale DNS"),
		providerKey: &providerKey,
		weight:      ^uint16(0),
	}
	if err := fwpCall(procFwpmSubLayerAdd0, b.engine, uintptr(unsafe.Pointer(&sl)), 0); err != nil {
		return fmt.Errorf("FwpmSubLayerAdd0: %w", err)
	}

	// Conditions with the same field are ORed, different fields ANDed:
	// remote port 53 AND (UDP OR TCP).
	dns := []fwpmFilterCondition0{
		{fieldKey: condIPRemotePort, matchType: fwpMatchEqual, conditionValue: fwpValue0{typ: fwpUint16, value: 53}},
		{fieldKey: condIPProtocol, matchType: fwpMatchEqual, conditionValue: fwpValue0{typ: fwpUint8, value: ipprotoUDP}},
		{fieldKey: condIPProtocol, matchType: fwpMatchEqual, conditionValue: fwpValue0{typ: fwpUint8, value: ipprotoTCP}},
	}

	addFilter := func(name string, layer windows.GUID, weight uint8, action uint32, conds []fwpmFilterCondition0) error {
		key, err := windows.GenerateGUID()
		if err != nil {
			return err
		}
		f := fwpmFilter0{
			filterKey:           key,
			displayData:         displayData(name),
			providerKey:         &providerKey,
			layerKey:            layer,
			subLayerKey:         sublayerKey,
			weight:              fwpValue0{typ: fwpUint8, value: uintptr(weight)},
			numFilterConditions: uint32(len(conds)),
			filterCondition:     &conds[0],
			action:              fwpmAction0{typ: action},
		}
		var id uint64
		if err := fwpCall(procFwpmFilterAdd0, b.engine, uintptr(unsafe.Pointer(&f)), 0, uintptr(unsafe.Pointer(&id))); err != nil {
			return fmt.Errorf("FwpmFilterAdd0 %s: %w", name, err)
		}
		b.filters = append(b.filters, key)
		return nil
	}

	const permitWeight, blockWeight = 15, 14
	layers := []struct {
		name          string
		connect, recv windows.GUID
		v6            bool
	}{
		{"IPv4", layerConnectV4, layerRecvAcceptV4, false},
		{"IPv6", layerConnectV6, layerRecvAcceptV6, true},
	}

	// Permit this executable: the engine's own upstream resolver queries
	// must not be caught by the block.
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	exe16, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	var appID *fwpByteBlob
	if err := fwpCall(procFwpmGetAppIdFromFileName0, uintptr(unsafe.Pointer(exe16)), uintptr(unsafe.Pointer(&appID))); err != nil {
		return fmt.Errorf("FwpmGetAppIdFromFileName0: %w", err)
	}
	defer fwpCall(procFwpmFreeMemory0, uintptr(unsafe.Pointer(&appID)))
	self := append(append([]fwpmFilterCondition0(nil), dns...), fwpmFilterCondition0{
		fieldKey: condALEAppID, matchType: fwpMatchEqual,
		conditionValue: fwpValue0{typ: fwpByteBlobType, value: uintptr(unsafe.Pointer(appID))},
	})

	var keep []*[16]byte // keeps IPv6 condition values alive until the calls return
	for _, l := range layers {
		allow := append([]fwpmFilterCondition0(nil), dns...)
		for _, a := range b.allowed {
			a = a.Unmap()
			if a.Is6() != l.v6 {
				continue
			}
			c := fwpmFilterCondition0{fieldKey: condIPRemoteAddress, matchType: fwpMatchEqual}
			if a.Is4() {
				c.conditionValue = fwpValue0{typ: fwpUint32, value: uintptr(binary.BigEndian.Uint32(a.AsSlice()))}
			} else {
				v := a.As16()
				keep = append(keep, &v)
				c.conditionValue = fwpValue0{typ: fwpByteArray16Type, value: uintptr(unsafe.Pointer(&v))}
			}
			allow = append(allow, c)
		}
		for _, layer := range []struct {
			dir string
			key windows.GUID
		}{{"out", l.connect}, {"in", l.recv}} {
			tag := l.name + " " + layer.dir
			if err := addFilter("hy2scale block DNS "+tag, layer.key, blockWeight, fwpActionBlock, dns); err != nil {
				return err
			}
			if len(allow) > len(dns) {
				if err := addFilter("hy2scale permit DNS servers "+tag, layer.key, permitWeight, fwpActionPermit, allow); err != nil {
					return err
				}
			}
			if err := addFilter("hy2scale permit own DNS "+tag, layer.key, permitWeight, fwpActionPermit, self); err != nil {
				return err
			}
		}
	}
	runtime.KeepAlive(keep)
	return nil
}

func sameAddrs(a, b []netip.Addr) bool {
	if len(a) != len(b) {
		return false
	}
	m := map[netip.Addr]int{}
	for _, x := range a {
		m[x.Unmap()]++
	}
	for _, x := range b {
		m[x.Unmap()]--
	}
	for _, v := range m {
		if v != 0 {
			return false
		}
	}
	return true
}

// Layout checks against the 64-bit Windows SDK sizes (amd64, arm64; the
// client does not ship for 32-bit Windows).
var (
	_ [200 - unsafe.Sizeof(fwpmFilter0{})]byte
	_ [unsafe.Sizeof(fwpmFilter0{}) - 200]byte
	_ [72 - unsafe.Sizeof(fwpmSession0{})]byte
	_ [unsafe.Sizeof(fwpmSession0{}) - 72]byte
	_ [72 - unsafe.Sizeof(fwpmSublayer0{})]byte
	_ [unsafe.Sizeof(fwpmSublayer0{}) - 72]byte
	_ [64 - unsafe.Sizeof(fwpmProvider0{})]byte
	_ [unsafe.Sizeof(fwpmProvider0{}) - 64]byte
	_ [40 - unsafe.Sizeof(fwpmFilterCondition0{})]byte
	_ [unsafe.Sizeof(fwpmFilterCondition0{}) - 40]byte
)
