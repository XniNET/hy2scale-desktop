import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button, IconButton, IconCopy } from '@hy2scale/ui';
import { useManage } from '@/hooks/useManage';
import { useForwardDialog } from '@/store/forwardDialog';
import { useOpenWeb } from '@/components/OpenWebDialog';
import { buildGraph, type GraphEdge } from '@/components/topo/graphModel';
import { VersionBadge } from './cells';
import { findEntry, rateUnknown, reachableAt, SELF_KEY, type NodeEntry } from './model';
import { AccessBadges, Arrow, copyValue, EgressChips, Hop, latencyFigure, MetaRow, rate, Stat } from './detail';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Row / graph key: SELF_KEY, 'G1', 'G1/X'. */
  qpath: string | null;
  animateFrom?: { x: number; y: number };
  self: NodeEntry;
  roots: NodeEntry[];
}

/**
 * A node's details, laid out as a connection's: its figures, the way from
 * this device to it (each hop with its latency, a link to its panel where
 * it has one), where its traffic leaves, then rows that copy themselves.
 */
export default function NodeDetailModal({ open, onClose, qpath, animateFrom, self, roots }: Props) {
  const { t } = useTranslation();
  const key = qpath || '';
  const isSelf = key === SELF_KEY;
  const n = key ? findEntry(self, roots, key) : undefined;

  // the way as the graph shows it: the hops from the gateway, a latency each
  const topology = useMemo(() => [self, ...roots], [self, roots]);
  const { nodes: gNodes, edges } = useMemo(() => buildGraph(topology, SELF_KEY, self.name), [topology, self.name]);
  const raw = key && !isSelf ? key.split('/') : [];
  const fullPath = raw.length === 0 ? [] : [SELF_KEY, ...raw];
  const edgeOf = (a: string, b: string): GraphEdge | undefined =>
    edges.get(`${a}→${b}`) ?? edges.get(`${b}→${a}`) ?? edges.get(`?${a < b ? a : b}|${a < b ? b : a}`);
  const perHop: number[] = [];
  for (let i = 1; i < fullPath.length; i++) perHop.push(edgeOf(fullPath[i - 1], fullPath[i])?.segmentLatencyMs ?? -1);
  const totalLat = perHop.some((ms) => ms < 0) ? -1 : perHop.reduce((a, b) => a + b, 0);
  const copyPath = raw.join('/');
  // a node's own panel (management): not this device, not a member path
  const manageable = !!n && !isSelf && n.connected && !raw[0]?.startsWith('@');
  const { manage, busy } = useManage(onClose);
  const offline = !!n && !isSelf && (!n.connected || totalLat < 0);

  const name = n ? n.name : (raw[raw.length - 1] || '');
  const g = n?.gateway;

  return (
    <Modal
      open={open}
      onClose={onClose}
      animateFrom={animateFrom}
      wide
      title={<span className="mbr-detail-title">
        <span className={isSelf || !offline ? 'net-dot on' : 'net-dot'} />{name}
        {n?.version && <VersionBadge version={n.version} incompatible={n.incompatible} />}
      </span>}
      footer={<>
        {manageable && (
          <span title={n?.restricted ? t('nodes.manageRestricted') : undefined}>
            <Button variant="primary" onClick={() => manage(key)} disabled={!!n?.restricted || busy} data-testid="node-manage">{t('nodes.manage')}</Button>
          </span>
        )}
        {manageable && <Button onClick={() => { onClose(); useOpenWeb.getState().show(key); }} data-testid="node-web">{t('web.open')}</Button>}
        {manageable && <Button onClick={() => { onClose(); useForwardDialog.getState().show(key); }} data-testid="node-forward">{t('fwd.open')}</Button>}
        <span className="spacer" />
        <Button onClick={onClose}>{t('app.close')}</Button>
      </>}
    >
      {n && (
        <div className="fd node-detail" data-testid={key ? `node-detail-${key}` : undefined}>
          {!isSelf && (
            <div className="fd-stats">
              <Stat label={t('net.latency')}>{latencyFigure(t, totalLat, offline)}</Stat>
              <Stat label={t('flows.f.up')} className="stat-up">{rateUnknown(n) ? '—' : rate(n.tx_rate)}</Stat>
              <Stat label={t('flows.f.down')} className="stat-down">{rateUnknown(n) ? '—' : rate(n.rx_rate)}</Stat>
              <Stat label={t('nodes.bandwidth')}>{n.max_rate > 0 ? rate(n.max_rate) : '—'}</Stat>
            </div>
          )}

          {raw.length > 0 && (
            <section className="fd-sec">
              <div className="fd-label">
                {t('nodes.detail.path')}
                <AccessBadges t={t} restricted={g || n.restricted ? n.restricted : undefined} native={n.native}
                  punched={!!g?.punched || !!n.punched?.length} />
                <IconButton icon={IconCopy} iconSize={12} className="mbr-sec-edit" label={t('nodes.graph.copyPath')}
                  onClick={() => copyValue(t, copyPath)} />
              </div>
              <div className="nd-line nd-route" data-testid="detail-path">
                <Hop name={t('net.thisDevice')} kind="app" />
                {raw.map((k, i) => {
                  const qp = raw.slice(0, i + 1).join('/');
                  const reach = reachableAt(roots, qp);
                  // a hop is a link to its node's panel (reachable, not restricted, not a member path)
                  const linked = reach && !qp.startsWith('@') && !findEntry(self, roots, qp)?.restricted;
                  return [
                    <Arrow key={`a${i}`} />,
                    <Hop key={qp} name={gNodes.get(k)?.name || k} ms={perHop[i]} bad={!reach}
                      onOpen={linked ? () => manage(qp) : undefined} title={linked ? t('nodes.manage') : undefined}
                      testId={`detail-hop-${qp}`} />,
                  ];
                })}
              </div>
            </section>
          )}

          {!isSelf && (
            <section className="fd-sec">
              <div className="fd-label">{t('nodes.egressIp')}</div>
              <EgressChips t={t} egress={n.egress} probed={n.egress_probed} />
            </section>
          )}

          <div className="fd-meta">
            <MetaRow t={t} label={t('nodes.detail.gateway')} value={g && g.actual && g.actual !== g.name ? g.name : undefined} />
            <MetaRow t={t} label={t('nodes.address')} value={g?.addr} />
            <MetaRow t={t} label={t('nodes.detail.via')} value={n.via} />
            <MetaRow t={t} label={t('punch.route')} value={!g?.punched && n.punched?.length ? n.punched.join(', ') : undefined} />
            <MetaRow t={t} label={t('nodes.detail.conns')} value={n.conns ? `${n.conns_up ?? 0}/${n.conns}` : undefined} />
            <MetaRow t={t} label={t('nodes.detail.version')} value={n.version} />
          </div>
        </div>
      )}
    </Modal>
  );
}
