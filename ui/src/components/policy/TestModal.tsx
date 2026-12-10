import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge, Button, FormGrid, FormGroup, Input, Modal, SegmentedControl } from '@hy2scale/ui';
import { explain, type Decision } from '@/api';
import type { PolicyConfig } from '@/api/policy';
import { ExitViaCell } from '@/components/exit';
import { ruleLabel } from './shared';

type Net = 'tcp' | 'udp' | 'icmp';
type Hop = NonNullable<Decision['chain']>[number];

const ACTION_BADGE: Record<Decision['action'], 'blue' | 'green' | 'red' | 'orange'> = {
  exit: 'blue', default: 'green', deny: 'red', reject: 'red',
};

/** Dry run: which rules a connection would pass through, and where it ends. */
export default function TestModal({ open, onClose, animateFrom, policy }: {
  open: boolean; onClose: () => void; animateFrom?: { x: number; y: number }; policy?: PolicyConfig | null;
}) {
  const { t } = useTranslation();
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [net, setNet] = useState<Net>('tcp');
  const [res, setRes] = useState<Decision | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const run = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setErr('');
    try {
      setRes(await explain({ host: host.trim(), port: net === 'icmp' ? 0 : Number(port) || 0, net }));
    } catch (ex: unknown) {
      setRes(null);
      setErr(String((ex as Error)?.message || ex));
    } finally {
      setBusy(false);
    }
  };

  const policyNames = new Map((policy?.policies || []).map((p) => [p.id, p.name]));
  const hopLabel = (h: Hop) => ruleLabel(t, h.path || [], !!h.otherwise, h.rule_name);
  const reason = res?.reason === 'depth' || res?.reason === 'missing' ? t(`policy.reason.${res.reason}`) : '';

  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide title={t('policy.test')}
      footer={<><span className="spacer" /><Button onClick={onClose}>{t('app.close')}</Button></>}>
      <form className="ptest" onSubmit={run} data-testid="test-modal">
        <FormGrid>
          <FormGroup label={t('policy.testDest')}>
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder="example.com / 192.0.2.1" className="mono" data-testid="test-host" />
          </FormGroup>
          <FormGroup label={t('policy.field.dst_port')}>
            <div className="ptest-port">
              <Input type="number" min={0} max={65535} value={net === 'icmp' ? '' : port} disabled={net === 'icmp'} onChange={(e) => setPort(e.target.value)} />
              <SegmentedControl<Net> items={[{ key: 'tcp', label: 'TCP' }, { key: 'udp', label: 'UDP' }, { key: 'icmp', label: 'ICMP' }]} value={net} onChange={setNet} />
            </div>
          </FormGroup>
        </FormGrid>
        <Button type="submit" variant="primary" className="align-start" loading={busy} disabled={!host.trim()} data-testid="test-run">{t('policy.testRun')}</Button>
        {err && <div className="pset-error">{err}</div>}
        {res && (
          <div className="ptest-result" data-testid="test-result">
            <div className="ptest-decision" data-testid="test-terminal">
              <Badge variant={ACTION_BADGE[res.action] ?? 'muted'}>{t(`policy.action.${res.action}`)}</Badge>
              {res.action === 'exit' && <ExitViaCell paths={res.paths} mode={res.mode} />}
              {reason && <span className="muted">({reason})</span>}
            </div>
            <div className="ptest-chain">
              {!res.chain?.length && <span className="muted">{t('policy.testNoPolicy')}</span>}
              {(res.chain || []).map((h, i) => (
                <div key={i} className="ptest-hop">
                  <span className="ptest-depth">{h.depth}</span>
                  <b>{h.policy_name || policyNames.get(h.policy) || h.policy}</b>
                  <span className="muted">› {hopLabel(h)}</span>
                  {h.rule_name && !h.otherwise && h.path?.length > 0 && <span className="mono muted">#{h.path.join('.')}</span>}
                </div>
              ))}
            </div>
            <div className={res.captured ? 'ptest-capture' : 'ptest-capture off'} data-testid="test-captured">
              {t(res.captured ? 'policy.testCaptured' : 'policy.testNotCaptured')}
            </div>
            {res.error && <div className="pset-error">{t('policy.testResolveFailed', { msg: res.error })}</div>}
            {res.fields && Object.keys(res.fields).length > 0 && (
              <div className="ptest-fields muted">
                {Object.entries(res.fields).map(([k, v]) => <span key={k}>{t(`policy.field.${k}`, { defaultValue: k })}: <span className="mono">{v}</span></span>)}
              </div>
            )}
          </div>
        )}
      </form>
    </Modal>
  );
}
