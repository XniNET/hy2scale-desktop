import { useMemo, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button, Badge, DetailGrid, IconButton, IconCopy, useToast } from '@hy2scale/ui';
import { fmtRate } from '@/hooks/useFormat';
import { copyToClipboard } from '@/utils/clipboard';
import { pathLatencyClass } from '@/utils/latency';
import { useManage } from '@/hooks/useManage';
import { useForwardDialog } from '@/store/forwardDialog';
import { useOpenWeb } from '@/components/OpenWebDialog';
import { fmtSince } from '@/utils/time';
import { buildGraph, type GraphEdge } from '@/components/topo/graphModel';
import { egressLines, latencyCell, VersionBadge } from './cells';
import { findEntry, rateUnknown, reachableAt, SELF_KEY, type NodeEntry } from './model';

interface Props {
  open: boolean;
  onClose: () => void;
  /** Row / graph key: SELF_KEY, 'G1', 'G1/X'. */
  qpath: string | null;
  animateFrom?: { x: number; y: number };
  self: NodeEntry;
  roots: NodeEntry[];
}

/** A node's details (hy2scale's NodeDetailModal): the path to it, then its fields. */
export default function NodeDetailModal({ open, onClose, qpath, animateFrom, self, roots }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const key = qpath || '';
  const isSelf = key === SELF_KEY;
  const n = key ? findEntry(self, roots, key) : undefined;

  // Path as the graph shows it: hops from the gateway, latency per hop.
  const topology = useMemo(() => [self, ...roots], [self, roots]);
  const { nodes: gNodes, edges } = useMemo(() => buildGraph(topology, SELF_KEY, self.name), [topology, self.name]);
  const raw = key && !isSelf ? key.split('/') : [];
  const fullPath = raw.length === 0 ? [] : [SELF_KEY, ...raw];
  const edgeOf = (a: string, b: string): GraphEdge | undefined =>
    edges.get(`${a}→${b}`) ?? edges.get(`${b}→${a}`) ?? edges.get(`?${a < b ? a : b}|${a < b ? b : a}`);
  const perHop: number[] = [];
  for (let i = 1; i < fullPath.length; i++) perHop.push(edgeOf(fullPath[i - 1], fullPath[i])?.segmentLatencyMs ?? -1);
  const totalLat = perHop.some((ms) => ms < 0) ? -1 : perHop.reduce((a, b) => a + b, 0);
  const hops = raw.map((k) => ({ key: k, name: gNodes.get(k)?.name || k }));
  const copyPath = raw.join('/');
  // a node's own panel (management): not this device, not a member path
  const manageable = !!n && !isSelf && n.connected && !raw[0]?.startsWith('@');
  const { manage, busy } = useManage(onClose);

  const items: [string, ReactNode][] = [];
  if (n) {
    const g = n.gateway;
    items.push([t('nodes.status'), latencyCell(t, n)]);
    if (g && g.actual && g.actual !== g.name) items.push([t('nodes.detail.gateway'), g.name]);
    if (n.version) items.push([t('nodes.detail.version'), <VersionBadge version={n.version} incompatible={n.incompatible} />]);
    if (n.native) items.push([t('nodes.detail.type'), <Badge variant="muted">{t('nodes.native')}</Badge>]);
    if (g) {
      items.push([t('nodes.detail.access'), n.restricted
        ? <span title={t('nodes.restrictedTitle')}><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span>
        : <span title={t('nodes.invisibleTitle')}><Badge variant="muted">{t('nodes.full')}</Badge></span>]);
    } else if (n.restricted) {
      items.push([t('nodes.detail.access'), <span title={t('nodes.restrictedTitle')}><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span>]);
    }
    if (g?.addr) items.push([t('nodes.address'), g.addr]);
    if (n.via) items.push([t('nodes.detail.via'), n.via]);
    if (g?.punched) items.push([t('punch.route'), t('punch.state.connected')]);
    else if (n.punched?.length) items.push([t('punch.route'), n.punched.join(', ')]);
    if (!isSelf) {
      const eg = egressLines(t, n.egress, n.egress_probed, (body, fam) => <span key={fam} className="inline-flex">{body}</span>);
      items.push([t('nodes.egressIp'), eg == null
        ? <span className="iface-muted">{t('nodes.egressUnknown')}</span>
        : eg.length ? <span className="detail-lines">{eg}</span> : '—']);
    }
    if (n.conns) items.push([t('nodes.detail.conns'), `${n.conns_up ?? 0}/${n.conns}`]);
    if (!rateUnknown(n)) items.push([t('nodes.traffic'), (
      <span>
        <span className="stat-up">↑{fmtRate(n.tx_rate || 0)}</span>
        {' / '}
        <span className="stat-down">↓{fmtRate(n.rx_rate || 0)}</span>
      </span>
    )]);
    if (n.max_rate > 0) items.push([t('nodes.bandwidth'), fmtRate(n.max_rate)]);
    if (g?.since) items.push([t('nodes.detail.since'), fmtSince(g.since)]);
  }

  const pathEl = hops.length > 0 && (
    <div className="node-detail-path">
      <span className="hy-topo-pathinfo-label">{t('nodes.detail.path')}</span>
      <span className="hy-topo-pathinfo-chain" data-testid="detail-path">
        {hops.map((hop, i) => {
          const qp = raw.slice(0, i + 1).join('/');
          const reach = reachableAt(roots, qp);
          // a hop is a link to its node's panel (not restricted, not a member path)
          const linked = reach && !qp.startsWith('@') && !findEntry(self, roots, qp)?.restricted;
          return (
            <span key={i}>
              {i > 0 && <span className="hy-topo-pathinfo-sep">/</span>}
              {linked ? (
                <a href="#" className={`hy-topo-pathinfo-hop hy-topo-pathinfo-hop-link ${reach ? 'reach-ok' : 'reach-bad'}`} title={t('nodes.manage')}
                  data-testid={`detail-hop-${qp}`} onClick={(ev) => { ev.preventDefault(); manage(qp); }}>{hop.name}</a>
              ) : <span className={`hy-topo-pathinfo-hop ${reach ? 'reach-ok' : 'reach-bad'}`}>{hop.name}</span>}
            </span>
          );
        })}
      </span>
      <span className={`hy-topo-pathinfo-lat ${pathLatencyClass(totalLat, n ? !n.connected : false)}`}>
        {totalLat < 0 || (n && !n.connected) ? t('nodes.offline') : totalLat === 0 ? '—' : `${Math.round(totalLat)}ms`}
      </span>
      {copyPath && (
        <IconButton
          icon={IconCopy}
          iconSize={12}
          className="hy-topo-pathinfo-copy"
          label={t('nodes.graph.copyPath')}
          onClick={async () => {
            if (await copyToClipboard(copyPath)) toast.success(t('app.copied'));
            else toast.error(t('nodes.copyFailed'));
          }}
        />
      )}
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={n ? n.name : (raw[raw.length - 1] || '')}
      animateFrom={animateFrom}
      wide
      footer={
        <>
          <span className="spacer" />
          {manageable && (
            <Button onClick={() => { onClose(); useForwardDialog.getState().show(key); }} data-testid="node-forward">{t('fwd.open')}</Button>
          )}
          {manageable && (
            <Button onClick={() => { onClose(); useOpenWeb.getState().show(key); }} data-testid="node-web">{t('web.open')}</Button>
          )}
          {manageable && (
            <span title={n?.restricted ? t('nodes.manageRestricted') : undefined}>
              <Button onClick={() => manage(key)} disabled={!!n?.restricted || busy} data-testid="node-manage">{t('nodes.manage')}</Button>
            </span>
          )}
          <Button onClick={onClose}>{t('app.close')}</Button>
        </>
      }
    >
      <div data-testid={key ? `node-detail-${key}` : undefined}>
        {pathEl}
        <DetailGrid items={items} />
      </div>
    </Modal>
  );
}
