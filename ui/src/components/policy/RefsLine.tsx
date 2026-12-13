import { useTranslation } from 'react-i18next';
import { HoverTip, IconLink } from '@hy2scale/ui';
import type { SetRef } from '@/api/policy';

const refText = (r: SetRef, t: (k: string) => string, sep: string) =>
  r.name ? `${t(`policy.refKind.${r.kind}`)}${sep}${r.name}` : t(`policy.refKind.${r.kind}`);

/** Who uses a set: "Used by: Direct entry, Policy set Work …". */
export function RefsLine({ refs }: { refs: SetRef[] }) {
  const { t } = useTranslation();
  return (
    <div className="pset-refs" data-testid="set-refs">
      <span className="muted">{t('policy.usedBy')}</span>
      {refs.map((r) => (
        <span key={`${r.kind}:${r.id}`} className="pset-ref">{refText(r, t, ' · ')}</span>
      ))}
    </div>
  );
}

/**
 * The refs in a list entry: the first ones, then "+n" whose hover lists
 * them all.
 */
export function RefsCell({ refs, shown = 2 }: { refs: SetRef[] | undefined; shown?: number }) {
  const { t } = useTranslation();
  if (!refs?.length) return <span className="muted">—</span>;
  const head = refs.slice(0, shown).map((r) => refText(r, t, ' ')).join(', ');
  const more = refs.length - shown;
  return (
    <span className="pset-refcell muted">
      <span className="pset-refcell-text">{head}</span>
      {more > 0 && (
        <HoverTip label={<span className="pset-refcell-all">{refs.map((r) => <span key={`${r.kind}:${r.id}`}>{refText(r, t, ' ')}</span>)}</span>}>
          <span className="pset-refcell-more" tabIndex={0} data-testid="set-refs-more">+{more}</span>
        </HoverTip>
      )}
    </span>
  );
}

/** A narrow list entry's refs (the console directory): a link mark and a count, all on hover. */
export function RefsBadge({ refs }: { refs: SetRef[] }) {
  const { t } = useTranslation();
  if (!refs.length) return null;
  return (
    <HoverTip label={<span className="pset-refcell-all"><b>{t('policy.usedBy')}</b>{refs.map((r) => <span key={`${r.kind}:${r.id}`}>{refText(r, t, ' ')}</span>)}</span>}>
      <span className="pset-refbadge" tabIndex={0} data-testid="set-refs-badge"><IconLink size={11} />{refs.length}</span>
    </HoverTip>
  );
}

/** Short text of the refs for a table cell. */
export function refsText(refs: SetRef[] | undefined, t: (k: string) => string): string {
  if (!refs?.length) return '—';
  const shown = refs.slice(0, 3).map((r) => refText(r, t, ' '));
  return refs.length > 3 ? `${shown.join(', ')} +${refs.length - 3}` : shown.join(', ');
}

/** The refs as one list ("Direct entry, Policy set Work"). */
export function refsList(refs: SetRef[], t: (k: string) => string): string {
  return refs.map((r) => refText(r, t, ' ')).join(', ');
}
