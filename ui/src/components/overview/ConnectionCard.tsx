import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Badge, Card, IconCircleAlert, KeyValue, Tooltip } from '@hy2scale/ui';
import { getSystem } from '@/api';
import type { NavSelect } from '@/hooks/useNavSelect';
import { useLive } from '@/store/live';
import { fmtSince } from '@/utils/time';
import { linkProps } from './shared';

const REPAIR_WINDOW = 10 * 60 * 1000;

interface Issue {
  level: 'red' | 'orange';
  label: string;
  count?: number;
  to: string;
  state?: NavSelect;
  tip?: string;
}

/** Big state, capture mode, system facts and what needs attention. */
export default function ConnectionCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const st = useLive((s) => s.status);
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem, refetchInterval: 10000 });

  const state = st?.state.state ?? 'off';
  const cls = state === 'connecting' ? 'busy' : state;
  const sub = state === 'on' ? `${t('conn.since')} ${fmtSince(st?.state.since)}`
    : state === 'error' ? (st?.state.error || '') : state === 'off' ? t('conn.offSub') : '';
  const on = state === 'on';

  const issues: Issue[] = [];
  if (st) {
    if (st.state.error) issues.push({ level: 'red', label: t('overview.issue.connect'), to: '/logs', tip: st.state.error });
    const off = st.gateways.filter((g) => !g.connected);
    if (off.length) issues.push({ level: 'red', label: t('overview.issue.gateways'), count: off.length, to: '/gateways', state: { select: off.map((g) => g.name) } });
    if (st.capture.mode === 'full' && st.capture.full_by?.length) {
      issues.push({ level: 'orange', label: t('overview.issue.fullCapture'), count: st.capture.full_by.length, to: '/rules' });
    }
    const rep = st.reconcile;
    const repaired = rep.last_repair ? Date.parse(rep.last_repair) : 0;
    if (rep.repairs > 0 && repaired > 0 && Date.now() - repaired < REPAIR_WINDOW) {
      issues.push({ level: 'orange', label: t('overview.issue.repaired'), count: rep.repairs, to: '/logs', tip: rep.last_report });
    }
    if (rep.last_error) issues.push({ level: 'red', label: t('overview.issue.reconcile'), to: '/logs', tip: rep.last_error });
  }

  return (
    <Card className="ov-span-5" title={t('overview.connection')}>
      <div className="ov-conn-head">
        <span className={clsx('ov-conn-dot', cls)} />
        <div className="ov-conn-text">
          <span className={clsx('ov-conn-state', cls)}>{t(`conn.state.${state}`)}</span>
          {sub && <span className="ov-conn-sub">{sub}</span>}
        </div>
        <span className="ov-health">
          {!st ? null : issues.length === 0
            ? <Badge variant="green">{t('overview.healthy')}</Badge>
            : <Badge variant={issues.some((i) => i.level === 'red') ? 'red' : 'orange'}>{t('overview.attention')} · {issues.length}</Badge>}
        </span>
      </div>
      {on && st && (
        <div className="ov-conn-mode">
          <Badge variant={st.capture.mode === 'full' ? 'orange' : 'blue'}>{t(`conn.mode.${st.capture.mode}`)}</Badge>
        </div>
      )}
      <div className="hy-kv">
        <KeyValue label={t('overview.uplink')}>{sys?.uplink || '—'}</KeyValue>
        <KeyValue label={t('overview.tun')}>{sys?.tun || '—'}</KeyValue>
        <KeyValue label={t('overview.prefixes')}>{on && st ? st.capture.prefixes : '—'}</KeyValue>
        <KeyValue label={t('overview.hostRoutes')}>{on && st ? st.capture.host_routes : '—'}</KeyValue>
      </div>
      {issues.length > 0 && (
        <div className="ov-issues">
          {issues.map((it, i) => {
            const row = (
              <div className={clsx('ov-issue', it.level)} {...linkProps(() => navigate(it.to, { state: it.state }))}>
                <IconCircleAlert className="ov-issue-mark" size={16} />
                <span className="ov-issue-label">{it.label}</span>
                {it.count != null && <span className="ov-issue-count">{it.count}</span>}
              </div>
            );
            return it.tip ? <Tooltip key={i} content={<div className="flow-tip">{it.tip}</div>}>{row}</Tooltip> : <div key={i}>{row}</div>;
          })}
        </div>
      )}
    </Card>
  );
}
