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

/** Seconds until the next attempt of a retrying gateway (undefined: none due). */
export function retryIn(r: GatewayRow, now = Date.now()): number | undefined {
  if (r.cfg.disabled || r.st?.phase !== 'retrying' || !r.st.retry_at) return undefined;
  const at = Date.parse(r.st.retry_at);
  if (!Number.isFinite(at)) return undefined;
  return Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * Status cell: Disabled; Connecting (orange) while a dial or punch runs;
 * offline (red) when the last attempt failed; "Retry in Ns" while waiting
 * without an error; else the latency (hy2scale's rules).
 */
export function gatewayStatusCell(t: TFunction, r: GatewayRow): ReactNode {
  if (r.cfg.disabled || r.st?.phase === 'disabled') return <span className="latency latency-na">{t('gateways.disabled')}</span>;
  if (r.st?.phase === 'unsupported') {
    const ms = r.st.latency_ms ?? 0;
    return <span className="latency latency-unsupported" title={t('nodes.unsupportedTitle')}>{ms > 0 ? `${ms}ms` : t('nodes.unsupported')}</span>;
  }
  if (!r.st?.connected) {
    const wait = retryIn(r);
    if (r.st?.phase === 'connecting' || wait === 0) return <span className="latency latency-sync">{t('gateways.connecting')}</span>;
    if (wait !== undefined && !lastError(r)) return <span className="latency latency-sync">{t('gateways.retryIn', { n: wait })}</span>;
    return <span className="latency latency-off">{t('nodes.offline')}</span>;
  }
  const ms = r.st.latency_ms ?? 0;
  if (ms === -1) return <span className="latency latency-off">{t('nodes.offline')}</span>;
  if (ms === 0) return <span className="latency latency-na">—</span>;
  return <span className={`latency ${latencyClass(ms)}`}>{ms}ms</span>;
}

/**
 * The connection state alone (the details dialog; latency has its own
 * field): Disabled, Connected, Connecting, Retrying, or Offline before the
 * service reports the gateway.
 */
export function gatewayStateCell(t: TFunction, r: GatewayRow): ReactNode {
  if (r.cfg.disabled || r.st?.phase === 'disabled') return <span className="latency latency-na">{t('gateways.disabled')}</span>;
  if (r.st?.connected) return <span className="latency latency-good">{t('gateways.connected')}</span>;
  if (r.st?.phase === 'unsupported') return <span className="latency latency-na" title={t('nodes.unsupportedTitle')}>{t('nodes.unsupported')}</span>;
  if (r.st?.phase === 'connecting' || retryIn(r) === 0) return <span className="latency latency-sync">{t('gateways.connecting')}</span>;
  if (r.st?.phase === 'retrying') return <span className={`latency ${lastError(r) ? 'latency-off' : 'latency-sync'}`}>{t('gateways.retrying')}</span>;
  return <span className="latency latency-off">{t('nodes.offline')}</span>;
}

/** Round trip to a configured address (connected gateways), undefined when not measured. */
export function addrLatency(r: GatewayRow, addr: string): number | undefined {
  if (!isConnected(r)) return undefined;
  const ms = r.st?.addr_latency?.[addr];
  return typeof ms === 'number' && ms !== 0 ? ms : undefined;
}

/**
 * Every configured address with its round trip, as hy2scale lists them:
 * `tone` "tip" for the +N tooltip (addr-lat), "detail" for the dialog
 * (latency tiers); a down address reads "timeout".
 */
export function addressLines(t: TFunction, r: GatewayRow, tone: 'tip' | 'detail'): ReactNode[] {
  // configured addresses first, then any other address the gateway was measured at
  const measured = isConnected(r) ? Object.keys(r.st?.addr_latency ?? {}) : [];
  const addrs = [...(r.cfg.addrs ?? []), ...measured.filter((a) => !(r.cfg.addrs ?? []).includes(a))];
  const lines: ReactNode[] = addrs.map((a) => {
    const ms = addrLatency(r, a);
    const lat = ms === undefined ? null : tone === 'tip'
      ? <span className={`addr-lat ${ms > 0 ? 'good' : 'bad'}`}>{ms > 0 ? `${ms}ms` : t('nodes.timeout')}</span>
      : <span className={ms > 0 ? latencyClass(ms) : 'latency-off'}>{ms > 0 ? `${ms}ms` : t('nodes.timeout')}</span>;
    return <span key={a}>{a}{lat && <>{tone === 'tip' ? ' — ' : ' '}{lat}</>}</span>;
  });
  for (const s of r.cfg.punch?.signal ?? []) lines.push(<span key={`p:${s}`}>{t('punch.route')} · {s}</span>);
  return lines;
}

/** The address shown first: the one in use, else the first configured. */
export function addressInUse(r: GatewayRow): string {
  return (r.st?.connected && r.st.addr) || r.cfg.addrs?.[0] || '';
}

// Characters that would corrupt qualified paths (`/`), look wrong in the
// topology (whitespace) or upset YAML consumers (control characters).
const NAME_BANNED_RE = /[/\\\s\x00-\x1f\x7f]/;
export const nameIsValid = (s: string) => !!s && !NAME_BANNED_RE.test(s);

/** The entry `was` now: under its name, or renamed by the service (its server is the same). */
export function findGateway(list: Gateway[] | undefined, was: Gateway): Gateway | undefined {
  const server = (g: Gateway) => JSON.stringify([g.addrs ?? [], g.punch ? 1 : 0, g.password]);
  return list?.find((g) => g.name === was.name) ?? list?.find((g) => server(g) === server(was));
}

/** The name a new entry goes by until its node gives its own: the host, made unique. */
export function standInName(addr: string, taken: string[]): string {
  const host = addr.replace(/:[\d,-]*$/, '').replace(/^\[|\]$/g, '').replace(/[/\\\s\x00-\x1f\x7f]/g, '') || 'node';
  let name = host;
  for (let n = 2; taken.includes(name); n++) name = `${host}-${n}`;
  return name;
}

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
