module github.com/xninet/hy2scale-desktop

go 1.27.0

require (
	github.com/FrankoonG/hy2scale/clientkit v0.0.0-20270101162055-940a9bb8c7c6
	github.com/FrankoonG/hy2scale/core v0.0.0-20270101162055-940a9bb8c7c6
	github.com/apernet/hysteria/core/v2 v2.14.0
	github.com/btcsuite/btcd/btcec/v2 v2.5.1
	github.com/coder/websocket v1.8.14
	github.com/ebitengine/purego v0.11.3
	github.com/go-ole/go-ole v1.3.0
	github.com/oschwald/maxminddb-golang/v2 v2.8.0
	github.com/wailsapp/go-webview2 v1.0.23
	github.com/wailsapp/wails/v3 v3.1.0
	go.yaml.in/yaml/v3 v3.0.5
	golang.org/x/crypto v0.61.0
	golang.org/x/net v0.65.0
	golang.org/x/sys v0.51.0
	golang.zx2c4.com/wintun v0.0.0-20230126152724-0fa3db229ce2
	golang.zx2c4.com/wireguard/windows v1.1.1
	gvisor.dev/gvisor v0.0.0-20250503011706-39ed1f5ac29c
)

require (
	github.com/andybalholm/brotli v1.1.0 // indirect
	github.com/apernet/quic-go v0.65.1-0.20261109005002-2895f039137a // indirect
	github.com/btcsuite/btcd/chainhash/v2 v2.0.0 // indirect
	github.com/decred/dcrd/crypto/blake256 v1.1.0 // indirect
	github.com/decred/dcrd/dcrec/secp256k1/v4 v4.4.1 // indirect
	github.com/godbus/dbus/v5 v5.2.2 // indirect
	github.com/google/btree v1.1.2 // indirect
	github.com/jchv/go-winloader v0.0.0-20210711035445-715c2860da7e // indirect
	github.com/klauspost/compress v1.18.7 // indirect
	github.com/quic-go/qpack v0.6.0 // indirect
	github.com/refraction-networking/utls v1.8.2 // indirect
	github.com/stretchr/objx v0.5.3 // indirect
	github.com/stretchr/testify v1.12.1 // indirect
	golang.org/x/exp v0.0.0-20260410095643-746e56fc9e2f // indirect
	golang.org/x/term v0.49.0 // indirect
	golang.org/x/text v0.45.0 // indirect
	golang.org/x/time v0.15.0 // indirect
)

// hysteria with hy2scale's BBR fix (no PROBE_RTT stalls on steady
// app-limited links); drop once upstream has it. Same commit as the core pin.
replace github.com/apernet/hysteria/core/v2 => github.com/FrankoonG/hy2scale/third_party/hysteria-core/v2 v2.0.0-20261218201559-cd629d6fff68
