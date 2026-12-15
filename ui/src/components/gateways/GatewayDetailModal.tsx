import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button, Badge, DetailGrid } from '@hy2scale/ui';
import { fmtRate } from '@/hooks/useFormat';
import { latencyClass } from '@/utils/latency';
import { useManage } from '@/hooks/useManage';
import { useForwardDialog } from '@/store/forwardDialog';
import { useOpenWeb } from '@/components/OpenWebDialog';
import { fmtSince } from '@/utils/time';
import { egressLines, VersionBadge } from '@/components/nodes/cells';
import { addressInUse, addressLines, gatewayStateCell, lastError, retryIn, type GatewayRow } from './rows';

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  row: GatewayRow | undefined;
  onRetry: (row: GatewayRow) => void;
  onEdit: (row: GatewayRow, anchor: { x: number; y: number }) => void;
}

const profileKey: Record<string, string> = {
  standard: 'nodes.bbrStandard', conservative: 'nodes.bbrConservative', aggressive: 'nodes.bbrAggressive',
};

/** GatewayStatus.send ("bbr", "bbr (conservative)", "brutal 8 Mbps") as shown. */
function sendLabel(t: (k: string) => string, send: string): string {
  const brutal = send.match(/^brutal (.+)$/);
  if (brutal) return `Brutal ${brutal[1]}`;
  const bbr = send.match(/^bbr(?: \((\w+)\))?$/);
  if (bbr) return bbr[1] ? `BBR (${profileKey[bbr[1]] ? t(profileKey[bbr[1]]) : bbr[1]})` : 'BBR';
  return send;
}

/** A gateway's state, as the row and more. */
export default function GatewayDetailModal({ open, onClose, animateFrom, row, onRetry, onEdit }: Props) {
  const { t } = useTranslation();
  const items: [string, ReactNode][] = [];
  if (row) {
    const { cfg, st } = row;
    const up = !cfg.disabled && !!st?.connected;
    const err = lastError(row);
    items.push([t('gateways.state'), gatewayStateCell(t, row)]);
    const wait = retryIn(row);
    if (wait !== undefined && wait > 0) items.push([t('gateways.nextRetry'), <span className="latency-sync">{t('gateways.retryIn', { n: wait })}</span>]);
    items.push([t('gateways.nodeName'), st?.actual || (up ? cfg.name : '—')]);
    items.push([t('nodes.detail.version'), up && st?.version ? (
      <span className="inline-flex gw-version" data-testid="gateway-version">
        <VersionBadge version={st.version} />
        {st.node_only && <span title={t('nodes.nodeOnlyTitle')}><Badge variant="muted">{t('nodes.nodeOnly')}</Badge></span>}
      </span>
    ) : '—']);
    items.push([t('gateways.addrInUse'), up ? addressInUse(row) || '—' : '—']);
    const addrs = addressLines(t, row, 'detail');
    items.push([t('nodes.addresses'), addrs.length ? <span className="detail-lines">{addrs}</span> : '—']);
    const eg = up ? egressLines(t, st?.egress, false, (body, fam) => <span key={fam} className="inline-flex">{body}</span>) : null;
    items.push([t('nodes.egressIp'), !up ? '—' : eg == null
      ? <span className="iface-muted">{t('nodes.egressUnknown')}</span>
      : eg.length ? <span className="detail-lines">{eg}</span> : '—']);
    items.push([t('nodes.detail.access'), !up ? '—' : st?.mode === 'restricted'
      ? <span title={t('nodes.restrictedTitle')}><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span>
      : <span title={t('nodes.invisibleTitle')}><Badge variant="muted">{t('nodes.full')}</Badge></span>]);
    items.push([t('punch.state.connected'), up ? (st?.punched ? t('app.yes') : t('app.no')) : '—']);
    items.push([t('gateways.send'), up && st?.send ? sendLabel(t, st.send) : '—']);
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
  const { manage, busy } = useManage(onClose);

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
          {canRetry && <Button onClick={() => row && onRetry(row)} data-testid="gateway-retry">{t('gateways.retry')}</Button>}
          {row?.st?.connected && !row.cfg.disabled && (
            <Button onClick={() => { onClose(); useForwardDialog.getState().show(row.st?.actual || row.cfg.name); }}
              data-testid="gateway-forward">{t('fwd.open')}</Button>
          )}
          {row?.st?.connected && !row.cfg.disabled && (
            <Button onClick={() => { onClose(); useOpenWeb.getState().show(row.st?.actual || row.cfg.name); }}
              data-testid="gateway-web">{t('web.open')}</Button>
          )}
          {row?.st?.connected && !row.cfg.disabled && (
            <span title={row.st.mode === 'restricted' ? t('nodes.manageRestricted') : undefined}>
              <Button onClick={() => manage(row.st?.actual || row.cfg.name)} disabled={row.st.mode === 'restricted' || busy}
                data-testid="gateway-manage">{t('nodes.manage')}</Button>
            </span>
          )}
          <Button
            variant="success"
            data-testid="gateway-edit"
            onClick={(ev) => {
              if (!row) return;
              const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
              onEdit(row, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }}
          >{t('app.edit')}</Button>
          <Button onClick={onClose}>{t('app.close')}</Button>
        </>
      }
    >
      <DetailGrid items={items} testId="gateway-detail" />
    </Modal>
  );
}
