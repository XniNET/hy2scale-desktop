import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Badge, Button, IconChevronRight, Modal, toast } from '@hy2scale/ui';
import { closeFlow, type FlowInfo } from '@/api';
import { fmtBytes } from '@/hooks/useFormat';
import { fmtClock, fmtDur } from '@/utils/time';
import { copyToClipboard } from '@/utils/clipboard';
import { IPFlag } from '@/components/geo/CountryFlag';
import { UNUSABLE_SET, durSec, endMs, rulePos } from './flowUtils';
import { ProtoBadge } from './FlowCells';
import AppIcon from './AppIcon';
import { appName, appPathOf, partName } from './apps';
import { useEgressOf } from './egress';

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  flow?: FlowInfo;
  now: number;
}

/**
 * A connection told as a route: who opened it, the way it went (each hop,
 * the exit's address and flag, the destination) and the rule that chose
 * that way; then its traffic and times. The values copy themselves on a
 * click; closing a live connection is in the footer.
 */
export default function FlowDetail({ open, onClose, animateFrom, flow: f, now }: Props) {
  const { t } = useTranslation();
  const egressOf = useEgressOf();
  if (!f) return null;
  const live = !endMs(f);
  const copy = async (v?: string) => { if (v && await copyToClipboard(v)) toast.success(t('app.copied')); };
  const { path, ip } = egressOf(f);
  const denied = f.action === 'deny' || f.action === 'reject';
  const arrow = <IconChevronRight size={14} className="fd-arrow" />;
  const hop = (label: React.ReactNode, cls?: string, key?: string) => <span key={key} className={clsx('fd-hop', cls)}>{label}</span>;

  // the way: app → hops → exit address → destination
  const route: React.ReactNode[] = [
    hop(<><AppIcon name={appName(f)} path={appPathOf(f)} size={16} />{appName(f) || t('net.thisDevice')}</>, 'app', 'app'),
  ];
  if (f.action === 'exit' && path) {
    path.split('/').forEach((h, i) => route.push(arrow, hop(h, 'node', `h${i}`)));
    if (ip) route.push(arrow, hop(<><IPFlag addr={ip} /><span className="mono">{ip}</span></>, 'exit', 'ip'));
  } else if (denied || f.action === 'failed') {
    route.push(arrow, hop(t(`flows.act.${f.action}`), f.action === 'failed' ? 'warn' : 'bad', 'act'));
  } else {
    route.push(arrow, hop(t('flows.act.default'), 'via-direct', 'direct'));
    if (ip) route.push(arrow, hop(<><IPFlag addr={ip} /><span className="mono">{ip}</span></>, 'exit', 'ip'));
  }
  if (!denied) route.push(arrow, hop(<span className="mono">{f.host || f.dst}</span>, 'dest', 'dest'));
  const others = (f.paths || []).filter((p) => p !== path);
  const mode = f.mode === 'quality' ? t('exit.modeStability') : f.mode === 'aggregate' ? t('exit.modeSpeed') : '';

  // the rule: set › rule, with its place and why
  // (rejected because the rule group in use cannot take traffic: said so)
  const unusable = f.policy === UNUSABLE_SET;
  const set = unusable ? t('flows.reason.unusable') : f.policy_name || f.policy;
  // a rule without a name is shown by its position (#n below), not its id
  const rule = unusable ? '' : f.rule_name || (rulePos(f) ? '' : f.rule);
  const reason = unusable ? '' : f.reason ? t(`flows.reason.${f.reason}`, { defaultValue: f.reason }) : '';

  const stat = (label: string, value: React.ReactNode, cls?: string) => (
    <div className="fd-stat"><span>{label}</span><b className={cls}>{value}</b></div>
  );
  const meta = (label: string, value?: string | number) => value === undefined || value === '' ? null : (
    <button type="button" className="fd-meta-row" onClick={() => copy(String(value))}><span>{label}</span><code>{value}</code></button>
  );

  const closeIt = async () => {
    try {
      await closeFlow(f.id);
      toast.success(t('flows.closed', { count: 1 }));
      onClose();
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };

  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide title={t('flows.detail')}
      footer={<>
        {live && <Button variant="danger" onClick={closeIt}>{t('flows.closeConnection')}</Button>}
        <span className="spacer" />
        <Button onClick={onClose}>{t('app.close')}</Button>
      </>}>
      <div className="fd" data-testid="flow-detail">
        <div className="fd-head">
          <AppIcon name={appName(f)} path={appPathOf(f)} size={40} />
          <div className="fd-title">
            <button type="button" className="fd-host" onClick={() => copy(f.host || f.dst)}>{f.host || f.dst}</button>
            <span className="fd-sub"><button type="button" className="mono" onClick={() => copy(f.dst)}>{f.dst}</button><ProtoBadge net={f.net} /></span>
          </div>
          <Badge variant={live ? 'green' : 'muted'}>{t(live ? 'flows.live' : 'flows.ended')}</Badge>
        </div>
        {f.error && <div className="fd-error">{f.error}</div>}

        <section className="fd-sec">
          <div className="fd-label">{t('flows.col.route')}{mode && <Badge variant="blue">{mode}</Badge>}</div>
          <div className="fd-route">{route}</div>
          {others.length > 0 && (
            <div className="fd-alt">{others.map((p, i) => (
              <span key={p}>{t('exit.fallback', { n: i + 1 })}<span className="mono">{p.split('/').join(' / ')}</span></span>
            ))}</div>
          )}
        </section>

        <section className="fd-sec">
          <div className="fd-label">{t('flows.col.rule')}</div>
          <div className="fd-rule">
            {set ? <span className="fd-chip">{set}</span> : null}
            {set && rule ? arrow : null}
            {rule ? <span className="fd-chip strong">{rule}</span> : null}
            {!set && !rule && <span className="fd-chip">{reason || '—'}</span>}
            {rulePos(f) && <span className="fd-pos">#{rulePos(f)}</span>}
            {(set || rule) && reason && <span className="fd-why">{reason}</span>}
          </div>
        </section>

        <div className="fd-stats">
          {stat(t('flows.f.up'), fmtBytes(f.up || 0), 'stat-up')}
          {stat(t('flows.f.down'), fmtBytes(f.down || 0), 'stat-down')}
          {stat(t('flows.f.duration'), fmtDur(durSec(f, now)))}
          {stat(t(live ? 'flows.f.start' : 'flows.f.end'), fmtClock(live ? f.start : f.end as string, true))}
        </div>

        <div className="fd-meta">
          {meta(t('flows.f.source'), f.src)}
          {meta(t('flows.f.process'), partName(f))}
          {meta(t('flows.f.processPath'), f.process_path)}
          {meta('PID', f.pid || undefined)}
          {meta(t('flows.f.id'), f.id)}
        </div>
      </div>
    </Modal>
  );
}
