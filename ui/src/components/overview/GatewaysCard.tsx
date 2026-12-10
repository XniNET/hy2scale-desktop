import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { Card } from '@hy2scale/ui';
import type { GatewayStatus } from '@/api';
import { fmtRate } from '@/hooks/useFormat';
import { useLive } from '@/store/live';
import { latencyClass } from '@/utils/latency';
import { SegBar, TitleLink, linkProps, useOvColors } from './shared';

const LIMIT = 8;

/** The gateways, in hy2scale's peers-list look. */
export default function GatewaysCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const C = useOvColors();
  const list = useLive((s) => s.status?.gateways);

  const rows = useMemo(() => {
    const rank = (g: GatewayStatus) => (g.connected ? 1 : 0);
    return [...(list || [])].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  }, [list]);
  const online = rows.filter((g) => g.connected).length;
  const go = (names?: string[]) => navigate('/gateways', names ? { state: { select: names } } : undefined);

  return (
    <Card className="ov-span-7" title={<TitleLink label={t('nav.gateways')} onClick={() => go()} />}>
      {rows.length > 0 && (
        <SegBar parts={[
          { key: 'on', label: t('overview.online'), value: online, color: C.ok },
          { key: 'bad', label: t('overview.offline'), value: rows.length - online, color: C.bad },
        ]} />
      )}
      {rows.length === 0 ? (
        <div className="ov-empty">{t('overview.noGateways')}</div>
      ) : (
        <div className="ov-list">
          <div className="ov-gw ov-peer-head">
            <span />
            <span>{t('overview.col.name')}</span>
            <span className="ov-r">{t('overview.col.latency')}</span>
            <span className="ov-r">{t('overview.col.conns')}</span>
            <span className="ov-r">{t('overview.col.rate')}</span>
          </div>
          {rows.slice(0, LIMIT).map((g) => (
            <div key={g.name} className="ov-gw" {...linkProps(() => go([g.name]))}>
              <i className={clsx('ov-dot', g.connected ? 'ok' : g.phase === 'disabled' ? 'off' : (g.phase === 'connecting' || !g.last_error) ? 'warn' : 'bad')} />
              <span className="ov-peer-name">
                <span className="ov-ellipsis">{g.name}</span>
                {g.connected && g.mode === 'full' && <span className="ov-tag">{t('overview.tag.full')}</span>}
                {g.connected && g.mode === 'restricted' && <span className="ov-tag">{t('overview.tag.restricted')}</span>}
                {g.connected && g.punched && <span className="ov-tag">{t('overview.tag.punched')}</span>}
              </span>
              <span className="ov-r">
                {!g.connected && (g.phase === 'connecting' || (g.phase === 'retrying' && !g.last_error))
                  ? <span className="latency-sync">{t('gateways.connecting')}</span>
                  : !g.connected
                  ? <span className="latency-off">{t(g.phase === 'disabled' ? 'overview.disabled' : 'overview.offline')}</span>
                  : g.latency_ms && g.latency_ms > 0
                    ? <span className={clsx('latency', latencyClass(g.latency_ms))}>{g.latency_ms} ms</span>
                    : <span className="ov-muted">—</span>}
              </span>
              <span className="ov-r ov-mono">{g.connected ? `${g.conns_up ?? 0} / ${g.conns ?? 0}` : '—'}</span>
              <span className="ov-r ov-rate">
                <span className="stat-up">↑ {fmtRate(Math.round(g.tx_rate || 0))}</span>
                <span className="stat-down">↓ {fmtRate(Math.round(g.rx_rate || 0))}</span>
              </span>
            </div>
          ))}
          {rows.length > LIMIT && (
            <div className="ov-more" {...linkProps(() => go())}>{t('overview.more', { count: rows.length - LIMIT })}</div>
          )}
        </div>
      )}
    </Card>
  );
}
