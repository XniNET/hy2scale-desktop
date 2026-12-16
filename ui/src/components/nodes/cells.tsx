import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import type { EgressIP } from '@/api';
import { latencyClass } from '@/utils/latency';
import { PublicIP } from '@/components/geo/CountryFlag';
import type { NodeEntry } from './model';

/** A node's public addresses per family (TreePeer / GatewayStatus egress). */
export type Egress = { ipv4?: EgressIP | null; ipv6?: EgressIP | null } | null | undefined;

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
  if (n.unsupported && n.latency_ms > 0) return <span className="latency latency-unsupported">{n.latency_ms}ms</span>;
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
 * The egress addresses, one line per family provided: flag (with the geo
 * card on hover) and address, "Unavailable" when the family is down.
 * null when the egress is unknown.
 */
export function egressLines(t: TFunction, e: Egress, probed: boolean | undefined, line: (body: ReactNode, fam: string) => ReactNode): ReactNode[] | null {
  if (e == null) return null;
  const fam = (f: EgressIP | null | undefined, k: string) => f == null ? null : line(
    <>
      {!f.ok ? <span className="iface-bad">{t('iface.unavailable')}</span> : f.ip ? <PublicIP ip={String(f.ip)} /> : <span>—</span>}
      {probed && f.ok && <span className="iface-tag faint">{t('nodes.egressProbed')}</span>}
    </>,
    k,
  );
  return [fam(e.ipv4, 'ipv4'), fam(e.ipv6, 'ipv6')].filter(Boolean);
}

/** The egress column of a list (hy2scale's Nodes egress column). */
export function EgressCell({ t, egress, probed }: { t: TFunction; egress: Egress; probed?: boolean }) {
  const lines = egressLines(t, egress, probed, (body, fam) => <div className="iface-line" data-fam={fam} key={fam}>{body}</div>);
  if (lines == null) return <span className="iface-muted" data-testid="egress-unknown">{t('nodes.egressUnknown')}</span>;
  return (
    <div className="iface-lines" data-testid="egress-ip">
      {lines.length ? lines : <div className="iface-line"><span className="iface-muted">—</span></div>}
    </div>
  );
}
