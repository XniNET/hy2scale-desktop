import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button, Badge, DetailGrid } from '@hy2scale/ui';
import { fmtRate } from '@/hooks/useFormat';
import { latencyClass } from '@/utils/latency';
import { fmtSince } from '@/utils/time';
import { addressInUse, gatewayStatusCell, lastError, type GatewayRow } from './rows';

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  row: GatewayRow | undefined;
  onRetry: (row: GatewayRow) => void;
  onEdit: (row: GatewayRow, anchor: { x: number; y: number }) => void;
}

/** A gateway's state, as the row and more. */
export default function GatewayDetailModal({ open, onClose, animateFrom, row, onRetry, onEdit }: Props) {
  const { t } = useTranslation();
  const items: [string, ReactNode][] = [];
  if (row) {
    const { cfg, st } = row;
    const up = !cfg.disabled && !!st?.connected;
    const err = lastError(row);
    items.push([t('gateways.state'), gatewayStatusCell(t, row)]);
    items.push([t('gateways.nodeName'), st?.actual || (up ? cfg.name : '—')]);
    items.push([t('gateways.addrInUse'), up ? addressInUse(row) || '—' : '—']);
    const all = [...cfg.addrs ?? []];
    if (cfg.punch?.signal?.length) all.push(...cfg.punch.signal.map((s) => `${t('punch.route')} · ${s}`));
    items.push([t('nodes.addresses'), all.length ? <span className="detail-lines">{all.map((a) => <span key={a}>{a}</span>)}</span> : '—']);
    items.push([t('nodes.detail.access'), !up ? '—' : st?.mode === 'restricted'
      ? <span title={t('nodes.restrictedTitle')}><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span>
      : <span title={t('nodes.invisibleTitle')}><Badge variant="muted">{t('nodes.full')}</Badge></span>]);
    items.push([t('punch.state.connected'), up ? (st?.punched ? t('app.yes') : t('app.no')) : '—']);
    items.push([t('gateways.since'), up ? fmtSince(st?.since) : '—']);
    items.push([t('nodes.detail.conns'), up && st?.conns ? `${st.conns_up ?? 0}/${st.conns}` : '—']);
    const ms = st?.latency_ms ?? 0;
    items.push([t('gateways.latency'), up && ms > 0 ? <span className={`latency ${latencyClass(ms)}`}>{ms}ms</span> : '—']);
    items.push([t('nodes.traffic'), up ? (
      <span>
        <span className="stat-up">↑{fmtRate(st?.tx_rate || 0)}</span>
        {' / '}
        <span className="stat-down">↓{fmtRate(st?.rx_rate || 0)}</span>
      </span>
    ) : '—']);
    if (err) items.push([t('gateways.lastError'), <span className="text-bad">{err}</span>]);
  }
  const canRetry = !!row && !row.cfg.disabled && !row.st?.connected;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={row?.cfg.name ?? ''}
      animateFrom={animateFrom}
      wide
      footer={
        <>
          <span className="spacer" />
          <Button onClick={onClose}>{t('app.close')}</Button>
          {canRetry && <Button onClick={() => row && onRetry(row)} data-testid="gateway-retry">{t('gateways.retry')}</Button>}
          <Button
            variant="success"
            data-testid="gateway-edit"
            onClick={(ev) => {
              if (!row) return;
              const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
              onEdit(row, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }}
          >{t('app.edit')}</Button>
        </>
      }
    >
      <DetailGrid items={items} testId="gateway-detail" />
    </Modal>
  );
}
