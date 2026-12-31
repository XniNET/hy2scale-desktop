// Shapes of the daemon's control API (Go: internal/api, internal/client,
// internal/engine, core/node) and of the app shell (internal/uiserver).
import type { ConditionSet, PolicyConfig, PolicySet } from './policy';

export type CaptureState = 'off' | 'connecting' | 'on' | 'error';

export interface State {
  state: CaptureState;
  since: string;
  error?: string;
}

export interface Cause {
  policy?: string;
  path: string;
  rule?: string;
  reason: string;
  full?: boolean;
}

/** Why a set cannot be used: a chain longer than the depth limit, a cycle, or a set it uses that cannot be. */
export interface SetIssue { reason: 'depth' | 'cycle' | 'uses'; chain: string[] }
/** A rule group's sets that cannot be used; unusable: its primary set is one (the group takes no traffic). */
export interface SetIssues { policies?: Record<string, SetIssue>; conditions?: Record<string, SetIssue>; unusable?: boolean }

export interface CaptureSummary {
  /** the rule mode's group cannot take traffic: every flow its rules decide is rejected */
  group_unusable?: boolean;
  mode: 'selective' | 'full';
  full4?: boolean;
  full6?: boolean;
  prefixes: number;
  host_routes: number;
  /** while capture is on: block traffic to the capture set elsewhere, or let it out */
  on_loss?: 'block' | 'open' | string;
  /** the block guard is in place (as last synced) */
  guard_installed?: boolean;
  /** another program's tunnel that also takes all traffic (its interface) */
  rival?: string;
  /** while capture is on: exits that do not answer the flows sent to them */
  exits_down?: { paths: string[]; since: string; error: string }[];
  full_by?: Cause[];
  /** the rules that make the dynamic way take over everything, whatever way is chosen */
  dynamic_full_by?: Cause[];
}

export interface Traffic {
  exit_up: number;
  exit_down: number;
  direct_up: number;
  direct_down: number;
  active: number;
  total: number;
  denied_total: number;
}

export interface TrafficNow extends Traffic {
  up_rate: number;
  down_rate: number;
  exit_up_rate: number;
  exit_down_rate: number;
}

export interface TrafficSample {
  t: number;
  exit_up: number;
  exit_down: number;
  direct_up: number;
  direct_down: number;
}

export interface GatewayStatus {
  name: string;
  actual?: string;
  addr?: string;
  connected: boolean;
  since?: string;
  mode?: 'restricted' | 'full';
  last_error?: string;
  /** connecting (dial or punch in progress), connected, retrying (until retry_at), disabled */
  /** unsupported: a plain entry that reached a hy2scale node (not used, latency only) */
  phase: 'connecting' | 'connected' | 'retrying' | 'disabled' | 'unsupported';
  retry_at?: string;
  punched?: boolean;
  /** how this device sends on the connection: "bbr", "bbr (<profile>)", "brutal <n> Mbps" */
  send?: string;
  /** round trip per configured address (ms; -1 = down) */
  addr_latency?: Record<string, number>;
  /** the gateway's public addresses per family, as it reports them */
  egress?: { ipv4?: EgressIP | null; ipv6?: EgressIP | null } | null;
  /** interfaces the gateway offers as exit interface; absent: an older node */
  exit_ifaces?: ExitIface[];
  latency_ms?: number;
  tx_rate?: number;
  rx_rate?: number;
  conns?: number;
  conns_up?: number;
  /** the hy2scale version the gateway reported (while connected) */
  version?: string;
  /** older than 1.5.0: no member networks through it */
  node_only?: boolean;
  /** a plain Hysteria 2 server (found out when it connects): an exit only */
  native?: boolean;
}

export interface ReconcileStats {
  applies: number;
  repairs: number;
  last_repair?: string;
  last_report?: string;
  last_error?: string;
  /** another interface's routes inside the capture set (they take that part away) */
  shadowed?: string[];
}

export interface Status {
  /** this device's own public addresses (direct connections leave from them) */
  public_ip?: { ipv4?: string; ipv6?: string };
  version: string;
  core_version: string;
  name: string;
  started: string;
  state: State;
  capture: CaptureSummary;
  gateways: GatewayStatus[];
  traffic: TrafficNow;
  reconcile: ReconcileStats;
  /** the configuration's revision now (GET /config); older daemons leave it out */
  config_revision?: string;
}

export interface System {
  os: 'darwin' | 'windows' | string;
  arch: string;
  version: string;
  core_version: string;
  hostname: string;
  instance: string;
  tun?: string;
  uplink?: string;
  uplink_v4: boolean;
  uplink_v6: boolean;
  uplink_dns?: string[];
  config_path: string;
  block_other_dns: boolean;
}

/** A node as its parent sees it (core/node TreePeer). */
export interface TreePeer {
  name: string;
  exit_node: boolean;
  direction: string;
  via: string;
  latency_ms: number;
  nested: boolean;
  disabled?: boolean;
  native?: boolean;
  version?: string;
  conns?: number;
  conns_up?: number;
  punched?: string[];
  tx_rate: number;
  rx_rate: number;
  max_rate?: number;
  /** public address per family; null = unknown */
  egress: { ipv4?: EgressIP | null; ipv6?: EgressIP | null } | null;
  egress_probed?: boolean;
  /** the node's attributes, as it publishes them (exit_ifaces, ...) */
  attrs?: Record<string, unknown>;
  connected?: boolean;
  incompatible?: boolean;
  /** reached by node access by user (restricted mode) */
  restricted?: boolean;
  [k: string]: unknown;
}

export interface EgressIP {
  ip?: string;
  ok?: boolean;
  [k: string]: unknown;
}

/** path ("G1", "G1/X") → its children. */
export type Tree = Record<string, TreePeer[]>;

export interface PunchConfig {
  signal: string[];
  family?: '' | 'ipv4' | 'ipv6';
  no_port_map?: boolean;
  no_birthday?: boolean;
}

export interface Gateway {
  name: string;
  addrs: string[];
  punch?: PunchConfig;
  password: string;
  sni?: string;
  insecure?: boolean;
  ca?: string;
  /** Brutal rates (bytes/s) of this device's upload / download; unset = BBR for that direction */
  max_tx?: number;
  max_rx?: number;
  /** BBR profile of the upload where not Brutal; unset = this device's */
  bbr_profile?: BBRProfile;
  disabled?: boolean;
  /** Salamander password of a plain Hysteria 2 server */
  obfs?: string;
}

export type BBRProfile = '' | 'standard' | 'conservative' | 'aggressive';

/** The configuration file (daemon.File). */
export interface Config {
  name: string;
  instance: string;
  gateways: Gateway[];
  nested?: string[];
  disabled_paths?: string[];
  policy?: PolicyConfig | null;
  /** the other rule groups (the root rules are the default one) */
  rule_groups?: RuleGroup[];
  geoip?: string[];
  dns_upstreams?: string;
  /** dns.block_doh: refuse encrypted DNS to well-known resolvers (unset = on) */
  dns?: { block_doh?: boolean; remote?: string };
  /** BBR profile of every gateway connection not sent with Brutal and without its own; unset = standard */
  bbr_profile?: BBRProfile;
  tun: { name: string; mtu: number; on_loss?: '' | 'block' | 'open' };
  connect: boolean;
  /** How traffic is captured while connected (absent: a service without modes). */
  capture?: CaptureMode;
}

/**
 * The mode behind the title bar's capsule. rule: the policy decides
 * (dynamic: only what the rules may send elsewhere is captured; all: every
 * flow enters the client). global: every flow leaves through one exit
 * (lan: whether the local network stays direct).
 */
export interface CaptureMode {
  mode?: 'rule' | 'global';
  scope?: 'members' | 'dynamic' | 'all';
  exit?: string[];
  lan?: 'direct' | 'exit';
  /** the rule group the rule mode uses; absent = the default group (the root rules) */
  group?: string;
}

/**
 * A rule group: its own condition and policy sets (they refer only to each
 * other) and its primary policy set (direct), as the root rules are the
 * default group.
 */
export interface RuleGroup {
  id: string;
  name: string;
  direct: string;
  conditions: ConditionSet[];
  policies: PolicySet[];
}

export interface ConfigDoc {
  revision: string;
  path: string;
  config: Config;
}

export type FlowAction = 'exit' | 'default' | 'deny' | 'reject' | 'failed';

export interface FlowInfo {
  id: number;
  net: 'tcp' | 'udp' | string;
  src: string;
  dst: string;
  host?: string;
  action: FlowAction;
  paths?: string[];
  mode?: '' | 'quality' | 'aggregate';
  policy?: string;
  policy_name?: string;
  rule?: string;
  rule_name?: string;
  rule_path?: number[];
  reason?: string;
  start: string;
  end?: string;
  up: number;
  down: number;
  error?: string;
  /** the program that opened the flow (best effort) */
  process?: string;
  pid?: number;
  process_path?: string;
  /** the app the program belongs to, itself when it is one */
  app?: string;
  app_path?: string;
  /** a background service (Windows): the folder its app is installed in */
  app_root?: string;
  /** the exit paths the flow actually took (quality: the one chosen) */
  via?: string[];
}

export interface Flows {
  live: FlowInfo[];
  recent: FlowInfo[];
}

export interface LogEntry {
  seq: number;
  time: string;
  level: 'info' | 'warn' | 'error';
  source: string;
  msg: string;
}

export interface Capture extends CaptureSummary {
  list: string[];
  truncated?: boolean;
  host_list: string[];
  causes: Cause[];
  always: string[];
  dns_servers: string[];
}

export interface Explain {
  net?: 'tcp' | 'udp' | 'icmp';
  host: string;
  port: number;
  /** by this rule group's rules alone ('' = default), whatever the mode; absent = as the client decides now */
  group?: string;
}

export interface Decision {
  action: Exclude<FlowAction, 'failed'>;
  paths?: string[];
  mode?: '' | 'quality' | 'aggregate';
  policy?: string;
  policy_name?: string;
  rule?: string;
  rule_name?: string;
  rule_path?: number[];
  reason?: string;
  chain?: { policy: string; policy_name: string; rule: string; rule_name?: string; path: number[]; otherwise?: boolean; depth: number }[];
  fields?: Record<string, string>;
  captured: boolean;
  error?: string;
}

/** core/geoip Result for one address. */
export interface GeoResult {
  private?: boolean;
  country?: string;
  continent?: string;
  region?: string;
  city?: string;
  postal?: string;
  lat?: number;
  lon?: number;
  tz?: string;
  asn?: number;
  org?: string;
  names_lang?: string;
  error?: string;
}

export interface GeoAnswer {
  available: boolean;
  results: Record<string, GeoResult>;
}

/** The app shell (not the daemon). */
export interface ShellInfo {
  version: string;
  os: string;
  arch: string;
  /** the app starts at login */
  autostart: boolean;
  /** the installed app (Windows: Program Files), not a portable copy */
  installed?: boolean;
  /** this newer copy took over from a running older one */
  replaced?: 'installed' | 'portable';
  /** an update downloaded by the client: this copy installs itself without asking again */
  apply?: boolean;
  /** the daemon: installed as a service, reachable, or refusing this account;
   * outdated / newer: its version against this app's;
   * portable: it runs for this run of the app only (Windows) */
  service: { installed: boolean; running: boolean; denied?: boolean; path?: string; version?: string; outdated?: boolean; newer?: boolean; portable?: boolean };
  /** dev harness: native actions are simulated */
  dev?: boolean;
  /** sites open in native web views (else the page frames them) */
  webview?: boolean;
}

/** One line of the event stream. */
export type LiveEvent =
  | { type: 'status'; data: Status }
  | { type: 'tree'; data: Tree }
  | { type: 'log'; data: LogEntry }
  | { type: 'flows'; data: Flows }
  | { type: 'daemon'; data: { up: boolean; error?: string } }
  | { type: 'shell'; data: Partial<ShellInfo> }
  | { type: 'navigate'; data: string }
  | { type: 'install'; data: { step: string } };

/** A member's exit choice for this device in a client network. */
export interface ClientNetworkExit {
  device: string;
  /** all traffic, or only prefixes */
  all: boolean;
  prefixes: string[] | null;
}

export type ClientMemberRole = 'creator' | 'admin' | 'member';

export interface ClientMembershipEvent {
  kind: 'genesis' | 'join' | 'remove' | 'leave' | 'settings' | 'role' | 'transfer' | 'rotate';
  author: string;
  target: string;
  at: number;
  valid: boolean;
  reason: string;
}

/** A device of a client network, as this device sees it. */
export interface ClientMember {
  device: string;
  name: string;
  role?: ClientMemberRole;
  ipv4: string;
  ipv6: string;
  /** the member lets others use it as exit */
  allow_exit: boolean;
  /** the member lets others reach each other through it */
  allow_relay: boolean;
  online: boolean;
  /** how it is reached: direct, relay path, or offline */
  path: string;
  latency_ms: number | null;
  last_seen: string | null;
  /** this device's path mode toward the member */
  path_mode?: MemberPathMode;
  /** online, but only reachable through another member */
  relay_only?: boolean;
  /** offline here although met on a public service: no path to it, and nothing relays */
  no_relay?: boolean;
  /** the member's own public addresses ("" = unknown) */
  public_ipv4?: string;
  public_ipv6?: string;
}

export type MemberPathMode = 'quality' | 'aggregate';

/** This device's settings for its paths to one member (only this device's own). */
export interface MemberPathConfig {
  mode: MemberPathMode | '';
  order: string[] | null;
  /** null = the default ["direct"] */
  preferred: string[] | null;
  disabled: string[] | null;
  custom: string[] | null;
}

export interface MemberPathView {
  id: string;
  path: string;
  kind: 'direct' | 'room' | 'member' | 'custom';
  builtin: boolean;
  disabled: boolean;
  preferred: boolean;
  usable: boolean;
  reason?: string;
  detail?: string;
  active: boolean;
  latency_ms: number | null;
  lines?: number;
  via?: string;
}

export interface MemberPathsView {
  network: string;
  device: string;
  name: string;
  online: boolean;
  mode: MemberPathMode;
  relay_only: boolean;
  config: MemberPathConfig;
  /** in the order they are chosen */
  paths: MemberPathView[];
}

export interface MemberPathCheck { path: string; usable: boolean; reason: string; detail: string }

/** How one direction of a member pair sends on a direct route ("" = default: BBR at the sender's outbound profile). */
export type MemberCongestionMode = '' | 'bbr' | 'brutal';
export interface MemberCongestionSetting {
  mode: MemberCongestionMode;
  /** bbr: "" = the sender's outbound profile */
  profile: BBRProfile;
  /** brutal: the send rate */
  mbps: number;
}

/** The congestion setting of this device and a member (send: this device → member; receive: member → this device). */
export interface MemberCongestionView {
  network: string;
  device: string;
  send: MemberCongestionSetting;
  receive: MemberCongestionSetting;
  /** this device's send record (0 and null when never set) */
  version: number;
  updated_at: string | null;
  /** the member's send record, this device's receive */
  receive_version: number;
  receive_updated_at: string | null;
  /** this device's sending now, per live connection: route "direct", "room:<node>", "member:<device>", "custom:<path>" */
  active: {
    route: string;
    mode: string;
    /** a member relay or custom route: how this device's first hop carries it */
    relay?: 'forward' | 'terminate';
    /** terminate: how this device sends its own hop */
    hop?: string;
  }[];
  /** this device's outbound BBR profile ("" = standard) */
  profile: BBRProfile;
}

export type GeoMode = 'manual' | 'auto';
export interface GeoDatabase {
  kind: 'city' | 'country' | 'asn';
  type: string;
  source: 'upload' | 'dbip' | 'iplocate';
  build?: string;
  size: number;
}
/** A list of places (state none: no city database; building: being read). */
export interface GeoPlaces {
  state: 'none' | 'building' | 'ready';
  items: { key: string; name: string }[];
}
/** The GeoIP databases and their automatic updates. */
export interface GeoStatus {
  available: boolean;
  mode: GeoMode;
  databases: GeoDatabase[];
  auto: {
    state: 'idle' | 'checking' | 'error';
    source: '' | 'dbip' | 'iplocate';
    last_check: string;
    last_update: string;
    next_check: string;
    error: string;
    reason: '' | 'no_list';
  };
}

/** How members' direct paths are made: no_birthday unset = the many-port method on. */
export interface DirectSettings { no_birthday: boolean; rotate: boolean }

/** What this device relays for other members (0 = no limit). */
export interface RelayBudget { total_kbps: number; pair_kbps: number }
export interface RelayUsage {
  budget: RelayBudget;
  kbps: number;
  pairs: { a: string; b: string; kbps: number; limited: boolean }[];
  /** how member relays carry traffic: forward (default) or terminate each hop */
  mode: MemberRelayMode;
}
export type MemberRelayMode = 'forward' | 'terminate';

/** A client network this device has joined. */
export interface ClientNetwork {
  id: string;
  name: string;
  creator: string;
  role?: ClientMemberRole;
  my_rights: string[];
  events: ClientMembershipEvent[];
  enabled: boolean;
  allow_exit: boolean;
  /** members may reach others through this device (@this/@other) */
  allow_relay: boolean;
  derp: string[];
  exit: ClientNetworkExit | null;
  state: 'off' | 'offline' | 'online' | 'waiting_for_admission' | 'waiting_for_members' | 'cannot_rendezvous' | 'channel_off' | 'derp_off' | 'full' | 'room_error' | 'range_conflict' | 'membership_persistence_failed' | 'removed' | 'left';
  departure?: ClientMembershipEvent;
  reason?: string;
  /** as an exit, members may also reach this host's own networks (its LAN) */
  allow_exit_lan?: boolean;
  /** no mDNS, SSDP or subnet broadcasts to and from members */
  discovery_off?: boolean;
  /** why this host keeps the network off: its range overlaps an address or route the host already has */
  host_conflict?: string;
  device: string;
  ipv4: string;
  ipv6: string;
  ipv4_prefix: string;
  ipv6_prefix: string;
  members: ClientMember[];
}

export type InviteExpiry = '1h' | '24h' | '7d' | 'never';

/** An invite this device made and what became of it. */
export interface NetworkInvite {
  id: string;
  state: 'unused' | 'used' | 'expired' | 'revoked';
  issued_at: string;
  expires_at: string;
  requires_approval: boolean;
  /** the invite itself, of an unused one */
  invite?: string;
  /** when it was used or revoked, and who joined with it */
  at?: string;
  device?: string;
}

export interface PendingAdmission {
  id: string;
  device: string;
  sas: string;
}

export interface ClientNetworkPatch {
  name?: string;
  ipv4_range?: string;
  my_ipv4?: string;
  enabled?: boolean;
  allow_exit?: boolean;
  allow_exit_lan?: boolean;
  allow_relay?: boolean;
  discovery_off?: boolean;
  derp?: string[];
  exit?: ClientNetworkExit | null;
}

/** An interface a node offers as exit interface (hy2scale's exit_ifaces). */
export interface ExitIface {
  name: string;
  parent?: string;
  up: boolean;
  addrs?: string[];
}

/** A path through client-network members (@nas, @relay/@nas, G1/@nas): usable, or why not. */
export interface MemberPathStatus {
  path: string;
  usable: boolean;
  reason?: string;
  code?: 'no_exit' | 'no_relay' | 'offline' | 'unknown' | 'ambiguous' | 'no_derp' | 'apart' | 'node_after_member' | 'disabled' | 'repeated' | 'too_long' | 'invalid' | 'unavailable' | 'other';
}

// Custom canvases of the Nodes topology (hy2scale's): node positions, edge
// bends and label positions. The automatic layouts are computed in the UI.
/** A bend relative to the chord between the two node centres: u along, v across. */
export interface GraphWaypoint { u: number; v: number }
export interface GraphCanvasEdge { waypoints?: GraphWaypoint[]; label_t?: number }
export interface GraphCanvas {
  id: string;
  name: string;
  nodes: Record<string, { x: number; y: number }> | null;
  edges: Record<string, GraphCanvasEdge> | null;
}

/** A port this device opens through an exit (daemon/forward.go). */
export type ForwardKind = 'tcp' | 'udp' | 'proxy';
export interface Forward {
  id: string;
  path: string;
  kind: ForwardKind;
  /** host:port (tcp, udp) */
  target?: string;
  /** 127.0.0.1:port */
  listen: string;
  created: string;
  conns: number;
  up: number;
  down: number;
  error?: string;
}
