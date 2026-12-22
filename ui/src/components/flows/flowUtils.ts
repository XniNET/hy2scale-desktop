import type { FlowInfo, Flows } from '@/api';

/** The filter groups of the connections list. */
export type FlowKind = 'exit' | 'direct' | 'denied' | 'failed';

export function flowKind(f: FlowInfo): FlowKind {
  switch (f.action) {
    case 'exit': return 'exit';
    case 'failed': return 'failed';
    case 'deny':
    case 'reject': return 'denied';
    default: return 'direct';
  }
}

/** "host:port" / "[v6]:port" / "ip:port" → the host part. */
export function hostPart(addr: string): string {
  if (!addr) return '';
  if (addr.startsWith('[')) {
    const i = addr.indexOf(']');
    return i > 0 ? addr.slice(1, i) : addr;
  }
  const i = addr.lastIndexOf(':');
  return i > 0 && addr.indexOf(':') === i ? addr.slice(0, i) : addr;
}

/** What a destination is called: the name when known, else the address. */
export const destKey = (f: FlowInfo): string => f.host || hostPart(f.dst);

export const startMs = (f: FlowInfo): number => Date.parse(f.start) || 0;

/** End time in ms; 0 while the flow is live (a zero time counts as unset). */
export function endMs(f: FlowInfo): number {
  if (!f.end) return 0;
  const t = Date.parse(f.end);
  return t > 86400000 ? t : 0;
}

/** Duration in seconds; live flows run until `now`. */
export function durSec(f: FlowInfo, now: number): number {
  const e = endMs(f) || now;
  return Math.max(0, Math.floor((e - startMs(f)) / 1000));
}

/** Rule position "2.1" from rule_path ([2, 1]). */
export const rulePos = (f: FlowInfo): string => (f.rule_path?.length ? f.rule_path.join('.') : '');

/**
 * The rule that decided, as text: "set › rule" by name; a rule without a
 * name is its position ("set #2"), its internal id only when that is unknown.
 */
export function ruleText(f: FlowInfo): string {
  const set = f.policy_name || f.policy || '';
  const pos = rulePos(f);
  if (!f.rule_name && pos) return set ? `${set} #${pos}` : `#${pos}`;
  const rule = f.rule_name || f.rule || '';
  return [set, rule].filter(Boolean).join(' › ');
}

/** Case-insensitive match on host, addresses, rule, policy and path. */
export function flowMatches(f: FlowInfo, q: string): boolean {
  if (!q) return true;
  const hay = [f.host, f.dst, f.src, f.process, f.app, f.policy, f.policy_name, f.rule, f.rule_name, ...(f.paths || [])]
    .filter(Boolean).join('\n').toLowerCase();
  return hay.includes(q);
}

/** Newest first. */
export const byNewest = (a: FlowInfo, b: FlowInfo): number => startMs(b) - startMs(a) || b.id - a.id;

export interface TopDest {
  key: string;
  bytes: number;
  flows: number;
  /** the biggest flow of the destination: its route is shown */
  flow: FlowInfo;
}

/** Destinations ranked by bytes over the live and recent flows. */
export function topDestinations(flows: Flows | null, limit: number): TopDest[] {
  if (!flows) return [];
  const seen = new Set<number>();
  const map = new Map<string, TopDest>();
  for (const f of [...flows.live, ...flows.recent]) {
    if (seen.has(f.id)) continue;
    seen.add(f.id);
    const key = destKey(f);
    if (!key) continue;
    const b = (f.up || 0) + (f.down || 0);
    const cur = map.get(key);
    if (!cur) { map.set(key, { key, bytes: b, flows: 1, flow: f }); continue; }
    cur.bytes += b;
    cur.flows++;
    if (b > (cur.flow.up || 0) + (cur.flow.down || 0)) cur.flow = f;
  }
  return [...map.values()].filter((d) => d.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, limit);
}

/** The policy set standing in for a rule group that cannot take traffic (it rejects every flow). */
export const UNUSABLE_SET = '__unusable';
