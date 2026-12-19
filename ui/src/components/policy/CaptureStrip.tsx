import { Fragment, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import TopBanner from '@/components/TopBanner';
import type { Cause } from '@/api';
import type { PolicyConfig, PolicySet } from '@/api/policy';
import { useLive } from '@/store/live';
import { ruleAt, ruleById, ruleLabel } from './shared';
import { UNUSABLE_SET } from '@/components/flows/flowUtils';

/** A cause as text ("Work › Rule 2.1"). */
export function causeText(c: Cause, policy: PolicyConfig | null | undefined, t: (k: string, o?: Record<string, unknown>) => string): string {
  return resolveCause(c, policy, t as ReturnType<typeof useTranslation>['t']).text;
}

/** A cause's set and rule as names ("Work › Rule 2.1"); the set when known. */
function resolveCause(c: Cause, policy: PolicyConfig | null | undefined, t: ReturnType<typeof useTranslation>['t']): { set?: PolicySet; text: string } {
  // a rule on the app: which app it is is known only per connection
  if (!c.policy && c.reason === 'unmodeled' && c.path === 'field app') return { text: t('policy.cap.reason.app') };
  if (!c.policy) return { text: t(`policy.cap.reason.${c.reason}`, { defaultValue: c.reason }) };
  // the rule group in use cannot take traffic: everything is taken to be rejected
  if (c.policy === UNUSABLE_SET) return { text: t('flows.reason.unusable') };
  const set = policy?.policies?.find((p) => p.id === c.policy);
  const parts = (c.path || '').split('.').filter(Boolean);
  const otherwise = parts[parts.length - 1] === 'default';
  const pos = parts.filter((p) => /^\d+$/.test(p)).map(Number);
  const rule = set && !otherwise ? (c.rule ? ruleById(set.rules, c.rule) : undefined) ?? ruleAt(set.rules, pos) : undefined;
  return { set, text: `${set?.name ?? c.policy} › ${ruleLabel(t, pos, otherwise, rule?.name)}` };
}

/**
 * A notice above the rule list, only while rules make the capture take
 * everything: which rules cause it, each opening its set.
 */
export function CaptureStrip({ policy, onOpen }: { policy: PolicyConfig | null | undefined; onOpen: (set: PolicySet, e: MouseEvent) => void }) {
  const { t } = useTranslation();
  const cap = useLive((s) => s.status?.capture);
  if (!cap) return null;
  const full = cap.mode === 'full';
  const fam = full && cap.full4 !== cap.full6 ? (cap.full4 ? 'IPv4' : 'IPv6') : '';
  const seen = new Set<string>();
  const causes = (cap.full_by || []).filter((c) => {
    const k = `${c.policy}|${c.path}|${c.reason}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  // shown only when rules make the capture take everything: which ones
  if (!full || causes.length === 0) return null;
  return (
    <TopBanner tone="warn" testId="capture-strip">
      <b className="pcap-title">{t('conn.mode.full')}</b>
      {fam && <span className="pcap-fam mono">{fam}</span>}
      {(
        <span className="pcap-causes">
          <span className="pcap-k">{t('policy.cap.fullBy')}</span>
          {causes.map((c, i) => {
            const r = resolveCause(c, policy, t);
            const set = r.set;
            return (
              <Fragment key={i}>
                {i > 0 && <span className="pcap-sep">,</span>}
                {set
                  ? <button type="button" className="pcap-cause" onClick={(e) => onOpen(set, e)} data-testid="capture-cause">{r.text}</button>
                  : <span className="pcap-cause-text">{r.text}</span>}
              </Fragment>
            );
          })}
        </span>
      )}
    </TopBanner>
  );
}
