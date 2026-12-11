//go:build windows

package windows

import (
	"fmt"
	"net/netip"
	"regexp"
	"strings"

	"github.com/xninets/hy2scale-desktop/internal/platform"
)

const overlayNRPTPrefix = nrptPrefix + "overlay-"

var overlayDNSLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// SetOverlayDNS reconciles the overlay's local NRPT rules independently of
// the adapter's DNS policy. An empty domain list removes only overlay rules.
func (p *plat) SetOverlayDNS(server netip.Addr, domains []string) error {
	var rules []nrptRule
	if len(domains) != 0 {
		server = server.Unmap()
		if !server.IsValid() || server.IsUnspecified() || server.IsMulticast() || server.Zone() != "" {
			return fmt.Errorf("invalid overlay DNS server: %v", server)
		}
		match := make([]string, 0, len(domains))
		for _, domain := range domains {
			name := strings.TrimSuffix(strings.TrimPrefix(strings.ToLower(strings.TrimSpace(domain)), "."), ".")
			if len(name) > 253 {
				return fmt.Errorf("invalid overlay DNS domain: %q", domain)
			}
			for _, label := range strings.Split(name, ".") {
				if !overlayDNSLabel.MatchString(label) {
					return fmt.Errorf("invalid overlay DNS domain: %q", domain)
				}
			}
			match = append(match, name)
		}
		rules = wantNRPT(platform.Config{DNS: []netip.Addr{server}, DNSDomains: match})
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	changed, err := syncNRPT(overlayNRPTPrefix, rules)
	if changed || err != nil {
		refreshResolver()
	}
	return err
}
