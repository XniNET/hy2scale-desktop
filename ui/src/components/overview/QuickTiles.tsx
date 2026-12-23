import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import {
  Card, HoverCard, HoverTip, IconLink, IconPlus, IconRotateCw, IconUsers, IconWaypoints, Toggle, toast,
} from '@hy2scale/ui';
import { retryGateway } from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { can, memberCount, onlineCount, others, useNetworkActions } from '@/components/network/parts';
import { useLive } from '@/store/live';
import { latencyClass } from '@/utils/latency';
import { TileHead } from './shared';

const fail = (e: unknown) => toast.error(String((e as Error)?.message || e));

/** Gateways: online count, each with its latency; offline ones can be retried. */
export function Gateways() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const list = useLive((s) => s.status?.gateways) ?? [];
  const online = list.filter((g) => g.connected).length;
  const offline = list.filter((g) => !g.connected && g.phase !== 'disabled');
  const show = (names: string[]) => navigate('/network', { state: { select: names } });
  return (
    <Card className="ov-tile">
      <TileHead icon={<IconWaypoints size={16} />} label={t('nav.gateways')} meta={`${online}/${list.length}`} to="/network"
        action={offline.length > 0 && (
          <HoverTip label={t('overview.issue.gateways')}>
            <button type="button" className="ov-offline" onClick={() => show(offline.map((g) => g.name))}>
              {t('overview.offline')} {offline.length}
            </button>
          </HoverTip>
        )} />
      {list.length === 0 && <div className="ov-empty">{t('overview.noGateways')}</div>}
      {list.slice(0, 4).map((g) => (
        <div key={g.name} className="ov-tile-row">
          <button type="button" className="ov-gateway" onClick={() => show([g.name])} title={g.last_error || g.name}>
            <span className={clsx('ov-dot', g.connected ? 'on' : g.phase)} />
            <span className="ov-tile-name">{g.name}</span>
            {g.connected
              ? <span className={clsx('ov-latency', g.latency_ms != null && latencyClass(g.latency_ms))}>{g.latency_ms != null ? `${g.latency_ms} ms` : '—'}</span>
              : <span className="ov-tile-val">{t(`gateways.${g.phase}`)}</span>}
          </button>
          {!g.connected && g.phase !== 'disabled' && (
            <HoverTip label={t('overview.retry')}>
              <button type="button" className="ov-mini" aria-label={`${t('overview.retry')} ${g.name}`}
                onClick={() => retryGateway(g.name).then(() => toast.success(t('overview.retrying', { name: g.name }))).catch(fail)}>
                <IconRotateCw size={14} />
              </button>
            </HoverTip>
          )}
        </div>
      ))}
    </Card>
  );
}

/** Client networks: on/off, address, members online. */
export function Networks() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: nets = [], isLoading } = useNetworks();
  const room = nets.length === 1 && nets[0].enabled ? nets[0] : null;
  const open = (net: string, member?: string) => navigate('/members', { state: { net, member } });
  const actions = useNetworkActions(open);
  const eligible = nets.filter((n) => can(n, 'invite') && n.state !== 'left' && n.state !== 'removed');
  const invite = <><IconLink size={14} />{t('overview.act.invite')}</>;
  const action = eligible.length > 1 ? (
    <HoverCard menu className="ov-invite-menu" content={(close) => eligible.map((n) => (
      <button key={n.id} type="button" className="mbr-menu-row" onClick={() => { close(); actions.invite(n); }}>
        {n.name}
      </button>
    ))}>
      <button type="button" className="ov-tile-action">{invite}</button>
    </HoverCard>
  ) : eligible.length === 1 ? (
    <button type="button" className="ov-tile-action" onClick={() => actions.invite(eligible[0])}>{invite}</button>
  ) : null;
  return (
    <Card className="ov-tile">
      <TileHead icon={<IconUsers size={16} />} label={t('nav.members')} to="/members" action={action} />
      {!isLoading && nets.length === 0 && (
        <button type="button" className="ov-tile-action" onClick={actions.join}>
          <IconPlus size={14} />{t('net.add')}
        </button>
      )}
      {nets.slice(0, 4).map((n) => (
        <div key={n.id} className="ov-tile-row">
          <button type="button" className="ov-room" onClick={() => open(n.id)}>
            <span className="ov-tile-name" title={n.name}>{n.name}<small>{n.ipv4}</small></span>
            <span className="ov-tile-val">{t('net.onlineOf', { on: onlineCount(n), all: memberCount(n) })}</span>
          </button>
          <Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => actions.patch(n.id, { enabled: e.target.checked })} />
        </div>
      ))}
      {room && others(room).slice(0, 3).map((m) => (
        <button type="button" key={m.device} className="ov-peer" onClick={() => open(room.id, m.device)}>
          <span className={clsx('ov-dot', m.online && 'on')} />
          <span className="ov-tile-name">{m.name ? `@${m.name}` : m.device}</span>
          <span className="ov-tile-val">
            {!m.online ? t('net.offline') : m.latency_ms != null ? `${m.latency_ms} ms` : t('overview.online')}
          </span>
        </button>
      ))}
      {actions.dialogs}
    </Card>
  );
}
