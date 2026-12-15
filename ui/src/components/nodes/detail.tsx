import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import { Badge, IconChevronRight, toast } from '@hy2scale/ui';
import { copyToClipboard } from '@/utils/clipboard';
import { PublicIP } from '@/components/geo/CountryFlag';
import { fmtRate } from '@/hooks/useFormat';
import { latencyClass } from '@/utils/latency';
import type { EgressIP } from '@/api';
import type { Egress } from './cells';

// The parts a node's and a gateway's details share, laid out as a
// connection's (FlowDetail's .fd): figures first, then the way to the node,
// where its traffic leaves, and rows that copy themselves on a click.

export const copyValue = async (t: TFunction, v?: string) => {
  if (v && await copyToClipboard(v)) toast.success(t('app.copied'));
};

/** One of the figures across the top. */
export function Stat({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return <div className="fd-stat"><span>{label}</span><b className={className}>{children}</b></div>;
}

/** A latency figure: ms in its tier's colour, else a word (offline, —). */
export function latencyFigure(t: TFunction, ms: number | undefined, offline: boolean): ReactNode {
  if (offline || ms === -1) return <span className="text-muted">{t('nodes.offline')}</span>;
  if (!ms) return '—';
  return <span className={latencyClass(ms)}>{Math.round(ms)} ms</span>;
}

export const rate = (bps: number | undefined) => fmtRate(bps || 0);

/** A row at the bottom: its value copies itself on a click (nothing when empty). */
export function MetaRow({ t, label, value, shown }: { t: TFunction; label: string; value?: string | number | null; shown?: ReactNode }) {
  if (value === undefined || value === null || value === '') return null;
  return (
    <button type="button" className="fd-meta-row" onClick={() => copyValue(t, String(value))}>
      <span>{label}</span><code>{shown ?? value}</code>
    </button>
  );
}

export const Arrow = () => <IconChevronRight size={14} className="fd-arrow" />;

/**
 * A hop of the way: a node's name (with its own latency, if known), a link
 * to its panel when it has one (onOpen), marked when it cannot be reached.
 */
export function Hop({ name, ms, bad, onOpen, title, testId, kind = 'node' }: {
  name: ReactNode; ms?: number; bad?: boolean; onOpen?: () => void; title?: string; testId?: string; kind?: 'node' | 'app';
}) {
  const body = <>{name}{ms !== undefined && ms > 0 && <small className={clsx('fd-hop-ms', latencyClass(ms))}>{Math.round(ms)}ms</small>}</>;
  const cls = clsx('fd-hop', kind, bad && 'bad', onOpen && 'link');
  return onOpen
    ? <button type="button" className={cls} title={title} onClick={onOpen} data-testid={testId}>{body}</button>
    : <span className={cls} data-testid={testId}>{body}</span>;
}

/** Where the node's traffic leaves: one chip per family, its flag and address. */
export function EgressChips({ t, egress, probed }: { t: TFunction; egress?: Egress; probed?: boolean }) {
  if (egress == null) return <span className="fd-hop muted">{t('nodes.egressUnknown')}</span>;
  const fam = (f: EgressIP | null | undefined, k: string) => {
    if (f == null) return null;
    if (!f.ok) return <span key={k} className="fd-hop bad">{k === 'ipv4' ? 'IPv4' : 'IPv6'} · {t('iface.unavailable')}</span>;
    if (!f.ip) return null;
    return (
      <button key={k} type="button" className="fd-hop exit" onClick={() => copyValue(t, String(f.ip))}>
        <PublicIP ip={String(f.ip)} className="mono" />
        {probed && <small className="fd-hop-note">{t('nodes.egressProbed')}</small>}
      </button>
    );
  };
  const chips = [fam(egress.ipv4, 'ipv4'), fam(egress.ipv6, 'ipv6')].filter(Boolean);
  return <div className="fd-route">{chips.length ? chips : <span className="fd-hop muted">—</span>}</div>;
}

/** How this device reaches it, as badges beside the way's label. */
export function AccessBadges({ t, restricted, native, punched, nodeOnly }: {
  t: TFunction; restricted?: boolean; native?: boolean; punched?: boolean; nodeOnly?: boolean;
}) {
  return (
    <>
      {restricted !== undefined && (
        <span title={t(restricted ? 'nodes.restrictedTitle' : 'nodes.invisibleTitle')}>
          <Badge variant="muted" className={restricted ? 'badge-restricted' : undefined}>{t(restricted ? 'nodes.restricted' : 'nodes.full')}</Badge>
        </span>
      )}
      {native && <Badge variant="muted">{t('nodes.native')}</Badge>}
      {punched && <Badge variant="green">{t('punch.state.connected')}</Badge>}
      {nodeOnly && <span title={t('nodes.nodeOnlyTitle')}><Badge variant="muted">{t('nodes.nodeOnly')}</Badge></span>}
    </>
  );
}
