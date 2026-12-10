import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import type { Config, Gateway, GatewayStatus } from '@/api';
import { latencyClass } from '@/utils/latency';

/** A configured gateway with its live status (matched by name). */
export interface GatewayRow {
  cfg: Gateway;
  st?: GatewayStatus;
}

export function gatewayRows(cfg: Config | undefined, status: GatewayStatus[] | undefined): GatewayRow[] {
  const byName = new Map((status ?? []).map((s) => [s.name, s]));
  return (cfg?.gateways ?? []).map((g) => ({ cfg: g, st: byName.get(g.name) }));
}

export const isConnected = (r: GatewayRow) => !r.cfg.disabled && !!r.st?.connected;

/** The node name the gateway's paths start with. */
export const pathRoot = (r: GatewayRow) => r.st?.actual || r.cfg.name;

/** The last error worth showing (not the "disabled" marker). */
export function lastError(r: GatewayRow): string | undefined {
  if (r.cfg.disabled || r.st?.connected) return undefined;
  const e = r.st?.last_error;
  return e && e !== 'disabled' ? e : undefined;
}

/** Status cell: Disabled, offline (red), else the latency (hy2scale's rules). */
export function gatewayStatusCell(t: TFunction, r: GatewayRow): ReactNode {
  if (r.cfg.disabled) return <span className="latency latency-na">{t('gateways.disabled')}</span>;
  if (!r.st?.connected) return <span className="latency latency-off">{t('nodes.offline')}</span>;
  const ms = r.st.latency_ms ?? 0;
  if (ms === -1) return <span className="latency latency-off">{t('nodes.offline')}</span>;
  if (ms === 0) return <span className="latency latency-na">—</span>;
  return <span className={`latency ${latencyClass(ms)}`}>{ms}ms</span>;
}

/** The address shown first: the one in use, else the first configured. */
export function addressInUse(r: GatewayRow): string {
  return (r.st?.connected && r.st.addr) || r.cfg.addrs?.[0] || '';
}

/** Configured addresses other than the one in use. */
export function otherAddresses(r: GatewayRow): string[] {
  const inUse = addressInUse(r);
  return (r.cfg.addrs ?? []).filter((a) => a !== inUse);
}

// Characters that would corrupt qualified paths (`/`), look wrong in the
// topology (whitespace) or upset YAML consumers (control characters).
const NAME_BANNED_RE = /[/\\\s\x00-\x1f\x7f]/;
export const nameIsValid = (s: string) => !!s && !NAME_BANNED_RE.test(s);

/** Renames the paths rooted at `from` (nested, disabled_paths, punch signalling) to `to`. */
export function renamePaths(c: Config, from: string, to: string) {
  const re = (p: string) => (p === from ? to : p.startsWith(from + '/') ? to + p.slice(from.length) : p);
  if (c.nested) c.nested = c.nested.map(re);
  if (c.disabled_paths) c.disabled_paths = c.disabled_paths.map(re);
  for (const g of c.gateways ?? []) if (g.punch?.signal) g.punch.signal = g.punch.signal.map(re);
}

/** Drops the paths rooted at `root` (nested, disabled_paths). */
export function dropPaths(c: Config, root: string) {
  const keep = (p: string) => p !== root && !p.startsWith(root + '/');
  if (c.nested) c.nested = c.nested.filter(keep);
  if (c.disabled_paths) c.disabled_paths = c.disabled_paths.filter(keep);
}

/** Whether an exit of the rules is `root` or a path through it. */
export function rulesReference(c: Config, root: string): boolean {
  let hit = false;
  const walk = (v: unknown) => {
    if (hit || !v || typeof v !== 'object') return;
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const o = v as Record<string, unknown>;
    if (o.type === 'exit' && Array.isArray(o.paths)
      && o.paths.some((p) => typeof p === 'string' && (p === root || p.startsWith(root + '/')))) { hit = true; return; }
    Object.values(o).forEach(walk);
  };
  walk(c.policy);
  return hit;
}
