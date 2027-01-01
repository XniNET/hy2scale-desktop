//go:build windows

package windows

import (
	"bytes"
	"errors"
	"fmt"
	"image"
	"image/png"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"

	"github.com/FrankoonG/hy2scale/clientkit/platform"
)

var (
	modshell32             = windows.NewLazySystemDLL("shell32.dll")
	procSHDefExtractIconW  = modshell32.NewProc("SHDefExtractIconW")
	procExtractIconExW     = modshell32.NewProc("ExtractIconExW")
	moduser32              = windows.NewLazySystemDLL("user32.dll")
	procGetIconInfo        = moduser32.NewProc("GetIconInfo")
	procDestroyIcon        = moduser32.NewProc("DestroyIcon")
	modgdi32               = windows.NewLazySystemDLL("gdi32.dll")
	procGetObjectW         = modgdi32.NewProc("GetObjectW")
	procGetDIBits          = modgdi32.NewProc("GetDIBits")
	procCreateCompatibleDC = modgdi32.NewProc("CreateCompatibleDC")
	procDeleteDC           = modgdi32.NewProc("DeleteDC")
	procDeleteObject       = modgdi32.NewProc("DeleteObject")
	errNoIcon              = errors.New("appicon: no icon")
)

var _ platform.AppIconer = (*plat)(nil)

const (
	iconSFalse    = 1 // S_FALSE: the file has no icons
	dibRGBColors  = 0
	biRGB         = 0
	maxIconSide   = 1024
	iconSmallSide = 16
)

type iconInfo struct {
	fIcon              int32
	xHotspot, yHotspot uint32
	hbmMask, hbmColor  windows.Handle
}

type bitmap struct {
	bmType, bmWidth, bmHeight, bmWidthBytes int32
	bmPlanes, bmBitsPixel                   uint16
	bmBits                                  uintptr
}

type bitmapInfo struct {
	biSize                         uint32
	biWidth, biHeight              int32
	biPlanes, biBitCount           uint16
	biCompression, biSizeImage     uint32
	biXPelsPerMeter, biYPelsPerMet int32
	biClrUsed, biClrImportant      uint32
	colors                         [256]uint32 // room for a colour table GetDIBits may write
}

// AppIcon extracts the first icon of an executable at platform.AppIconSize
// pixels (the shell scales the nearest image) and returns it as PNG. It
// uses only file resources and GDI memory bitmaps, so it works in a
// service's non-interactive session.
func (*plat) AppIcon(path string) ([]byte, error) { return ProgramIcon(path) }

// ProgramIcon is AppIcon without a platform (the app's own process: the
// icon of a program just chosen for a rule).
func ProgramIcon(path string) ([]byte, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("appicon: path is not absolute")
	}
	path = installedProgram(path)
	// an app of a package: the picture Windows shows for it
	pkg, inPackage := packagedProgram(path)
	if inPackage && pkg.name != "" {
		if logo := packageLogo(pkg); logo != nil {
			return logo, nil
		}
	}
	p, err := windows.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	icon, err := extractIcon(p)
	if errors.Is(err, errNoIcon) {
		return packageLogo(pkg), nil
	}
	if err != nil {
		return nil, err
	}
	defer procDestroyIcon.Call(uintptr(icon))
	img, err := iconImage(icon)
	if err != nil {
		return nil, err
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

func extractIcon(path *uint16) (windows.Handle, error) {
	var large windows.Handle
	size := uintptr(platform.AppIconSize | iconSmallSide<<16)
	hr, _, _ := procSHDefExtractIconW.Call(uintptr(unsafe.Pointer(path)), 0, 0,
		uintptr(unsafe.Pointer(&large)), 0, size)
	switch {
	case hr == 0 && large != 0:
		return large, nil
	case hr == iconSFalse:
		return 0, errNoIcon
	}
	// fall back to the system's large icon size (usually 32 pixels)
	n, _, _ := procExtractIconExW.Call(uintptr(unsafe.Pointer(path)), 0, uintptr(unsafe.Pointer(&large)), 0, 1)
	if n == 0 || n == ^uintptr(0) || large == 0 {
		if int32(hr) < 0 {
			return 0, fmt.Errorf("appicon: SHDefExtractIconW: hresult %#x", uint32(hr))
		}
		return 0, errNoIcon
	}
	return large, nil
}

// iconImage reads an icon's bitmaps: the 32-bit colour bitmap with its
// alpha channel, or with the AND mask as alpha when the colour bitmap has
// no alpha at all; a monochrome icon (no colour bitmap) is drawn from its
// AND and XOR masks.
func iconImage(icon windows.Handle) (*image.NRGBA, error) {
	var ii iconInfo
	if ok, _, err := procGetIconInfo.Call(uintptr(icon), uintptr(unsafe.Pointer(&ii))); ok == 0 {
		return nil, fmt.Errorf("appicon: GetIconInfo: %w", err)
	}
	if ii.hbmMask != 0 {
		defer procDeleteObject.Call(uintptr(ii.hbmMask))
	}
	if ii.hbmColor != 0 {
		defer procDeleteObject.Call(uintptr(ii.hbmColor))
	}
	dc, _, err := procCreateCompatibleDC.Call(0)
	if dc == 0 {
		return nil, fmt.Errorf("appicon: CreateCompatibleDC: %w", err)
	}
	defer procDeleteDC.Call(dc)

	if ii.hbmColor == 0 {
		if ii.hbmMask == 0 {
			return nil, errors.New("appicon: icon without bitmaps")
		}
		w, h2, mask, err := dibPixels(dc, ii.hbmMask)
		if err != nil {
			return nil, err
		}
		h := h2 / 2
		img := image.NewNRGBA(image.Rect(0, 0, w, h))
		for i := 0; i < w*h; i++ {
			and, xor := mask[i*4] != 0, mask[(w*h+i)*4] != 0
			if and {
				continue // transparent (or screen inversion, drawn as transparent)
			}
			v := byte(0)
			if xor {
				v = 0xff
			}
			copy(img.Pix[i*4:], []byte{v, v, v, 0xff})
		}
		return img, nil
	}

	w, h, color, err := dibPixels(dc, ii.hbmColor)
	if err != nil {
		return nil, err
	}
	hasAlpha := false
	for i := 3; i < len(color); i += 4 {
		if color[i] != 0 {
			hasAlpha = true
			break
		}
	}
	var mask []byte
	if !hasAlpha && ii.hbmMask != 0 {
		mw, mh, m, err := dibPixels(dc, ii.hbmMask)
		if err == nil && mw == w && mh >= h {
			mask = m
		}
	}
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for i := 0; i < w*h; i++ {
		b, g, r, a := color[i*4], color[i*4+1], color[i*4+2], color[i*4+3]
		if !hasAlpha {
			a = 0xff
			if mask != nil && mask[i*4] != 0 {
				a = 0
			}
		}
		copy(img.Pix[i*4:], []byte{r, g, b, a})
	}
	return img, nil
}

// dibPixels returns a bitmap's pixels as top-down 32-bit BGRA rows.
func dibPixels(dc uintptr, hbm windows.Handle) (w, h int, pix []byte, err error) {
	var bm bitmap
	if n, _, _ := procGetObjectW.Call(uintptr(hbm), unsafe.Sizeof(bm), uintptr(unsafe.Pointer(&bm))); n == 0 {
		return 0, 0, nil, errors.New("appicon: GetObject failed")
	}
	w, h = int(bm.bmWidth), int(bm.bmHeight)
	if h < 0 {
		h = -h
	}
	if w <= 0 || h <= 0 || w > maxIconSide || h > 2*maxIconSide {
		return 0, 0, nil, fmt.Errorf("appicon: bad bitmap size %dx%d", w, h)
	}
	bi := bitmapInfo{biWidth: int32(w), biHeight: -int32(h), biPlanes: 1, biBitCount: 32, biCompression: biRGB}
	bi.biSize = uint32(unsafe.Offsetof(bi.colors))
	pix = make([]byte, w*h*4)
	n, _, _ := procGetDIBits.Call(dc, uintptr(hbm), 0, uintptr(h),
		uintptr(unsafe.Pointer(&pix[0])), uintptr(unsafe.Pointer(&bi)), dibRGBColors)
	if int(n) != h {
		return 0, 0, nil, errors.New("appicon: GetDIBits failed")
	}
	return w, h, pix, nil
}
