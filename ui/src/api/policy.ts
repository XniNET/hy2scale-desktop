// Policy shapes (core/policy), as hy2scale's panel has them.
import type { QualityTuning } from './quality';

/** Condition sets / policy sets / direct entry (docs/v1.4.0-policy.md). */

export type CondField =
  | 'src_kind' | 'user' | 'src_node' | 'src_ip' | 'src_port' | 'in_iface' | 'src_mac'
  | 'proto' | 'dst_ip' | 'dst_port' | 'dst_domain' | 'dst_geo' | 'dst_asn'
  /** this device's own field: the program that opened the connection */
  | 'app';

export type Cond =
  | { type: 'all' | 'any'; items: Cond[] }
  | { type: 'not'; item: Cond }
  | { type: 'ref'; ref: string }
  | { type: 'match'; field: CondField; values: string[] };

export type Terminal =
  | { type: 'deny'; reject?: boolean }
  | { type: 'exit'; paths: string[]; mode?: '' | 'quality' | 'aggregate'; quality?: QualityTuning; exit_iface?: string; expand?: boolean }
  | { type: 'iface'; iface: string; src?: string }
  | { type: 'call'; policy: string }
  | { type: 'default' };

/** An end: policy sets end in a terminal, condition sets in a result. */
export type End = Terminal | { type: 'result'; result: boolean };
/** A nested flow: rules like a set's; no default = continue with the next outer rule. */
export interface Flow { type: 'flow'; rules: Rule[]; default?: End }
export type Action = End | Flow;

export interface Rule { id: string; name?: string; enabled: boolean; when?: Cond; then: Action }
export type CondRule = Rule;
export type PolicyRule = Rule;

export interface SetRef { kind: 'user' | 'proxy' | 'wireguard' | 'vpn' | 'policy' | 'condition' | 'direct'; id: string; name: string }
/** Condition sets and policy sets are the same flow; only their ends differ. */
export interface PolicySet { id: string; name: string; rules: Rule[]; default?: End; refs?: SetRef[]; warnings?: string[] }
export type ConditionSet = PolicySet;

export type OnStop = 'open' | 'block';
export interface SystemLocal { enabled: boolean; dns: boolean; on_stop: OnStop }
export interface SystemForward { enabled: boolean; interfaces: string[]; sources: string[]; dns: boolean; on_stop: OnStop }
export interface PolicySystem { local: SystemLocal; forward: SystemForward; local_nets?: boolean }

export interface PolicyConfig {
  max_depth: number;
  direct: string;
  system: PolicySystem;
  conditions: ConditionSet[];
  policies: PolicySet[];
  /** the other rule groups (the sets above are the default one) */
  groups?: RuleGroup[];
  migrated_notice?: boolean;
}

/**
 * A rule group: its own condition and policy sets (they refer only to each
 * other) and its primary policy set (direct), as the policy's own sets are
 * the default group.
 */
export interface RuleGroup {
  id: string;
  name: string;
  direct: string;
  conditions: ConditionSet[];
  policies: PolicySet[];
}

export interface Avail { available: boolean; reason?: string }
export interface PolicyCapabilities {
  system: { local: Avail; forward: Avail & { ip_forward?: boolean } };
  heartbeat: Avail; iface_terminal: Avail; geoip: boolean; dns_proxy: Avail;
}
export interface PolicyIface { name: string; type: string; addrs: string[]; up: boolean; members?: string[] }
/** hy2scale node-only (Linux capture); kept so shared editors compile. */
export interface PolicyStatus {
  local: { active: boolean; error?: string };
  forward: { active: boolean; error?: string };
  heartbeat?: { ok: boolean; last?: string };
}

export interface PolicyTestRequest {
  start?: string;
  source: { kind: string; user?: string; ip?: string; port?: number; iface?: string; mac?: string; node?: string };
  dest: { host?: string; ip?: string; port: number; proto: 'tcp' | 'udp' };
}
export interface PolicyTestResult {
  chain: { policy: string; policy_name: string; rule: string; rule_name?: string; path: number[]; otherwise?: boolean; depth: number }[];
  terminal: Terminal;
  reason?: string;
  fields?: Record<string, string>;
}

