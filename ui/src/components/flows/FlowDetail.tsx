import { useTranslation } from 'react-i18next';
import { Badge, Button, DetailGrid, Modal, toast, type DetailItem } from '@hy2scale/ui';
import { closeFlow, type FlowInfo } from '@/api';
import { fmtBytes } from '@/hooks/useFormat';
import { fmtClock, fmtDur } from '@/utils/time';
import { durSec, endMs, rulePos } from './flowUtils';
import { PathHops, ProtoBadge } from './FlowCells';

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  flow?: FlowInfo;
  now: number;
}

/** Every field of a flow, and a way to close it while it is live. */
export default function FlowDetail({ open, onClose, animateFrom, flow: f, now }: Props) {
  const { t } = useTranslation();
  if (!f) return null;
  const live = !endMs(f);
  const dash = <span className="text-muted">—</span>;
  const mono = (v?: string) => (v ? <span className="flow-mono">{v}</span> : dash);
  const viaExit = !!f.paths?.length;
  const items: DetailItem[] = [
    [t('flows.f.state'), live ? <Badge variant="green">{t('flows.live')}</Badge> : <Badge variant="muted">{t('flows.ended')}</Badge>],
    [t('flows.f.protocol'), <ProtoBadge net={f.net} />],
    [t('flows.f.action'), t(`flows.act.${f.action}`)],
    [t('flows.f.host'), f.host || dash],
    ...(f.process ? [[t('flows.f.process'), <span title={f.process_path || undefined}>{f.process}{f.pid ? <span className="text-muted"> · {f.pid}</span> : null}</span>]] as DetailItem[] : []),
    [t('flows.f.destination'), mono(f.dst)],
    [t('flows.f.source'), mono(f.src)],
    // exit path and mode only mean something for a flow through a gateway
    ...(viaExit ? [
      [t('flows.f.path'), <span className="detail-lines">{f.paths!.map((p) => <PathHops key={p} path={p} />)}</span>],
      [t('flows.f.mode'), f.mode === 'quality' ? t('exit.modeStability') : f.mode === 'aggregate' ? t('exit.modeSpeed') : t('exit.modeNone')],
      ...(f.via?.length && f.mode ? [[t('flows.f.via'), <span className="detail-lines">{f.via.map((p) => <PathHops key={p} path={p} />)}</span>]] : []),
    ] as DetailItem[] : []),
    [t('flows.f.policy'), f.policy_name || f.policy || dash],
    [t('flows.f.rule'), f.rule_name || f.rule || dash],
    [t('flows.f.position'), rulePos(f) ? <span className="flow-mono">{rulePos(f)}</span> : dash],
    [t('flows.f.reason'), f.reason ? t(`flows.reason.${f.reason}`, { defaultValue: f.reason }) : dash],
    [t('flows.f.start'), <span className="flow-mono">{fmtClock(f.start, true)}</span>],
    [t('flows.f.end'), live ? dash : <span className="flow-mono">{fmtClock(f.end as string, true)}</span>],
    [t('flows.f.duration'), fmtDur(durSec(f, now))],
    [t('flows.f.id'), <span className="flow-mono">{f.id}</span>],
    [t('flows.f.up'), <span className="stat-up">{fmtBytes(f.up || 0)}</span>],
    [t('flows.f.down'), <span className="stat-down">{fmtBytes(f.down || 0)}</span>],
  ];
  if (f.error) items.push({ key: 'error', label: t('flows.f.error'), value: <span className="text-bad">{f.error}</span> });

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
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide title={<span className="flow-mono">{f.host || f.dst}</span>}
      footer={<>
        {live && <Button variant="danger" onClick={closeIt}>{t('flows.closeConnection')}</Button>}
        <span className="spacer" />
        <Button onClick={onClose}>{t('app.close')}</Button>
      </>}>
      <DetailGrid items={items} variant="plain" columns={3} />
    </Modal>
  );
}
