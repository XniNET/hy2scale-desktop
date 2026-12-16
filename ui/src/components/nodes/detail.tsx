import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import { IconChevronRight, toast } from '@hy2scale/ui';
import { copyToClipboard } from '@/utils/clipboard';
import { IPFlag } from '@/components/geo/CountryFlag';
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

/** Between two hops. */
export const Arrow = () => <IconChevronRight size={14} className="fd-arrow" />;

/**
 * A hop of the way, as text: a node's name (with its own latency, if
 * known, on the name's baseline), a link to its panel when it has one
 * (onOpen), red when it cannot be reached.
 */
export function Hop({ name, ms, bad, onOpen, title, testId, kind = 'node' }: {
  name: ReactNode; ms?: number; bad?: boolean; onOpen?: () => void; title?: string; testId?: string; kind?: 'node' | 'app';
}) {
  // the name and its latency as one group in the box, on one baseline
  const body = <span className="nd-hop-in"><span className="nd-name">{name}</span>{ms !== undefined && ms > 0 && <small className={clsx('nd-ms', latencyClass(ms))}>{Math.round(ms)}ms</small>}</span>;
  const cls = clsx('fd-hop', kind, bad && 'bad', onOpen && 'link');
  return onOpen
    ? <button type="button" className={cls} title={title} onClick={onOpen} data-testid={testId}>{body}</button>
    : <span className={cls} data-testid={testId}>{body}</span>;
}

/** Where the node's traffic leaves: its flag and address per family, as text. */
export function EgressChips({ t, egress, probed }: { t: TFunction; egress?: Egress; probed?: boolean }) {
  if (egress == null) return <div className="nd-list"><span className="nd-val muted">{t('nodes.egressUnknown')}</span></div>;
  const fam = (f: EgressIP | null | undefined, k: string) => {
    if (f == null) return null;
    if (!f.ok) return <span key={k} className="nd-val bad">{k === 'ipv4' ? 'IPv4' : 'IPv6'} · {t('iface.unavailable')}</span>;
    if (!f.ip) return null;
    return (
      <button key={k} type="button" className="nd-val" onClick={() => copyValue(t, String(f.ip))}>
        <span className="nd-fam">{k === 'ipv4' ? 'IPv4' : 'IPv6'}</span>
        <span className="nd-flag"><IPFlag addr={String(f.ip)} /></span>
        <span className="mono">{String(f.ip)}</span>
        {probed && <small className="nd-note">{t('nodes.egressProbed')}</small>}
      </button>
    );
  };
  const vals = [fam(egress.ipv4, 'ipv4'), fam(egress.ipv6, 'ipv6')].filter(Boolean);
  // one family a line
  return <div className="nd-list">{vals.length ? vals : <span className="nd-val muted">—</span>}</div>;
}

/** How this device reaches it: words after the way's label, a dot between. */
export function AccessBadges({ t, restricted, native, unsupported, punched, nodeOnly }: {
  t: TFunction; restricted?: boolean; native?: boolean; unsupported?: boolean; punched?: boolean; nodeOnly?: boolean;
}) {
  const marks: { text: string; title?: string; cls?: string }[] = [];
  if (restricted !== undefined) marks.push({ text: t(restricted ? 'nodes.restricted' : 'nodes.full'), title: t(restricted ? 'nodes.restrictedTitle' : 'nodes.invisibleTitle'), cls: restricted ? 'warn' : undefined });
  if (unsupported) marks.push({ text: t('nodes.unsupported'), title: t('nodes.unsupportedTitle'), cls: 'warn' });
  else if (native) marks.push({ text: t('nodes.native') });
  if (punched) marks.push({ text: t('punch.state.connected'), cls: 'good' });
  if (nodeOnly) marks.push({ text: t('nodes.nodeOnly'), title: t('nodes.nodeOnlyTitle') });
  if (!marks.length) return null;
  return (
    <span className="nd-marks">
      {marks.map((m) => <span key={m.text} className={m.cls} title={m.title}>{m.text}</span>)}
    </span>
  );
}
