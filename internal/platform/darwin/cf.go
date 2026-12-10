//go:build darwin

package darwin

import (
	"fmt"
	"sort"
	"sync"
	"unsafe"

	"github.com/ebitengine/purego"
)

// CoreFoundation, SystemConfiguration and libnotify through purego (no cgo).
// CF objects are plain uintptr references; whoever creates or copies one
// releases it.

const (
	cfStringEncodingUTF8 = 0x08000100
	cfNumberSInt32Type   = 3
)

type sysLibs struct {
	// CoreFoundation
	StringCreateWithCString func(alloc uintptr, s string, enc uint32) uintptr
	StringGetCString        func(s uintptr, buf *byte, size int, enc uint32) uint8
	NumberCreate            func(alloc uintptr, typ int, v unsafe.Pointer) uintptr
	ArrayCreate             func(alloc uintptr, values unsafe.Pointer, n int, cb uintptr) uintptr
	ArrayGetCount           func(a uintptr) int
	ArrayGetValueAtIndex    func(a uintptr, i int) uintptr
	DictionaryCreate        func(alloc uintptr, keys, values unsafe.Pointer, n int, kcb, vcb uintptr) uintptr
	DictionaryGetValue      func(d, key uintptr) uintptr
	Equal                   func(a, b uintptr) uint8
	Release                 func(r uintptr)
	GetTypeID               func(r uintptr) uintptr
	StringGetTypeID         func() uintptr
	ArrayGetTypeID          func() uintptr

	arrayCallBacks, dictKeyCallBacks, dictValueCallBacks uintptr

	// SystemConfiguration
	StoreCreate            func(alloc, name, callout, ctx uintptr) uintptr
	StoreAddTemporaryValue func(store, key, value uintptr) uint8
	StoreRemoveValue       func(store, key uintptr) uint8
	StoreCopyValue         func(store, key uintptr) uintptr
	StoreCopyKeyList       func(store, pattern uintptr) uintptr
	SCError                func() int32
	SCErrorString          func(code int32) string

	// libnotify (libSystem)
	NotifyRegisterFD func(name string, fd *int32, flags int32, token *int32) uint32
	NotifyCancel     func(token int32) uint32
	dnsNotifyKey     string
}

var (
	libsOnce sync.Once
	libs     sysLibs
	libsErr  error
)

func loadLibs() (*sysLibs, error) {
	libsOnce.Do(func() { libsErr = libs.load() })
	return &libs, libsErr
}

func (l *sysLibs) load() (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("load system frameworks: %v", r)
		}
	}()
	cf, err := purego.Dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return fmt.Errorf("dlopen CoreFoundation: %w", err)
	}
	sc, err := purego.Dlopen("/System/Library/Frameworks/SystemConfiguration.framework/SystemConfiguration", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return fmt.Errorf("dlopen SystemConfiguration: %w", err)
	}
	sys, err := purego.Dlopen("/usr/lib/libSystem.B.dylib", purego.RTLD_NOW|purego.RTLD_GLOBAL)
	if err != nil {
		return fmt.Errorf("dlopen libSystem: %w", err)
	}
	purego.RegisterLibFunc(&l.StringCreateWithCString, cf, "CFStringCreateWithCString")
	purego.RegisterLibFunc(&l.StringGetCString, cf, "CFStringGetCString")
	purego.RegisterLibFunc(&l.NumberCreate, cf, "CFNumberCreate")
	purego.RegisterLibFunc(&l.ArrayCreate, cf, "CFArrayCreate")
	purego.RegisterLibFunc(&l.ArrayGetCount, cf, "CFArrayGetCount")
	purego.RegisterLibFunc(&l.ArrayGetValueAtIndex, cf, "CFArrayGetValueAtIndex")
	purego.RegisterLibFunc(&l.DictionaryCreate, cf, "CFDictionaryCreate")
	purego.RegisterLibFunc(&l.DictionaryGetValue, cf, "CFDictionaryGetValue")
	purego.RegisterLibFunc(&l.Equal, cf, "CFEqual")
	purego.RegisterLibFunc(&l.Release, cf, "CFRelease")
	purego.RegisterLibFunc(&l.GetTypeID, cf, "CFGetTypeID")
	purego.RegisterLibFunc(&l.StringGetTypeID, cf, "CFStringGetTypeID")
	purego.RegisterLibFunc(&l.ArrayGetTypeID, cf, "CFArrayGetTypeID")
	for _, s := range []struct {
		dst  *uintptr
		name string
	}{
		{&l.arrayCallBacks, "kCFTypeArrayCallBacks"},
		{&l.dictKeyCallBacks, "kCFTypeDictionaryKeyCallBacks"},
		{&l.dictValueCallBacks, "kCFTypeDictionaryValueCallBacks"},
	} {
		if *s.dst, err = purego.Dlsym(cf, s.name); err != nil {
			return fmt.Errorf("dlsym %s: %w", s.name, err)
		}
	}
	purego.RegisterLibFunc(&l.StoreCreate, sc, "SCDynamicStoreCreate")
	purego.RegisterLibFunc(&l.StoreAddTemporaryValue, sc, "SCDynamicStoreAddTemporaryValue")
	purego.RegisterLibFunc(&l.StoreRemoveValue, sc, "SCDynamicStoreRemoveValue")
	purego.RegisterLibFunc(&l.StoreCopyValue, sc, "SCDynamicStoreCopyValue")
	purego.RegisterLibFunc(&l.StoreCopyKeyList, sc, "SCDynamicStoreCopyKeyList")
	purego.RegisterLibFunc(&l.SCError, sc, "SCError")
	purego.RegisterLibFunc(&l.SCErrorString, sc, "SCErrorString")
	purego.RegisterLibFunc(&l.NotifyRegisterFD, sys, "notify_register_file_descriptor")
	purego.RegisterLibFunc(&l.NotifyCancel, sys, "notify_cancel")
	l.dnsNotifyKey = "com.apple.system.SystemConfiguration.dns_configuration"
	if p, err := purego.Dlsym(sys, "dns_configuration_notify_key"); err == nil && p != 0 {
		var f func() string
		purego.RegisterFunc(&f, p)
		if k := f(); k != "" {
			l.dnsNotifyKey = k
		}
	}
	return nil
}

func (l *sysLibs) scErr() error {
	code := l.SCError()
	return fmt.Errorf("SCError %d: %s", code, l.SCErrorString(code))
}

func (l *sysLibs) str(s string) uintptr {
	return l.StringCreateWithCString(0, s, cfStringEncodingUTF8)
}

func (l *sysLibs) goStr(r uintptr) (string, bool) {
	if r == 0 || l.GetTypeID(r) != l.StringGetTypeID() {
		return "", false
	}
	buf := make([]byte, 1024)
	if l.StringGetCString(r, &buf[0], len(buf), cfStringEncodingUTF8) == 0 {
		return "", false
	}
	for i, c := range buf {
		if c == 0 {
			return string(buf[:i]), true
		}
	}
	return string(buf), true
}

func (l *sysLibs) int32(v int32) uintptr {
	return l.NumberCreate(0, cfNumberSInt32Type, unsafe.Pointer(&v))
}

// strArray creates a CFArray of CFStrings.
func (l *sysLibs) strArray(ss []string) uintptr {
	refs := make([]uintptr, len(ss))
	for i, s := range ss {
		refs[i] = l.str(s)
	}
	var p unsafe.Pointer
	if len(refs) > 0 {
		p = unsafe.Pointer(&refs[0])
	}
	a := l.ArrayCreate(0, p, len(refs), l.arrayCallBacks)
	for _, r := range refs {
		l.Release(r)
	}
	return a
}

// dict creates a CFDictionary with string keys; it takes ownership of the
// values (releases them).
func (l *sysLibs) dict(m map[string]uintptr) uintptr {
	names := make([]string, 0, len(m))
	for k := range m {
		names = append(names, k)
	}
	sort.Strings(names)
	keys := make([]uintptr, len(names))
	vals := make([]uintptr, len(names))
	for i, k := range names {
		keys[i] = l.str(k)
		vals[i] = m[k]
	}
	var kp, vp unsafe.Pointer
	if len(keys) > 0 {
		kp, vp = unsafe.Pointer(&keys[0]), unsafe.Pointer(&vals[0])
	}
	d := l.DictionaryCreate(0, kp, vp, len(keys), l.dictKeyCallBacks, l.dictValueCallBacks)
	for i := range keys {
		l.Release(keys[i])
		l.Release(vals[i])
	}
	return d
}

// strings reads a CFArray of CFStrings.
func (l *sysLibs) strings(a uintptr) []string {
	if a == 0 || l.GetTypeID(a) != l.ArrayGetTypeID() {
		return nil
	}
	n := l.ArrayGetCount(a)
	out := make([]string, 0, n)
	for i := 0; i < n; i++ {
		if s, ok := l.goStr(l.ArrayGetValueAtIndex(a, i)); ok {
			out = append(out, s)
		}
	}
	return out
}
