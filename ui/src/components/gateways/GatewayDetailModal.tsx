import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Modal, Button } from '@hy2scale/ui';
import { useManage } from '@/hooks/useManage';
import { useForwardDialog } from '@/store/forwardDialog';
import { useOpenWeb } from '@/components/OpenWebDialog';
import { fmtSince } from '@/utils/time';
import { latencyClass } from '@/utils/latency';
import { VersionBadge } from '@/components/nodes/cells';
import { AccessBadges, Arrow, copyValue, EgressChips, Hop, latencyFigure, MetaRow, rate, Stat } from '@/components/nodes/detail';
import { addrLatency, addressInUse, isConnected, lastError, retryIn, type GatewayRow } from './rows';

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

/**
 * A gateway's details, laid out as a node's: its figures, the way to it and
 * its addresses (the one in use marked, each with its round trip), where
 * its traffic leaves, then rows that copy themselves. A failure is told
 * at the top.
 */
export default function GatewayDetailModal({ open, onClose, animateFrom, row, onRetry, onEdit }: Props) {
  const { t } = useTranslation();
  const { manage, busy } = useManage(onClose);
  if (!row) return <Modal open={open} onClose={onClose} title="">{null}</Modal>;
  const { cfg, st } = row;
  const up = isConnected(row);
  const err = lastError(row);
  const wait = retryIn(row);
  const root = st?.actual || cfg.name;
  const restricted = st?.mode === 'restricted';
  const canRetry = !cfg.disabled && !st?.connected;
  // the dot: connected, on its way (connecting, waiting to retry without an error), failing, or off
  const dot = cfg.disabled ? 'net-dot' : up ? 'net-dot on' : err ? 'net-dot bad' : 'net-dot on relay';
  const inUse = addressInUse(row);
  const measured = up ? Object.keys(st?.addr_latency ?? {}) : [];
  const addrs = [...(cfg.addrs ?? []), ...measured.filter((a) => !(cfg.addrs ?? []).includes(a))];

  return (
    <Modal
      open={open}
      onClose={onClose}
      animateFrom={animateFrom}
      wide
      title={<span className="mbr-detail-title">
        <span className={dot} />{cfg.name}
        {up && st?.version && <VersionBadge version={st.version} />}
      </span>}
      footer={<>
        {canRetry && <Button variant="primary" onClick={() => onRetry(row)} data-testid="gateway-retry">{t('gateways.retry')}</Button>}
        {up && (
          <span title={restricted ? t('nodes.manageRestricted') : undefined}>
            <Button variant="primary" onClick={() => manage(root)} disabled={restricted || busy} data-testid="gateway-manage">{t('nodes.manage')}</Button>
          </span>
        )}
        {up && <Button onClick={() => { onClose(); useOpenWeb.getState().show(root); }} data-testid="gateway-web">{t('web.open')}</Button>}
        {up && <Button onClick={() => { onClose(); useForwardDialog.getState().show(root); }} data-testid="gateway-forward">{t('fwd.open')}</Button>}
        <Button data-testid="gateway-edit" onClick={(ev) => {
          const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
          onEdit(row, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
        }}>{t('app.edit')}</Button>
        <span className="spacer" />
        <Button onClick={onClose}>{t('app.close')}</Button>
      </>}
    >
      <div className="fd node-detail" data-testid="gateway-detail">
        {(err || (wait !== undefined && wait > 0)) && (
          <div className={clsx('fd-error', !err && 'soft')}>
            {err && <span>{err}</span>}
            {wait !== undefined && wait > 0 && <span className="fd-error-next">{t('gateways.retryIn', { n: wait })}</span>}
          </div>
        )}

        <div className="fd-stats">
          <Stat label={t('gateways.latency')}>{up ? latencyFigure(t, st?.latency_ms, false) : <span className="text-muted">{t(cfg.disabled ? 'gateways.disabled' : 'nodes.offline')}</span>}</Stat>
          <Stat label={t('flows.f.up')} className="stat-up">{up ? rate(st?.tx_rate) : '—'}</Stat>
          <Stat label={t('flows.f.down')} className="stat-down">{up ? rate(st?.rx_rate) : '—'}</Stat>
          <Stat label={t('gateways.since')}>{up && st?.since ? fmtSince(st.since) : '—'}</Stat>
        </div>

        <section className="fd-sec">
          <div className="fd-label">
            {t('nodes.detail.path')}
            {up && <AccessBadges t={t} restricted={restricted} punched={!!st?.punched} nodeOnly={!!st?.node_only} />}
          </div>
          <div className="nd-line nd-route" data-testid="detail-path">
            <Hop name={t('net.thisDevice')} kind="app" />
            <Arrow />
            <Hop name={root} ms={up ? st?.latency_ms : undefined} bad={!up && !cfg.disabled}
              onOpen={up && !restricted ? () => manage(root) : undefined} title={up && !restricted ? t('nodes.manage') : undefined} />
          </div>
        </section>

        {addrs.length > 0 && (
          <section className="fd-sec">
            <div className="fd-label">{t('nodes.addresses')}</div>
            <div className="nd-list">
              {addrs.map((a) => {
                const ms = addrLatency(row, a);
                const used = up && a === inUse;
                return (
                  <button key={a} type="button" className={clsx('nd-val', used && 'used')} onClick={() => copyValue(t, a)}
                    title={used ? t('gateways.addrInUse') : undefined}>
                    <span className={used ? 'net-dot on' : 'nd-dot-none'} />
                    <span className="mono">{a}</span>
                    {ms !== undefined && <small className={clsx('nd-ms', ms > 0 ? latencyClass(ms) : 'latency-off')}>{ms > 0 ? `${ms}ms` : t('nodes.timeout')}</small>}
                  </button>
                );
              })}
              {(cfg.punch?.signal ?? []).map((s) => (
                <span key={`p:${s}`} className="nd-val"><span className="nd-dot-none" /><span className="nd-note">{t('punch.route')}</span><span className="mono">{s}</span></span>
              ))}
            </div>
          </section>
        )}

        {up && (
          <section className="fd-sec">
            <div className="fd-label">{t('nodes.egressIp')}</div>
            <EgressChips t={t} egress={st?.egress} />
          </section>
        )}

        <div className="fd-meta">
          <MetaRow t={t} label={t('gateways.nodeName')} value={up && st?.actual && st.actual !== cfg.name ? st.actual : undefined} />
          <MetaRow t={t} label={t('gateways.send')} value={up && st?.send ? sendLabel(t, st.send) : undefined} />
          <MetaRow t={t} label={t('nodes.detail.conns')} value={up && st?.conns ? `${st.conns_up ?? 0}/${st.conns}` : undefined} />
          <MetaRow t={t} label={t('nodes.detail.version')} value={up ? st?.version : undefined} />
        </div>
      </div>
    </Modal>
  );
}
