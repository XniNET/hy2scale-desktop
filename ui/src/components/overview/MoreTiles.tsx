import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { Card, IconLayoutGrid, IconArrowLeftRight, IconScrollText, IconShieldCheck, Progress } from '@hy2scale/ui';
import { getForwards } from '@/api';
import { subscribeFlows, useLive } from '@/store/live';
import { fmtBytes } from '@/hooks/useFormat';
import AppIcon from '@/components/flows/AppIcon';
import { TileHead } from './shared';
import { fmtTime, tsOf } from '@/components/logs/logUtils';

/** The apps that moved most bytes, live and recent flows. */
export function TopApps() {
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const top = useMemo(() => {
    const map = new Map<string, { name: string; path?: string; bytes: number; flows: number }>();
    const seen = new Set<number>();
    for (const f of [...(flows?.live ?? []), ...(flows?.recent ?? [])]) {
      if (seen.has(f.id) || !f.process) continue;
      seen.add(f.id);
      const cur = map.get(f.process) ?? { name: f.process, path: f.process_path, bytes: 0, flows: 0 };
      cur.bytes += (f.up || 0) + (f.down || 0);
      cur.flows++;
      map.set(f.process, cur);
    }
    return [...map.values()].filter((a) => a.bytes > 0).sort((a, b) => b.bytes - a.bytes).slice(0, 6);
  }, [flows]);
  const max = Math.max(1, ...top.map((a) => a.bytes));
  return (
    <Card className="ov-tile ov-apps">
      <TileHead icon={<IconLayoutGrid size={16} />} label={t('overview.topApps')} to="/activity" />
      {top.length === 0 ? <div className="ov-empty">{t('overview.noApps')}</div> : top.map((a) => (
        <button type="button" key={a.name} className="ov-dest" onClick={() => navigate('/activity', { state: { search: a.name } })}>
          <AppIcon name={a.name} path={a.path} size={16} />
          <span className="ov-dest-summary">
            <span className="ov-tile-name">{a.name}</span>
            <Progress value={(a.bytes / max) * 100} />
            <span className="ov-bytes">{fmtBytes(a.bytes)}</span>
          </span>
        </button>
      ))}
    </Card>
  );
}

/** What the system sends into the client now: all traffic or by the rules, how much, and on loss. */
export function CaptureTile() {
  const { t } = useTranslation();
  const cap = useLive((s) => s.status?.capture);
  const on = useLive((s) => s.status?.state.state === 'on');
  // all traffic of one family only: which
  const fam = cap && cap.full4 !== cap.full6 ? ` (${cap.full4 ? 'IPv4' : 'IPv6'})` : '';
  const rows: [string, string, string?][] = !cap || !on ? [] : [
    [t('overview.cap.way'), t(cap.mode === 'full' ? 'conn.mode.full' : 'conn.mode.selective') + fam, cap.mode === 'full' ? 'warn' : undefined],
    [t('overview.cap.prefixes'), String(cap.prefixes)],
    [t('overview.cap.hosts'), String(cap.host_routes)],
    [t('settings.onLoss'), t(cap.on_loss === 'open' ? 'settings.onLossOpen' : 'settings.onLossBlock')],
  ];
  return (
    <Card className="ov-tile ov-capture">
      <TileHead icon={<IconShieldCheck size={16} />} label={t('overview.capture')} to="/rules" />
      {rows.length === 0 ? <div className="ov-empty">{t('overview.cap.off')}</div> : rows.map(([k, v, tone]) => (
        <div key={k} className="ov-tile-row">
          <span className="ov-tile-name ov-kv-k">{k}</span>
          <span className={clsx('ov-tile-val', tone === 'warn' && 'ov-warn')}>{v}</span>
        </div>
      ))}
    </Card>
  );
}

/** Ports forwarded through nodes (open in a node's panel). */
export function ForwardsTile() {
  const { t } = useTranslation();
  const { data } = useQuery({ queryKey: ['forwards'], queryFn: getForwards, refetchInterval: 5000 });
  const list = data ?? [];
  return (
    <Card className="ov-tile ov-forwards">
      <TileHead icon={<IconArrowLeftRight size={16} />} label={t('overview.forwards')} meta={list.length ? String(list.length) : undefined} to="/network" />
      {list.length === 0 ? <div className="ov-empty">{t('overview.noForwards')}</div> : list.slice(0, 5).map((f) => (
        <div key={f.id} className="ov-tile-row" title={f.error || undefined}>
          <span className={clsx('ov-dot', f.error ? 'retrying' : 'on')} />
          <span className="ov-tile-name">{f.target || f.kind}<small>{f.path} · {f.listen}</small></span>
          <span className="ov-tile-val">{t('overview.fwdConns', { count: f.conns })}</span>
        </div>
      ))}
    </Card>
  );
}

/** The latest warnings and errors of the log. */
export function RecentLogs() {
  const { t } = useTranslation();
  const logs = useLive((s) => s.logs);
  const shown = useMemo(() => logs.filter((l) => l.level !== 'info').slice(-5).reverse(), [logs]);

  return (
    <Card className="ov-tile ov-logs">
      <TileHead icon={<IconScrollText size={16} />} label={t('overview.recentLogs')} to="/activity/logs" />
      {shown.length === 0 ? <div className="ov-empty">{t('overview.noLogs')}</div> : shown.map((l) => (
        <div key={l.seq} className="ov-tile-row ov-log" title={l.msg}>
          <span className={clsx('ov-dot', l.level === 'error' ? 'retrying' : 'connecting')} />
          <span className="ov-tile-name">{l.msg}<small>{fmtTime(tsOf(l))} · {l.source}</small></span>
        </div>
      ))}
    </Card>
  );
}
