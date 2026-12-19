//go:build windows

package windows

import (
	"encoding/binary"
	"errors"
	"fmt"
	"net/netip"
	"os"
	"runtime"
	"syscall"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/xninet/hy2scale-desktop/internal/platform"
)

var _ platform.CaptureGuard = (*plat)(nil)

var (
	procFwpmFilterDeleteByKey0 = modfwpuclnt.NewProc("FwpmFilterDeleteByKey0")
	procFwpmSubLayerGetByKey0  = modfwpuclnt.NewProc("FwpmSubLayerGetByKey0")
	condNextHopInterface       = windows.GUID{Data1: 0x93ae8f5b, Data2: 0x7f6f, Data3: 0x4719, Data4: [8]byte{0x98, 0xc8, 0x14, 0xe9, 0x74, 0x29, 0xef, 0x04}}
	condFlags                  = windows.GUID{Data1: 0x632ce23b, Data2: 0x5167, Data3: 0x435c, Data4: [8]byte{0x86, 0xd7, 0xe9, 0x03, 0x68, 0x4a, 0xa8, 0x0c}}
	// FWPM_CONDITION_IP_LOCAL_INTERFACE: the interface of the socket's
	// local address.
	condLocalInterface = windows.GUID{Data1: 0x4cd62a49, Data2: 0x59c3, Data3: 0x4969, Data4: [8]byte{0xb7, 0xf3, 0xbd, 0xa5, 0xd3, 0x28, 0x90, 0xa4}}
)

// guardKinds: the exemptions installed per family (permit filters).
const guardKinds = 4

const (
	fwpUint64        = 4
	fwpV4AddrMask    = 0x100
	fwpV6AddrMask    = 0x101
	fwpMatchFlagsAll = 6
	fwpFlagLoopback  = 1
	fwpmFlagDisabled = 0x20
)

type guardFilter struct {
	key windows.GUID
	id  uint64
}

type captureGuard struct {
	engine     uintptr
	sublayer   windows.GUID
	exemptions [2 * guardKinds]guardFilter
	filters    map[netip.Prefix]guardFilter
}

func (p *plat) SyncCaptureGuard(t platform.Tun, prefixes []netip.Prefix) error {
	wt, err := p.own(t)
	if err != nil {
		return err
	}
	want := make(map[netip.Prefix]struct{}, len(prefixes))
	for _, prefix := range prefixes {
		if !prefix.IsValid() {
			return fmt.Errorf("platform/windows: invalid capture prefix %v", prefix)
		}
		if prefix.Addr().Is4In6() && prefix.Bits() >= 96 {
			prefix = netip.PrefixFrom(prefix.Addr().Unmap(), prefix.Bits()-96)
		}
		want[prefix.Masked()] = struct{}{}
	}

	p.mu.Lock()
	defer p.mu.Unlock()
	state := p.tuns[wt]
	if state == nil || state.closing {
		return os.ErrClosed
	}
	if state.guard != nil {
		err = state.guard.sync(uint64(wt.luid), want)
		if !guardSessionLost(err) {
			return err
		}
		if closeErr := removeCaptureGuard(state); closeErr != nil {
			return errors.Join(err, closeErr)
		}
	}
	guard, err := openCaptureGuard()
	if err != nil {
		return err
	}
	if err = guard.transaction(func() error {
		if err := guard.addSublayer(); err != nil {
			return err
		}
		if err := guard.installExemptions(uint64(wt.luid)); err != nil {
			return err
		}
		return guard.update(want)
	}); err != nil {
		return errors.Join(err, guard.close())
	}
	state.guard = guard
	return nil
}

func (p *plat) RemoveCaptureGuard(t platform.Tun) error {
	wt, ok := t.(*tun)
	if !ok || wt.p != p {
		return errors.New("platform/windows: tun not opened by this platform")
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return removeCaptureGuard(p.tuns[wt])
}

func (p *plat) closeCaptureGuard(t *tun) error {
	p.mu.Lock()
	defer p.mu.Unlock()
	state := p.tuns[t]
	if state != nil {
		state.closing = true
	}
	return removeCaptureGuard(state)
}

func removeCaptureGuard(state *tunState) error {
	if state != nil && state.guard != nil {
		if err := state.guard.close(); err != nil {
			return err
		}
		state.guard = nil
	}
	return nil
}

func openCaptureGuard() (*captureGuard, error) {
	key, err := windows.GenerateGUID()
	if err != nil {
		return nil, err
	}
	session := fwpmSession0{displayData: displayData("hy2scale capture guard"), flags: fwpmSessionFlagDynamic, txnWaitTimeoutInMSec: 5000}
	guard := &captureGuard{sublayer: key}
	if err := guardCall(procFwpmEngineOpen0, 0, rpcCAuthnWinNT, 0,
		uintptr(unsafe.Pointer(&session)), uintptr(unsafe.Pointer(&guard.engine))); err != nil {
		return nil, fmt.Errorf("capture guard: FwpmEngineOpen0: %w", err)
	}
	return guard, nil
}

func (guard *captureGuard) close() error {
	if err := guardCall(procFwpmEngineClose0, guard.engine); err != nil && !guardSessionLost(err) {
		return fmt.Errorf("capture guard: FwpmEngineClose0: %w", err)
	}
	return nil
}

func guardSessionLost(err error) bool {
	return errors.Is(err, syscall.Errno(windows.FWP_E_SESSION_ABORTED)) ||
		errors.Is(err, windows.RPC_S_INVALID_BINDING) ||
		errors.Is(err, windows.RPC_X_SS_IN_NULL_CONTEXT) ||
		errors.Is(err, windows.RPC_X_SS_CONTEXT_DAMAGED)
}

func (guard *captureGuard) transaction(update func() error) error {
	if err := guardCall(procFwpmTransactionBegin0, guard.engine, 0); err != nil {
		return fmt.Errorf("capture guard: FwpmTransactionBegin0: %w", err)
	}
	if err := update(); err != nil {
		guardCall(procFwpmTransactionAbort0, guard.engine)
		return err
	}
	if err := guardCall(procFwpmTransactionCommit0, guard.engine); err != nil {
		guardCall(procFwpmTransactionAbort0, guard.engine)
		return fmt.Errorf("capture guard: FwpmTransactionCommit0: %w", err)
	}
	return nil
}

func (guard *captureGuard) sync(luid uint64, want map[netip.Prefix]struct{}) error {
	next := *guard
	next.filters = make(map[netip.Prefix]guardFilter, len(guard.filters))
	var sublayer *fwpmSublayer0
	err := guardCall(procFwpmSubLayerGetByKey0, guard.engine, uintptr(unsafe.Pointer(&guard.sublayer)), uintptr(unsafe.Pointer(&sublayer)))
	missingSublayer := errors.Is(err, syscall.Errno(windows.FWP_E_SUBLAYER_NOT_FOUND))
	if err != nil && !missingSublayer {
		return fmt.Errorf("capture guard: FwpmSubLayerGetByKey0: %w", err)
	}
	if sublayer != nil {
		guardCall(procFwpmFreeMemory0, uintptr(unsafe.Pointer(&sublayer)))
	}
	changed := missingSublayer || len(want) != len(guard.filters)
	for index, filter := range guard.exemptions {
		present, err := guard.filterPresent(filter)
		if err != nil {
			return err
		}
		if !present {
			next.exemptions[index] = guardFilter{}
			changed = true
		}
	}
	for prefix, filter := range guard.filters {
		present, err := guard.filterPresent(filter)
		if err != nil {
			return fmt.Errorf("capture guard: verify %v: %w", prefix, err)
		}
		_, wanted := want[prefix]
		changed = changed || !present || !wanted
		if present {
			next.filters[prefix] = filter
		}
	}
	if !changed {
		return nil
	}
	if err := guard.transaction(func() error {
		if missingSublayer {
			if err := next.addSublayer(); err != nil {
				return err
			}
		}
		if err := next.installExemptions(luid); err != nil {
			return err
		}
		return next.update(want)
	}); err != nil {
		return err
	}
	*guard = next
	return nil
}

func (guard *captureGuard) filterPresent(expected guardFilter) (bool, error) {
	var actual *fwpmFilter0
	err := guardCall(procFwpmFilterGetByKey0, guard.engine, uintptr(unsafe.Pointer(&expected.key)), uintptr(unsafe.Pointer(&actual)))
	if errors.Is(err, syscall.Errno(windows.FWP_E_FILTER_NOT_FOUND)) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("FwpmFilterGetByKey0 %v: %w", expected.key, err)
	}
	defer guardCall(procFwpmFreeMemory0, uintptr(unsafe.Pointer(&actual)))
	if actual == nil || actual.filterID != expected.id || actual.subLayerKey != guard.sublayer || actual.flags&fwpmFlagDisabled != 0 {
		return false, fmt.Errorf("capture guard: unexpected WFP filter %v", expected.key)
	}
	return true, nil
}

func (guard *captureGuard) update(want map[netip.Prefix]struct{}) error {
	next := make(map[netip.Prefix]guardFilter, len(want))
	for prefix := range want {
		key, found := guard.filters[prefix]
		if !found {
			var err error
			key, err = guard.addPrefix(prefix)
			if err != nil {
				return err
			}
		}
		next[prefix] = key
	}
	for prefix, key := range guard.filters {
		if _, found := want[prefix]; !found {
			if err := guardCall(procFwpmFilterDeleteByKey0, guard.engine, uintptr(unsafe.Pointer(&key.key))); err != nil && !errors.Is(err, syscall.Errno(windows.FWP_E_FILTER_NOT_FOUND)) {
				return fmt.Errorf("capture guard: delete %v: %w", prefix, err)
			}
		}
	}
	guard.filters = next
	return nil
}

// Use ALE for executable identity and the selected next hop (not the
// interface that owns the socket's local address). This is flow authorization,
// not a per-packet firewall: outbound packet layers cannot match ALE_APP_ID.
func (guard *captureGuard) addSublayer() error {
	sublayer := fwpmSublayer0{subLayerKey: guard.sublayer, displayData: displayData("hy2scale capture guard"), weight: ^uint16(0)}
	if err := guardCall(procFwpmSubLayerAdd0, guard.engine, uintptr(unsafe.Pointer(&sublayer)), 0); err != nil {
		return fmt.Errorf("capture guard: FwpmSubLayerAdd0: %w", err)
	}
	return nil
}

func (guard *captureGuard) installExemptions(luid uint64) error {
	missing := false
	for _, filter := range guard.exemptions {
		missing = missing || filter.id == 0
	}
	if !missing {
		return nil
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	path, err := windows.UTF16PtrFromString(exe)
	if err != nil {
		return err
	}
	var appID *fwpByteBlob
	if err := guardCall(procFwpmGetAppIdFromFileName0, uintptr(unsafe.Pointer(path)), uintptr(unsafe.Pointer(&appID))); err != nil {
		return fmt.Errorf("capture guard: FwpmGetAppIdFromFileName0: %w", err)
	}
	defer guardCall(procFwpmFreeMemory0, uintptr(unsafe.Pointer(&appID)))
	for family, layer := range []windows.GUID{layerConnectV4, layerConnectV6} {
		for kind, exemption := range []struct {
			name      string
			condition fwpmFilterCondition0
		}{
			{"capture guard permit executable", fwpmFilterCondition0{fieldKey: condALEAppID, conditionValue: guardPointerValue(fwpByteBlobType, uintptr(unsafe.Pointer(appID)))}},
			{"capture guard permit TUN", fwpmFilterCondition0{fieldKey: condNextHopInterface, conditionValue: guardPointerValue(fwpUint64, uintptr(unsafe.Pointer(&luid)))}},
			{"capture guard permit loopback", fwpmFilterCondition0{fieldKey: condFlags, matchType: fwpMatchFlagsAll, conditionValue: fwpValue0{typ: fwpUint32, value: fwpFlagLoopback}}},
			// When filters change, the system authorizes established
			// connections again; with other filtering software installed
			// (seen with an antivirus and a NetFilter driver) the next hop
			// can be missing then. A connection from an address of the
			// TUN (which can only leave through it) is let through by its
			// local interface.
			{"capture guard permit TUN source", fwpmFilterCondition0{fieldKey: condLocalInterface, conditionValue: guardPointerValue(fwpUint64, uintptr(unsafe.Pointer(&luid)))}},
		} {
			index := guardKinds*family + kind
			if guard.exemptions[index].id != 0 {
				continue
			}
			filter, err := guard.addFilter(exemption.name, layer, 15, fwpActionPermit, exemption.condition)
			if err != nil {
				return err
			}
			guard.exemptions[index] = filter
		}
	}
	runtime.KeepAlive(&luid)
	return nil
}

func (guard *captureGuard) addPrefix(prefix netip.Prefix) (guardFilter, error) {
	name := "capture guard block " + prefix.String()
	condition := fwpmFilterCondition0{fieldKey: condIPRemoteAddress}
	if prefix.Addr().Is4() {
		address := struct{ addr, mask uint32 }{
			binary.BigEndian.Uint32(prefix.Addr().AsSlice()), ^uint32(0) << (32 - prefix.Bits()),
		}
		condition.conditionValue = guardPointerValue(fwpV4AddrMask, uintptr(unsafe.Pointer(&address)))
		key, err := guard.addFilter(name, layerConnectV4, 14, fwpActionBlock, condition)
		runtime.KeepAlive(&address)
		return key, err
	}
	address := struct {
		addr [16]byte
		bits uint8
	}{prefix.Addr().As16(), uint8(prefix.Bits())}
	condition.conditionValue = guardPointerValue(fwpV6AddrMask, uintptr(unsafe.Pointer(&address)))
	key, err := guard.addFilter(name, layerConnectV6, 14, fwpActionBlock, condition)
	runtime.KeepAlive(&address)
	return key, err
}

func (guard *captureGuard) addFilter(name string, layer windows.GUID, weight uint8, action uint32, condition fwpmFilterCondition0) (guardFilter, error) {
	key, err := windows.GenerateGUID()
	if err != nil {
		return guardFilter{}, err
	}
	filter := fwpmFilter0{
		filterKey: key, displayData: displayData(name), layerKey: layer, subLayerKey: guard.sublayer,
		weight: fwpValue0{typ: fwpUint8, value: uintptr(weight)}, numFilterConditions: 1,
		filterCondition: &condition, action: fwpmAction0{typ: action},
	}
	var id uint64
	if err := guardCall(procFwpmFilterAdd0, guard.engine, uintptr(unsafe.Pointer(&filter)), 0, uintptr(unsafe.Pointer(&id))); err != nil {
		return guardFilter{}, fmt.Errorf("FwpmFilterAdd0 %s: %w", name, err)
	}
	return guardFilter{key: key, id: id}, nil
}

//go:uintptrescapes
func guardPointerValue(typ uint32, ptr uintptr) fwpValue0 {
	return fwpValue0{typ: typ, value: ptr}
}

//go:uintptrescapes
func guardCall(proc *windows.LazyProc, args ...uintptr) error {
	err := fwpCall(proc, args...)
	if status, ok := err.(syscall.Errno); ok {
		return syscall.Errno(uint32(status))
	}
	return err
}
