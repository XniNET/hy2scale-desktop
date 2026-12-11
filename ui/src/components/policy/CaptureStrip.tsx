import { Fragment, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@hy2scale/ui';
import type { Cause } from '@/api';
import type { PolicyConfig, PolicySet } from '@/api/policy';
import { useLive } from '@/store/live';
import { ruleAt, ruleById, ruleLabel } from './shared';

/** A cause as text ("Work › Rule 2.1"). */
export function causeText(c: Cause, policy: PolicyConfig | null | undefined, t: (k: string, o?: Record<string, unknown>) => string): string {
  return resolveCause(c, policy, t as ReturnType<typeof useTranslation>['t']).text;
}

/** A cause's set and rule as names ("Work › Rule 2.1"); the set when known. */
function resolveCause(c: Cause, policy: PolicyConfig | null | undefined, t: ReturnType<typeof useTranslation>['t']): { set?: PolicySet; text: string } {
  if (!c.policy) return { text: t(`policy.cap.reason.${c.reason}`, { defaultValue: c.reason }) };
  const set = policy?.policies?.find((p) => p.id === c.policy);
  const parts = (c.path || '').split('.').filter(Boolean);
  const otherwise = parts[parts.length - 1] === 'default';
  const pos = parts.filter((p) => /^\d+$/.test(p)).map(Number);
  const rule = set && !otherwise ? (c.rule ? ruleById(set.rules, c.rule) : undefined) ?? ruleAt(set.rules, pos) : undefined;
  return { set, text: `${set?.name ?? c.policy} › ${ruleLabel(t, pos, otherwise, rule?.name)}` };
}

/**
 * What the system sends this device: rule-based (the destinations the
 * rules may route elsewhere) or everything, and when everything, which
 * rules cause it. One line above the rule list.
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

  return (
    <div className="pcap" data-testid="capture-strip">
      <span className="pcap-k">{t('policy.cap.title')}</span>
      <Badge variant={full ? 'orange' : 'blue'}>{t(full ? 'conn.mode.full' : 'conn.mode.selective')}</Badge>
      {fam && <span className="pcap-fam mono">{fam}</span>}
      <span className="pcap-sep">·</span>
      <span>{t('policy.cap.prefixes')} <b className="mono">{cap.prefixes}</b></span>
      <span className="pcap-sep">·</span>
      <span>{t('policy.cap.hostRoutes')} <b className="mono">{cap.host_routes}</b></span>
      {cap.on_loss && (
        <>
          <span className="pcap-sep">·</span>
          <span title={t('settings.onLossHint')}>{t('policy.cap.guard')}{' '}
            {cap.on_loss === 'open'
              ? <Badge variant="muted">{t('settings.onLossOpen')}</Badge>
              : <Badge variant={cap.guard_installed ? 'green' : 'muted'}>{t('settings.onLossBlock')}</Badge>}
          </span>
        </>
      )}
      {full && causes.length > 0 && (
        <span className="pcap-causes">
          <span className="pcap-sep">·</span>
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
    </div>
  );
}
