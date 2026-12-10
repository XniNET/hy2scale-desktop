import { useTranslation } from 'react-i18next';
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
