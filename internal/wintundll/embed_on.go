//go:build windows && embedwintun

package wintundll

import _ "embed"

//go:embed wintun.dll
var dll []byte
