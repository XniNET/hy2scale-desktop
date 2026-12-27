import type { Config, EgressIP, GatewayStatus, Status, Tree } from '@/api';
import type { GatewayRow } from '@/components/gateways/rows';

/** Row / graph key of this device. */
export const SELF_KEY = '__self__';

/**
 * One node of the tree the Network page shows: this device, the configured
 * gateways (roots) and what they expose (nested discovery). Built from the
 * live tree (path → children), the gateways' status and the client's own
 * path settings (nested, disabled_paths).
 */
export interface NodeEntry {
  /** Row key: the qualified path ("G1", "G1/X"), SELF_KEY for this device. */
  key: string;
  name: string;
  is_self?: boolean;
  /** 0 for this device and the gateways. */
  depth: number;
  /** As the parent sees it ("outbound" for the gateways). */
  direction: string;
  connected: boolean;
  /** The path is in disabled_paths (never used). */
  disabled: boolean;
  /** The path is in nested (its children are discovered). */
  nested: boolean;
  native: boolean;
  incompatible: boolean;
  /** Reached through node access with restricted use (traffic only). */
  restricted: boolean;
  /** Attached by node access (a gateway entry). */
  invisible: boolean;
  /** A plain Hysteria 2 entry that reached a hy2scale node: not used,
   *  only its round trip shows. */
  unsupported?: boolean;
  /** Cumulative from this device (ms); 0 unknown, -1 offline. */
  latency_ms: number;
  tx_rate: number;
  rx_rate: number;
  max_rate: number;
  version?: string;
  via?: string;
  /** null / undefined = not reported. */
  egress?: { ipv4?: EgressIP | null; ipv6?: EgressIP | null } | null;
  egress_probed?: boolean;
  conns?: number;
  conns_up?: number;
  /** Punched link: who set it up. */
  punched?: string[];
  exit_node?: boolean;
  /** Roots: the gateway's status. */
  gateway?: GatewayStatus;
  /** Roots: the configured gateway (with its status), connected or not. */
  gw?: GatewayRow;
  children?: NodeEntry[];
}


const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);

/** The node name a connected gateway's paths start with. */
export const gatewayNode = (g: GatewayStatus) => g.actual || g.name;

/**
 * The tree: this device first, then every configured gateway (a connected
 * one with everything it reports: the gateway's own nesting decides what
 * that is. This device's identity never appears, no node repeats on a
 * path, and children of a disabled path are hidden.
 */
export function buildNodeTree(status: Status | null, tree: Tree, cfg: Config | undefined): { self: NodeEntry; roots: NodeEntry[] } {
  const selfName = status?.name || cfg?.name || '';
  const selfIds = new Set([selfName, cfg?.instance || ''].filter(Boolean));
  const disabledPaths = new Set(cfg?.disabled_paths ?? []);
  const cfgDisabled = new Set((cfg?.gateways ?? []).filter((g) => g.disabled).map((g) => g.name));

  // Latencies in the tree are one hop each (parent to child, as core
  // reports them): a node's distance from this device is its parent's
  // plus its own hop.
  const kids = (path: string, ancestors: string[], depth: number, parentCum: number): NodeEntry[] | undefined => {
    if (disabledPaths.has(path)) return undefined;
    const list = tree[path];
    if (!list?.length) return undefined;
    const out: NodeEntry[] = [];
    for (const c of list) {
      if (selfIds.has(c.name) || ancestors.includes(c.name)) continue;
      const key = `${path}/${c.name}`;
      const connected = c.connected !== false;
      const raw = typeof c.latency_ms === 'number' ? c.latency_ms : 0;
      const lat = !connected ? -1 : raw > 0 ? raw + parentCum : raw;
      const e: NodeEntry = {
        key,
        name: c.name,
        depth,
        direction: c.direction || '',
        connected,
        disabled: disabledPaths.has(key),
        nested: true,
        native: !!c.native,
        incompatible: !!c.incompatible,
        restricted: !!c.restricted,
        invisible: false,
        latency_ms: lat,
        tx_rate: c.tx_rate || 0,
        rx_rate: c.rx_rate || 0,
        max_rate: c.max_rate || 0,
        version: c.version || undefined,
        via: c.via || undefined,
        egress: c.egress ?? null,
        egress_probed: !!c.egress_probed,
        conns: c.conns,
        conns_up: c.conns_up,
        punched: c.punched?.length ? c.punched : undefined,
        exit_node: c.exit_node,
      };
      if (connected && !c.native) e.children = kids(key, [...ancestors, c.name], depth + 1, lat > 0 ? lat : 0);
      out.push(e);
    }
    return out.sort(byName);
  };

  const self: NodeEntry = {
    key: SELF_KEY, name: selfName, is_self: true, depth: 0, direction: 'local', connected: true,
    disabled: false, nested: false, native: false, incompatible: false, restricted: false, invisible: false,
    latency_ms: 0, tx_rate: status?.traffic.exit_up_rate || 0, rx_rate: status?.traffic.exit_down_rate || 0, max_rate: 0,
  };

  // Every configured gateway is a root: a connected one with what it
  // exposes, an offline or disabled one on its own (keyed by its name).
  const roots: NodeEntry[] = [];
  const seen = new Set<string>();
  const byStatus = new Map((status?.gateways ?? []).map((g) => [g.name, g]));
  for (const c of cfg?.gateways ?? []) {
    const g = byStatus.get(c.name);
    const row: GatewayRow = { cfg: c, st: g };
    if (!g?.connected || cfgDisabled.has(c.name)) {
      if (seen.has(c.name)) continue;
      seen.add(c.name);
      const unsupported = !c.disabled && g?.phase === 'unsupported';
      roots.push({
        key: c.name, name: c.name, depth: 0, direction: 'outbound', connected: false,
        disabled: !!c.disabled, nested: false, native: !!g?.native, incompatible: false,
        restricted: !g?.native && g?.mode === 'restricted', invisible: !g?.native, unsupported,
        latency_ms: unsupported && g?.latency_ms ? g.latency_ms : -1,
        tx_rate: 0, rx_rate: 0, max_rate: 0, gateway: g, gw: row,
      });
      continue;
    }
    const name = gatewayNode(g);
    if (seen.has(name) || selfIds.has(name)) continue;
    seen.add(name);
    const lat = g.latency_ms && g.latency_ms > 0 ? g.latency_ms : 0;
    const e: NodeEntry = {
      key: name,
      name,
      depth: 0,
      direction: 'outbound',
      connected: true,
      disabled: disabledPaths.has(name),
      nested: !g?.native,
      native: !!g?.native,
      incompatible: false,
      restricted: g.mode === 'restricted',
      invisible: !g?.native,
      latency_ms: lat,
      tx_rate: g.tx_rate || 0,
      rx_rate: g.rx_rate || 0,
      max_rate: 0,
      egress: g.egress ?? null,
      conns: g.conns,
      conns_up: g.conns_up,
      version: g.version,
      punched: g.punched && selfName ? [selfName] : undefined,
      gateway: g,
      gw: row,
    };
    if (!g?.native) e.children = kids(name, [name], 1, lat);
    if (e.restricted) markRestricted(e.children);
    roots.push(e);
  }
  roots.sort(byName);
  return { self, roots };
}

function markRestricted(list?: NodeEntry[]) {
  for (const n of list ?? []) {
    n.restricted = true;
    markRestricted(n.children);
  }
}

/** From this rate on (bytes/s, the busier direction) a line shows arrows: what
 *  keeps an idle connection alive stays below it. The phone app uses the same. */
export const FLOW_MIN = 1000;
export const flowing = (r: { txRate: number; rxRate: number }) => Math.max(r.txRate, r.rxRate) >= FLOW_MIN;

/** Below the gateways core reports no rates (0): unknown rather than idle. */
export const rateUnknown = (n: NodeEntry) => n.depth > 0 && !n.tx_rate && !n.rx_rate;

/** The entry a row key points at. */
export function findEntry(self: NodeEntry, roots: NodeEntry[], key: string): NodeEntry | undefined {
  if (key === SELF_KEY) return self;
  const segs = key.split('/');
  let list = roots;
  let cur: NodeEntry | undefined;
  for (const s of segs) {
    cur = list.find((n) => n.name === s);
    if (!cur) return undefined;
    list = cur.children ?? [];
  }
  return cur;
}

/** Every entry, depth first. */
export function walkEntries(list: NodeEntry[], fn: (n: NodeEntry) => void) {
  for (const n of list) {
    fn(n);
    if (n.children) walkEntries(n.children, fn);
  }
}

/** Whether every hop down to `key` is up and enabled. */
export function reachableAt(roots: NodeEntry[], key: string): boolean {
  let list = roots;
  for (const s of key.split('/')) {
    const n = list.find((x) => x.name === s);
    if (!n || !n.connected || n.disabled || n.latency_ms < 0) return false;
    list = n.children ?? [];
  }
  return true;
}

/** Every path the live tree knows (gateway names first), e.g. for autocomplete. */
export function treePaths(tree: Tree, gateways: GatewayStatus[]): string[] {
  const out = new Set<string>();
  for (const g of gateways) if (g.connected) out.add(gatewayNode(g));
  for (const [path, list] of Object.entries(tree)) {
    out.add(path);
    for (const c of list) {
      const segs = path.split('/');
      if (!segs.includes(c.name)) out.add(`${path}/${c.name}`);
    }
  }
  return [...out].sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));
}
