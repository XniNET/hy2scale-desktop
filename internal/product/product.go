// Package product says what this program is: the shared client code gets it
// from the program that starts it.
package product

// Name is what the program calls itself to gateways and servers.
const Name = "hy2scale-desktop"

// Version of this client; set at build time
// (-ldflags -X github.com/xninet/hy2scale-desktop/internal/product.Version=).
var Version = "1.0.0-dev"

// UserAgent of the program's HTTP requests.
func UserAgent() string { return Name + "/" + Version }
