//go:build windows && embeduninstall

package uninstaller

import _ "embed"

//go:embed uninstall.exe
var program []byte
