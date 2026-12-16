package engine

import (
	"slices"

	"github.com/FrankoonG/hy2scale/core/policy"
)

// SetIssue says why a set cannot be used, as found before any flow runs.
type SetIssue struct {
	// Reason: "depth" (a chain of sets longer than the depth limit),
	// "cycle" (the set is in a cycle of calls or references) or "uses"
	// (it calls or uses a set that cannot be used).
	Reason string `json:"reason"`
	// Chain: the set ids involved, from this set on (the long chain, the
	// cycle, or the way to the set it uses).
	Chain []string `json:"chain"`
}

// SetIssues: the sets of one rule group that cannot be used.
type SetIssues struct {
	Policies   map[string]SetIssue `json:"policies,omitempty"`
	Conditions map[string]SetIssue `json:"conditions,omitempty"`
	// Unusable: the primary set cannot be used, so the group cannot take
	// traffic (the rule mode rejects every flow while it is in use).
	Unusable bool `json:"unusable,omitempty"`
}

// UnusableID is the policy set that stands in for a rule group that
// cannot be used: it rejects every flow.
const UnusableID = "__unusable"

// CheckSets finds the sets of p that cannot be used: a chain of policy
// set calls, or of condition set references, longer than p's depth limit
// (counting the sets on it), a cycle, or a set using one of those. Only
// enabled rules count.
func CheckSets(p *policy.Config) SetIssues {
	out := SetIssues{Policies: map[string]SetIssue{}, Conditions: map[string]SetIssue{}}
	if p == nil {
		return out
	}
	limit := p.EffectiveMaxDepth()
	conds := map[string]*policy.Set{}
	for i := range p.Conditions {
		conds[p.Conditions[i].ID] = &p.Conditions[i]
	}
	pols := map[string]*policy.Set{}
	for i := range p.Policies {
		pols[p.Policies[i].ID] = &p.Policies[i]
	}

	// condition sets: references only
	cc := newChecker(limit, out.Conditions, func(id string) ([]string, []string, bool) {
		s, ok := conds[id]
		if !ok {
			return nil, nil, false
		}
		return refsOf(s), nil, true
	}, nil)
	for id := range conds {
		cc.check(id)
	}
	// policy sets: calls, and the condition sets they use
	pc := newChecker(limit, out.Policies, func(id string) ([]string, []string, bool) {
		s, ok := pols[id]
		if !ok {
			return nil, nil, false
		}
		return callsOf(s), refsOf(s), true
	}, out.Conditions)
	for id := range pols {
		pc.check(id)
	}
	if p.Direct != "" {
		_, out.Unusable = out.Policies[p.Direct]
	}
	if len(out.Policies) == 0 {
		out.Policies = nil
	}
	if len(out.Conditions) == 0 {
		out.Conditions = nil
	}
	return out
}

// usablePolicy is p, or one that rejects every flow when p's primary set
// cannot be used.
func usablePolicy(p *policy.Config) *policy.Config {
	if p == nil || p.Direct == "" || !CheckSets(p).Unusable {
		return p
	}
	q := policy.NewConfig()
	q.MaxDepth, q.System = p.MaxDepth, p.System
	q.Direct = UnusableID
	q.Policies = []policy.PolicySet{{ID: UnusableID, Name: UnusableID, Rules: []policy.Rule{},
		Default: &policy.Terminal{Type: policy.TermDeny, Reject: true}}}
	return q
}

type checker struct {
	limit int
	out   map[string]SetIssue
	// edges: the sets id leads to (same kind) and the other sets it uses
	// (checked before: their issues in used); ok false: no such set
	edges func(id string) (next, uses []string, ok bool)
	used  map[string]SetIssue
	// done: the longest chain from a usable set (its length and ids)
	done  map[string][]string
	stack []string
}

func newChecker(limit int, out map[string]SetIssue, edges func(string) ([]string, []string, bool), used map[string]SetIssue) *checker {
	return &checker{limit: limit, out: out, edges: edges, used: used, done: map[string][]string{}}
}

// check returns the longest chain from id (nil when id cannot be used,
// with its issue in c.out).
func (c *checker) check(id string) []string {
	if chain, ok := c.done[id]; ok {
		return chain
	}
	if _, bad := c.out[id]; bad {
		return nil
	}
	if i := slices.Index(c.stack, id); i >= 0 {
		// a cycle: every set on it
		cycle := append(slices.Clone(c.stack[i:]), id)
		for j, m := range c.stack[i:] {
			if _, bad := c.out[m]; !bad {
				c.out[m] = SetIssue{Reason: "cycle", Chain: rotate(cycle, j)}
			}
		}
		return nil
	}
	next, uses, ok := c.edges(id)
	if !ok {
		c.done[id] = []string{}
		return c.done[id]
	}
	c.stack = append(c.stack, id)
	defer func() { c.stack = c.stack[:len(c.stack)-1] }()
	var longest []string
	issue := (*SetIssue)(nil)
	for _, u := range uses {
		if _, bad := c.used[u]; bad && issue == nil {
			issue = &SetIssue{Reason: "uses", Chain: []string{id, u}}
		}
	}
	for _, n := range next {
		chain := c.check(n)
		if _, bad := c.out[id]; bad {
			return nil // id itself is on a cycle found below
		}
		if chain == nil {
			if issue == nil {
				issue = &SetIssue{Reason: "uses", Chain: []string{id, n}}
			}
			continue
		}
		if len(chain) > len(longest) {
			longest = chain
		}
	}
	if issue != nil {
		c.out[id] = *issue
		return nil
	}
	chain := append([]string{id}, longest...)
	if len(chain) > c.limit {
		c.out[id] = SetIssue{Reason: "depth", Chain: chain}
		return nil
	}
	c.done[id] = chain
	return chain
}

// rotate starts the closed cycle (first id repeated last) at position j.
func rotate(cycle []string, j int) []string {
	open := cycle[:len(cycle)-1]
	out := append(slices.Clone(open[j:]), open[:j]...)
	return append(out, out[0])
}

// callsOf: the policy sets s calls (enabled rules, nested flows, defaults).
func callsOf(s *policy.Set) []string {
	var out []string
	var term func(t *policy.Terminal)
	var rules func(rs []policy.Rule)
	term = func(t *policy.Terminal) {
		if t == nil {
			return
		}
		switch t.Type {
		case policy.TermCall:
			if t.Policy != "" && !slices.Contains(out, t.Policy) {
				out = append(out, t.Policy)
			}
		case policy.TermFlow:
			rules(t.Rules)
			term(t.Default)
		}
	}
	rules = func(rs []policy.Rule) {
		for i := range rs {
			if rs[i].Enabled {
				term(&rs[i].Then)
			}
		}
	}
	rules(s.Rules)
	term(s.Default)
	return out
}

// refsOf: the condition sets s refers to (enabled rules, nested flows).
func refsOf(s *policy.Set) []string {
	var out []string
	var cond func(c *policy.Condition)
	cond = func(c *policy.Condition) {
		if c == nil {
			return
		}
		if c.Type == policy.CondRef && c.Ref != "" && !slices.Contains(out, c.Ref) {
			out = append(out, c.Ref)
		}
		for i := range c.Items {
			cond(&c.Items[i])
		}
		cond(c.Item)
	}
	var rules func(rs []policy.Rule)
	rules = func(rs []policy.Rule) {
		for i := range rs {
			if !rs[i].Enabled {
				continue
			}
			cond(rs[i].When)
			if rs[i].Then.Type == policy.TermFlow {
				rules(rs[i].Then.Rules)
			}
		}
	}
	rules(s.Rules)
	return out
}
