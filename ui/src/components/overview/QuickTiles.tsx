import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Card, HoverTip, IconChevronRight, IconPlus, IconRotateCw, IconSearch, IconTrash, IconZap, IconUsers, IconWaypoints, Toggle, toast, useConfirm,
} from '@hy2scale/ui';
import { closeAllFlows, flushDNS, patchNetwork, retryGateway } from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { memberCount, onlineCount } from '@/components/network/parts';
import { useLive } from '@/store/live';
import { latencyClass } from '@/utils/latency';

const fail = (e: unknown) => toast.error(String((e as Error)?.message || e));

/** A tile's title that opens its page. */
function Head({ icon, label, meta, to }: { icon: React.ReactNode; label: string; meta?: React.ReactNode; to: string }) {
  const navigate = useNavigate();
  return (
    <button type="button" className="ov-tile-head" onClick={() => navigate(to)}>
      {icon}<span className="ov-tile-title">{label}</span>{meta && <span className="ov-tile-meta">{meta}</span>}
      <IconChevronRight size={14} className="ov-tile-go" />
    </button>
  );
}

/** Gateways: online count, each with its latency; offline ones can be retried. */
function GatewaysTile() {
  const { t } = useTranslation();
  const list = useLive((s) => s.status?.gateways) ?? [];
  const rows = [...list].sort((a, b) => Number(a.connected) - Number(b.connected) || a.name.localeCompare(b.name)).slice(0, 4);
  const online = list.filter((g) => g.connected).length;
  return (
    <Card className="ov-tile">
      <Head icon={<IconWaypoints size={16} />} label={t('nav.gateways')} meta={`${online}/${list.length}`} to="/network" />
      {list.length === 0 && <div className="ov-empty">{t('overview.noGateways')}</div>}
      {rows.map((g) => (
        <div key={g.name} className="ov-tile-row">
          <span className={clsx('ov-dot', g.connected ? 'on' : 'off')} />
          <span className="ov-tile-name">{g.name}</span>
          {g.connected
            ? <span className={clsx('ov-tile-val mono', g.latency_ms != null && latencyClass(g.latency_ms))}>{g.latency_ms != null ? `${g.latency_ms} ms` : '—'}</span>
            : (
              <HoverTip label={t('overview.retry')}>
                <button type="button" className="ov-mini" aria-label={t('overview.retry')}
                  onClick={() => retryGateway(g.name).then(() => toast.success(t('overview.retrying', { name: g.name }))).catch(fail)}>
                  <IconRotateCw size={13} />
                </button>
              </HoverTip>
            )}
        </div>
      ))}
    </Card>
  );
}

/** Client networks: on/off, address, members online. */
function NetworksTile() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: nets = [] } = useNetworks();
  const set = (id: string, on: boolean) => patchNetwork(id, { enabled: on }).then(() => qc.invalidateQueries({ queryKey: ['networks'] })).catch(fail);
  return (
    <Card className="ov-tile">
      <Head icon={<IconUsers size={16} />} label={t('nav.members')} meta={nets.length ? String(nets.length) : undefined} to="/members" />
      {nets.length === 0 && <div className="ov-empty">{t('overview.noNetworks')}</div>}
      {nets.slice(0, 4).map((n) => (
        <div key={n.id} className="ov-tile-row">
          <span className="ov-tile-name">{n.name}<small className="mono">{n.ipv4}</small></span>
          <span className="ov-tile-val">{onlineCount(n)}/{memberCount(n)}</span>
          <Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => set(n.id, e.target.checked)} />
        </div>
      ))}
    </Card>
  );
}

/** Things done often, one click away. */
function ActionsTile() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const [busy, setBusy] = useState('');
  const run = async (key: string, f: () => Promise<unknown>) => { setBusy(key); try { await f(); } catch (e) { fail(e); } finally { setBusy(''); } };
  const search = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  const actions = [
    { key: 'rule', icon: <IconPlus size={15} />, label: t('overview.act.newRule'), go: () => navigate('/rules') },
    { key: 'invite', icon: <IconUsers size={15} />, label: t('overview.act.invite'), go: () => navigate('/members') },
    { key: 'search', icon: <IconSearch size={15} />, label: t('overview.act.search'), go: search },
    { key: 'dns', icon: <IconZap size={15} />, label: t('overview.act.flushDns'), go: () => run('dns', () => flushDNS().then(() => toast.success(t('overview.act.flushed')))) },
    { key: 'close', icon: <IconTrash size={15} />, label: t('overview.act.closeAll'), danger: true, go: async () => {
      if (await confirm({ title: t('overview.act.closeAll'), message: t('overview.act.closeAllConfirm'), danger: true, confirmText: t('overview.act.closeAll'), cancelText: t('app.cancel') })) {
        run('close', () => closeAllFlows().then((r) => toast.success(t('flows.closed', { count: r.closed }))));
      }
    } },
  ];
  return (
    <Card className="ov-tile">
      <div className="ov-tile-head static"><span className="ov-tile-title">{t('overview.actions')}</span></div>
      <div className="ov-actions">
        {actions.map((a) => (
          <button type="button" key={a.key} className={clsx('ov-action', a.danger && 'danger')} disabled={busy === a.key} onClick={a.go}>
            {a.icon}<span>{a.label}</span>
          </button>
        ))}
      </div>
    </Card>
  );
}

export default function QuickTiles() {
  return (
    <div className="ov-tiles">
      <GatewaysTile />
      <NetworksTile />
      <ActionsTile />
    </div>
  );
}
