import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import {
  Card, Button, Badge, IconChevronRight, Toggle, TreeTable, TreeCell, useToast, useSelection, useModalState,
  type TreeNode, type TreeColumn,
} from '@hy2scale/ui';
import { useLive } from '@/store/live';
import { usePageView } from '@/store/pageView';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { fmtRate } from '@/hooks/useFormat';
import { useNavSelect } from '@/hooks/useNavSelect';
import { useDeselectOnBlankClick } from '@/hooks/useDeselectOnBlankClick';
import { boldMarkup } from '@/utils/richText';
import { copyToClipboard } from '@/utils/clipboard';
import ResponsiveActions from '@/components/ResponsiveActions';
import { buildNodeTree, findEntry, rateUnknown, reachableAt, type NodeEntry } from '@/components/nodes/model';
import { EgressCell, latencyCell, VersionBadge } from '@/components/nodes/cells';
import NodeDetailModal from '@/components/nodes/NodeDetailModal';
import NodesGraphView from '@/components/nodes/NodesGraphView';
import NetworksSection from '@/components/network/NetworksSection';
import { useNetworks } from '@/hooks/useNetworks';
import { memberEntries } from '@/components/network/members';
import { AreaList, Dot, type AreaItem } from '@/shell/area';
import { patchNetwork } from '@/api';
import { useQueryClient } from '@tanstack/react-query';

const SYNC_MS = 3000;

/**
 * Nodes: the tree the gateways expose (nested discovery), as a tree table
 * or a topology (the top bar title switches). Read-only but for the
 * client's own path settings: nested discovery and disabled paths.
 */
export default function NodesPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const navigate = useNavigate();
  const status = useLive((s) => s.status);
  const tree = useLive((s) => s.tree);
  const { data: cfgDoc } = useConfig();
  const cfg = cfgDoc?.config;
  const save = useSaveConfig();
  const [view] = usePageView('nodes');

  const { self, roots } = useMemo(() => buildNodeTree(status, tree, cfg), [status, tree, cfg]);
  // Client network members are reached as @name: in the topology they
  // hang off this device beside the gateways.
  const { data: nets } = useNetworks();
  const topology = useMemo(() => [self, ...roots, ...memberEntries(nets)], [self, roots, nets]);

  // Nested toggles in flight: the row says "syncing" for a moment.
  const [syncingKeys, setSyncingKeys] = useState<Set<string>>(new Set());
  const timers = useRef(new Map<string, number>());
  useEffect(() => () => { timers.current.forEach((id) => window.clearTimeout(id)); }, []);
  const markSyncing = useCallback((keys: string[]) => {
    setSyncingKeys((prev) => new Set([...prev, ...keys]));
    for (const k of keys) {
      window.clearTimeout(timers.current.get(k));
      timers.current.set(k, window.setTimeout(() => {
        timers.current.delete(k);
        setSyncingKeys((prev) => { const n = new Set(prev); n.delete(k); return n; });
      }, SYNC_MS));
    }
  }, []);
  const isSyncing = useCallback((k: string) => syncingKeys.has(k), [syncingKeys]);

  const setNested = useCallback(async (keys: string[], on: boolean) => {
    markSyncing(keys);
    await save((c) => {
      const s = new Set(c.nested ?? []);
      for (const k of keys) { if (on) s.add(k); else s.delete(k); }
      c.nested = [...s];
    });
  }, [save, markSyncing]);

  const setDisabled = useCallback(async (keys: string[], off: boolean) => {
    await save((c) => {
      const s = new Set(c.disabled_paths ?? []);
      for (const k of keys) { if (off) s.add(k); else s.delete(k); }
      c.disabled_paths = [...s];
    });
  }, [save]);

  // ---------------------------------------------------------------- tree rows
  const rowOf = useCallback((n: NodeEntry): TreeNode<NodeEntry> => ({
    key: n.key,
    data: n,
    expanded: true,
    pinned: n.is_self,
    className: n.is_self ? 'self-row'
      : [n.depth > 0 ? 'sub-row' : '', syncingKeys.has(n.key) ? 'syncing' : '', n.disabled ? 'disabled-row' : ''].filter(Boolean).join(' ') || undefined,
    children: n.children?.length ? n.children.map(rowOf) : undefined,
  }), [syncingKeys]);
  const treeNodes = useMemo(() => (roots.length ? [rowOf(self), ...roots.map(rowOf)] : []), [roots, self, rowOf]);

  const selectableKeys = useMemo(() => {
    const out: string[] = [];
    const walk = (ns: TreeNode<NodeEntry>[]) => ns.forEach((n) => { out.push(n.key); if (n.children) walk(n.children); });
    walk(treeNodes);
    return out;
  }, [treeNodes]);
  const selection = useSelection(selectableKeys);
  useNavSelect(selectableKeys, selection);
  const listScopeRef = useRef<HTMLDivElement | null>(null);
  useDeselectOnBlankClick(selection, listScopeRef);

  // Scroll-to-selection on a topology → list switch only (hy2scale).
  const prevView = useRef(view);
  useEffect(() => {
    const wasTopo = prevView.current === 'topo';
    prevView.current = view;
    if (!wasTopo || view !== 'list' || selection.count !== 1) return;
    const target = Array.from(selection.selected)[0];
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const row = document.querySelector(`tr[data-row-key="${CSS.escape(target)}"]`);
      if (row) row.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }));
    // selection intentionally omitted: the trigger is the view switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view]);

  const detail = useModalState<string>();

  // ---------------------------------------------------------------- columns
  const columns: TreeColumn<NodeEntry>[] = [
    {
      key: 'status', title: t('nodes.status'), width: '75px', className: 'col-status',
      // Latency in ms; this device first, unreachable / unmeasured rows last.
      sortValue: (n) => {
        if (n.is_self) return 0;
        if (n.incompatible || n.disabled || !n.connected) return null;
        return n.latency_ms > 0 ? n.latency_ms : null;
      },
      render: (n, meta) => latencyCell(t, n, syncingKeys.has(meta.nodeKey)),
    },
    {
      key: 'node', title: t('nodes.node'), className: 'col-name',
      sortValue: (n) => n.name || null,
      render: (n, meta) => {
        const g = n.gateway;
        // A gateway's name leads to its entry on the Gateways page.
        const nameEl = g ? (
          <a
            className="peer-link peer-name-cell"
            href="#"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); navigate('/gateways', { state: { select: g.name } }); }}
          >{n.name}</a>
        ) : (
          <span className="peer-name-cell" style={n.is_self ? { color: 'var(--primary)' } : undefined}>{n.name}</span>
        );
        // The chevron toggles nested discovery of the path (the client's
        // own setting); this device, native and incompatible rows show a
        // disabled one.
        const canExpand = !n.is_self && !n.native && !n.incompatible;
        const chevron = (rotated: boolean) => <IconChevronRight size={18} strokeWidth={2.5} className={rotated ? 'rot-90' : undefined} />;
        const triangle = canExpand ? (
          <button
            type="button"
            className="hy-tree-toggle"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setNested([meta.nodeKey], !n.nested).catch((err: Error) => toast.error(String(err.message || err)));
            }}
            aria-label={n.nested ? t('app.collapse') : t('app.expand')}
            title={n.nested ? t('nodes.bulkDisableNested') : t('nodes.bulkEnableNested')}
          >
            {chevron(n.nested)}
          </button>
        ) : (
          <span className="hy-tree-toggle hy-tree-toggle-disabled" aria-hidden="true">{chevron(true)}</span>
        );
        const sub = g ? (g.addr || null) : n.via ? t('nodes.via', { name: n.via }) : null;
        return (
          <TreeCell meta={meta}>
            {triangle}
            <span className="sub-name-wrap">
              {nameEl}
              {n.version && <VersionBadge version={n.version} incompatible={n.incompatible} className="version-after-name" />}
              {n.native && <> <Badge variant="muted">{t('nodes.native')}</Badge></>}
              {n.restricted && (
                <> <span title={t('nodes.restrictedTitle')} data-testid="restricted-badge"><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span></>
              )}
              {g?.punched && <> <Badge variant="blue">{t('punch.state.connected')}</Badge></>}
              {sub && <span className="peer-addr-sub">{sub}</span>}
            </span>
          </TreeCell>
        );
      },
    },
    {
      // Egress of the node (IPv4 line, IPv6 line).
      key: 'egress', title: t('nodes.egressIp'), className: 'col-egress-ip',
      sortValue: (n) => {
        const e = n.egress;
        return (e?.ipv4?.ok && e.ipv4.ip ? String(e.ipv4.ip) : '') || (e?.ipv6?.ok && e.ipv6.ip ? String(e.ipv6.ip) : '') || null;
      },
      render: (n) => (n.is_self ? <span className="iface-muted">—</span> : <EgressCell t={t} egress={n.egress} probed={n.egress_probed} />),
    },
    {
      key: 'traffic', title: t('nodes.traffic'), width: '160px', className: 'col-traffic',
      sortValue: (n) => (n.tx_rate || 0) + (n.rx_rate || 0),
      // below the gateways the rate is not reported: no 0 B/s
      render: (n) => (rateUnknown(n) ? <span className="text-muted">—</span> : (
        <>
          <span className="stat-up">{fmtRate(n.tx_rate || 0)}</span>
          {' '}<span className="text-muted">/</span>{' '}
          <span className="stat-down">{fmtRate(n.rx_rate || 0)}</span>
        </>
      )),
    },
  ];

  // ---------------------------------------------------------------- actions
  const run = async (fn: () => Promise<unknown>, label: string, count: number) => {
    try {
      await fn();
      toast.success(`${label}: ${count}`);
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };

  const sel = [...selection.selected];
  const items = sel.map((k) => findEntry(self, roots, k)).filter((n): n is NodeEntry => !!n && !n.is_self);
  const keys = items.map((n) => n.key);
  const nestable = items.filter((n) => !n.native && !n.incompatible);
  const actions: ReactNode = (
    <ResponsiveActions selectedCount={selection.count} onClearSelection={selection.clear}>
      {items.some((n) => n.disabled) && (
        <Button size="sm" onClick={() => run(() => setDisabled(keys, false), t('app.bulkEnable'), keys.length)}>{t('app.bulkEnable')}</Button>
      )}
      {items.some((n) => !n.disabled) && (
        <Button size="sm" onClick={() => run(() => setDisabled(keys, true), t('app.bulkDisable'), keys.length)}>{t('app.bulkDisable')}</Button>
      )}
      {nestable.some((n) => !n.nested) && (
        <Button size="sm" onClick={() => run(() => setNested(nestable.map((n) => n.key), true), t('nodes.bulkEnableNested'), nestable.length)}>{t('nodes.bulkEnableNested')}</Button>
      )}
      {nestable.some((n) => n.nested) && (
        <Button size="sm" onClick={() => run(() => setNested(nestable.map((n) => n.key), false), t('nodes.bulkDisableNested'), nestable.length)}>{t('nodes.bulkDisableNested')}</Button>
      )}
      {sel.length === 1 && items.length === 1 && (
        <Button size="sm" onClick={async () => {
          if (await copyToClipboard(items[0].key)) toast.success(t('app.copied'));
          else toast.error(t('nodes.copyFailed'));
        }}>{t('nodes.graph.copyPath')}</Button>
      )}
    </ResponsiveActions>
  );

  const reach = useCallback((qp: string) => reachableAt(roots, qp), [roots]);
  const empty = boldMarkup(t('nodes.noGateways'));

  // console layout: the node tree and the client networks beside the page
  const qc = useQueryClient();
  const nodeItems: AreaItem[] = [];
  const walk = (n: NodeEntry, depth: number) => {
    nodeItems.push({
      key: n.key,
      label: n.name,
      depth,
      lead: <Dot tone={n.is_self ? 'green' : n.disabled ? 'gray' : n.connected ? 'green' : 'red'} />,
      meta: n.is_self ? undefined : n.latency_ms > 0 ? `${n.latency_ms} ms` : n.latency_ms < 0 ? t('nodes.offline') : '',
      muted: n.disabled,
      active: selection.count === 1 && selection.selected.has(n.key),
      onClick: (el) => { selection.clear(); selection.toggle(n.key); if (view !== 'topo') detail.show(n.key, el); },
    });
    (n.children || []).forEach((c) => walk(c, depth + 1));
  };
  roots.forEach((r) => walk(r, 0));
  const netItems: AreaItem[] = [];
  for (const n of nets || []) {
    netItems.push({
      key: `net:${n.id}`,
      label: n.name,
      lead: <Dot tone={n.enabled && n.state === 'online' ? 'green' : 'gray'} />,
      meta: `${n.members.filter((m) => m.online).length}/${n.members.length}`,
      end: <Toggle size="sm" checked={n.enabled} aria-label={n.name}
        onChange={(e) => patchNetwork(n.id, { enabled: e.target.checked }).then(() => qc.invalidateQueries({ queryKey: ['networks'] })).catch(() => {})} />,
      onClick: () => document.getElementById(`net-${n.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }),
    });
    for (const m of n.members) {
      if (m.path === 'local') continue;
      const key = `@${m.name}`;
      netItems.push({
        key: `${n.id}:${key}`,
        label: key,
        depth: 1,
        lead: <Dot tone={m.online ? 'green' : 'gray'} />,
        meta: m.online ? (m.latency_ms != null ? `${m.latency_ms} ms` : '') : t('net.offline'),
        muted: !m.online,
        active: selection.count === 1 && selection.selected.has(key),
        onClick: () => {
          selection.clear(); selection.toggle(key);
          if (view !== 'topo') document.getElementById(`net-${n.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        },
      });
    }
  }
  const panel = (
    <AreaList title={t('nav.network')}
      groups={[
        { key: 'nodes', label: t('nodes.title'), items: nodeItems },
        { key: 'nets', label: t('net.title'), items: netItems },
      ]} />
  );

  return (
    <div className={view === 'topo' ? 'hy-topo-full' : 'hy-page'}>
      {panel}
      <div ref={listScopeRef} style={{ display: 'contents' }}>
        {view === 'topo' ? (
          <NodesGraphView
            topology={topology}
            selfName={self.name}
            selectedQPath={selection.count === 1 ? sel[0] : null}
            selectedQPaths={sel}
            onSelectQPath={(qpath) => {
              // Same single-select as the list: the action bar works alike.
              selection.clear();
              if (qpath) selection.toggle(qpath);
            }}
            onOpenDetails={(qpath, anchor) => detail.show(qpath, anchor)}
            isReachableAt={reach}
            actions={actions}
            empty={roots.length ? undefined : empty}
          />
        ) : (
          <Card fill={1} title={t('nodes.title')} count={treeNodes.length} actions={actions} noPadding>
            <TreeTable
              id="nodes"
              columns={columns}
              nodes={treeNodes}
              emptyText={empty}
              selection={selection}
              isSelectable={() => true}
              paginate={false}
              onRowClick={(tn, _m, origin) => detail.show(tn.key, origin)}
            />
          </Card>
        )}
        {view !== 'topo' && <NetworksSection />}
      </div>

      <NodeDetailModal
        {...detail.modalProps}
        qpath={detail.data ?? null}
        self={self}
        roots={roots}
        syncing={isSyncing}
      />
    </div>
  );
}
