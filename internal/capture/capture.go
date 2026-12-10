// Package capture derives, from a policy, which destinations the client
// must see at all. The kernel only decides whether a flow is handed to the
// client; where it goes is always decided by the full policy
// (policy.Program.Evaluate) in user space.
//
// The capture set S holds every destination d for which some value of the
// fields unknown at routing time (port, protocol, process, sniffed name,
// ...) makes the policy end anywhere but the default route:
//
//	S = { d | exists f: Evaluate(d, f) != default }
//
// S may be larger than that (capturing more only costs a detour through
// user space) but never smaller. It is computed by evaluating the policy
// in three-valued logic (true / false / unknown) over a partition of the
// address space into intervals, following first-match, calls, references
// and nested flows.
//
// Domain conditions are decided when the name is known: Analyzer.Domain
// answers, for a DNS answer (name and resolved addresses), whether those
// addresses must be captured.
package capture

import (
	"net/netip"

	"github.com/FrankoonG/hy2scale/core/policy"
)

// Cause names a rule that made part of S, for the user interface.
type Cause struct {
	Policy string // policy set id
	Path   string // rule position, as policy reports it ("2.1", "2.default")
	Rule   string // rule id
	// Full: this rule alone makes S the whole address space.
	Full bool
}

// Set is a capture set.
type Set struct {
	// Prefixes: the destinations to capture, merged, both families.
	Prefixes []netip.Prefix
	// Full4, Full6: the whole family is captured.
	Full4, Full6 bool
	// Causes: the rules that contributed.
	Causes []Cause
}

// Options tune the analysis.
type Options struct {
	// MaxPrefixes caps len(Set.Prefixes) per family: beyond it, prefixes
	// are merged into larger ones (still a superset). 0 = no cap.
	MaxPrefixes int
	// Always: prefixes always captured (the overlay network, DNS
	// addresses of the client itself).
	Always []netip.Prefix
	// Never: prefixes never captured (the gateways' own addresses are
	// excluded by the bypass binding instead; this is for local subnets
	// the user keeps out). A Never prefix wins over the policy.
	Never []netip.Prefix
}

// Analyzer is a compiled analysis of one policy configuration.
type Analyzer struct {
	cfg   *policy.Config
	start policy.Start
	opts  Options
}

// New prepares an analysis of cfg for flows that start at start (the
// client's own traffic starts at policy.Direct).
func New(cfg *policy.Config, start policy.Start, opts Options) (*Analyzer, error) {
	return &Analyzer{cfg: cfg, start: start, opts: opts}, nil
}

// Set computes the capture set for address-based conditions. Domain
// conditions count as unknown here; their names are captured through
// Domain at DNS time.
func (a *Analyzer) Set() (*Set, error) {
	panic("capture: not implemented")
}

// Domain reports whether a DNS answer for name with addrs must be captured
// (as host routes) because, with the name known, the policy may end
// anywhere but the default route for some of the addresses.
func (a *Analyzer) Domain(name string, addrs []netip.Addr) bool {
	panic("capture: not implemented")
}
