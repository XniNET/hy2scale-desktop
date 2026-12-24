//go:build darwin

package darwin

import (
	"fmt"
	"net/netip"
	"os"
	"regexp"
	"strconv"
	"strings"
)

var overlayDNSLabel = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$`)

// SetOverlayDNS publishes a supplemental resolver independent of the utun DNS.
// An empty domain list removes it. configd also removes the temporary value
// when its owning session ends.
func (p *darwinPlatform) SetOverlayDNS(server netip.Addr, domains []string) error {
	service := "overlay-" + strconv.Itoa(os.Getpid())
	if len(domains) == 0 {
		_, err := p.dns.sync(service, nil, nil, nil)
		return err
	}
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
	_, err := p.dns.sync(service, []netip.Addr{server}, match, nil)
	return err
}
