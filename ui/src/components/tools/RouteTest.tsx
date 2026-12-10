import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { Badge, Button, Card, Input, SegmentedControl } from '@hy2scale/ui';
import { explain, type Decision, type Explain } from '@/api';
import { useConfig } from '@/hooks/useConfig';
import DecisionView from './DecisionView';
import { useRouteHistory, type RouteTry } from './history';

type Net = NonNullable<Explain['net']>;

interface Prefill { host: string; port?: number; net?: Net }

export default function RouteTest() {
  const { t } = useTranslation();
  const location = useLocation();
  const { data: doc } = useConfig();
  const history = useRouteHistory((s) => s.items);
  const push = useRouteHistory((s) => s.push);
  const [host, setHost] = useState('');
  const [port, setPort] = useState('443');
  const [net, setNet] = useState<Net>('tcp');
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<Decision | null>(null);
  const [err, setErr] = useState('');
  const seq = useRef(0);

  const run = useCallback(async (q: RouteTry) => {
    const my = ++seq.current;
    setBusy(true);
    setErr('');
    try {
      const d = await explain({ host: q.host, port: q.net === 'icmp' ? 0 : q.port, net: q.net });
      if (my !== seq.current) return;
      setRes(d);
      push({ ...q, action: d.action });
    } catch (e) {
      if (my !== seq.current) return;
      setRes(null);
      setErr(String((e as Error).message || e));
    } finally {
      if (my === seq.current) setBusy(false);
    }
  }, [push]);

  const portNum = Number(port);
  const portOk = net === 'icmp' || (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535);
  const canRun = host.trim() !== '' && portOk;

  const submit = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (canRun && !busy) run({ host: host.trim(), port: net === 'icmp' ? 0 : portNum, net });
  };

  const again = (x: RouteTry) => {
    setHost(x.host);
    setNet(x.net);
    if (x.net !== 'icmp') setPort(String(x.port));
    run(x);
  };

  // another page asked for a test (router state { test })
  const ran = useRef('');
  useEffect(() => {
    const pre = (location.state as { test?: Prefill } | null)?.test;
    if (!pre?.host || ran.current === location.key) return;
    ran.current = location.key;
    const n = pre.net ?? 'tcp';
    const p = pre.port || 443;
    setHost(pre.host);
    setNet(n);
    setPort(String(p));
    run({ host: pre.host, port: n === 'icmp' ? 0 : p, net: n });
  }, [location.key, location.state, run]);

  return (
    <Card title={t('tools.route')}>
      <form className="tool-bar" onSubmit={submit}>
        <div className="tool-field grow">
          <span className="tool-field-label">{t('tools.host')}</span>
          <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={t('tools.hostPlaceholder')}
            spellCheck={false} data-testid="route-host" />
        </div>
        <div className="tool-field">
          <span className="tool-field-label">{t('tools.port')}</span>
          <Input type="number" min={1} max={65535} className="tool-num" value={net === 'icmp' ? '' : port} disabled={net === 'icmp'}
            error={!portOk} onChange={(e) => setPort(e.target.value)} data-testid="route-port" />
        </div>
        <div className="tool-field">
          <span className="tool-field-label">{t('tools.protocol')}</span>
          <SegmentedControl<Net> items={[{ key: 'tcp', label: 'TCP' }, { key: 'udp', label: 'UDP' }, { key: 'icmp', label: 'ICMP' }]}
            value={net} onChange={setNet} />
        </div>
        <Button type="submit" variant="primary" loading={busy} disabled={!canRun} data-testid="route-run">{t('tools.test')}</Button>
      </form>
      {err && <div className="tool-note error">{err}</div>}
      {res && <DecisionView d={res} policy={doc?.config.policy} />}
      {history.length > 0 && (
        <div className="tool-history-list">
          <span className="tool-field-label">{t('tools.recent')}</span>
          <div className="tool-history-items">
            {history.map((x) => (
              <button type="button" key={`${x.net}|${x.host}|${x.port}`} className="tool-try" onClick={() => again(x)}>
                {x.action && <Badge variant={x.action === 'exit' ? 'green' : x.action === 'default' ? 'muted' : 'red'}>{t(`tools.action.${x.action}`)}</Badge>}
                <span className="mono">{x.net === 'icmp' ? `${x.host} ICMP` : `${x.host}:${x.port} ${x.net.toUpperCase()}`}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </Card>
  );
}
