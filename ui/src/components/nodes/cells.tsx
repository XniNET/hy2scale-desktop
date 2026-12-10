import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import type { EgressIP } from '@/api';
import { latencyClass } from '@/utils/latency';
import type { NodeEntry } from './model';

/**
 * Status cell of a node row (hy2scale's latencyCell), in this order:
 * syncing, incompatible, disabled, this device (∞), offline, unmeasured
 * (—), else the latency in its tier colour.
 */
export function latencyCell(t: TFunction, n: NodeEntry, syncing = false): ReactNode {
  if (syncing) return <span className="latency latency-sync">{t('nodes.syncing')}</span>;
  if (n.incompatible) return <span className="latency latency-bad">{t('nodes.incompatible')}</span>;
  if (n.disabled) return <span className="latency latency-off">{t('nodes.offline')}</span>;
  if (n.is_self) return <span className="latency latency-good">∞</span>;
  if (!n.connected || n.latency_ms === -1) return <span className="latency latency-off">{t('nodes.offline')}</span>;
  if (n.latency_ms === 0) return <span className="latency latency-na">—</span>;
  return <span className={`latency ${latencyClass(n.latency_ms)}`}>{n.latency_ms}ms</span>;
}

/** hy2scale's version pill ("v1.4.0"); red with ✗ for an incompatible node. */
export function VersionBadge({ version, incompatible, className }: { version: string; incompatible?: boolean; className?: string }) {
  return (
    <span className={clsx('version-badge', incompatible && 'incompatible', className)}>
      v{version.replace(/^v/, '')}{incompatible ? ' ✗' : ''}
    </span>
  );
}

/**
 * The node's egress addresses, one line per family it provides. No flag:
 * the client has no GeoIP lookup for display.
 */
export function egressLines(t: TFunction, n: NodeEntry, line: (body: ReactNode, fam: string) => ReactNode): ReactNode[] | null {
  const e = n.egress;
  if (e == null) return null;
  const fam = (f: EgressIP | null | undefined, k: string) => f == null ? null : line(
    <>
      {!f.ok ? <span className="iface-bad">{t('iface.unavailable')}</span> : f.ip ? <span>{String(f.ip)}</span> : <span>—</span>}
      {n.egress_probed && f.ok && <span className="iface-tag faint">{t('nodes.egressProbed')}</span>}
    </>,
    k,
  );
  return [fam(e.ipv4, 'ipv4'), fam(e.ipv6, 'ipv6')].filter(Boolean);
}
