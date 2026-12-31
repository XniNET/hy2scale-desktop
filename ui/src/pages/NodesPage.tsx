import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Card, Button, Badge, IconChevronRight, IconLink, IconList, IconNetwork, IconPlus, TreeTable, TreeCell,
  useConfirm, useToast, useSelection, useModalState, type TreeNode, type TreeColumn, IconServer,
} from '@hy2scale/ui';
import { useLive } from '@/store/live';
import { usePageView } from '@/store/pageView';
import { usePageActions } from '@/store/barActions';
import { usePageSearch } from '@/store/searchScope';
import { PathHops } from '@/components/flows/FlowCells';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { fmtRate } from '@/hooks/useFormat';
import { useNavSelect } from '@/hooks/useNavSelect';
import { useDeselectOnBlankClick } from '@/hooks/useDeselectOnBlankClick';
import { boldMarkup } from '@/utils/richText';
import { copyToClipboard } from '@/utils/clipboard';
import ResponsiveActions from '@/components/ResponsiveActions';
import { EmptyGuide, GuideAction } from '@/components/guide/EmptyGuide';
import { NodesArt } from '@/components/guide/art';
import { buildNodeTree, findEntry, rateUnknown, reachableAt, type NodeEntry } from '@/components/nodes/model';
import { EgressCell, latencyCell, VersionBadge } from '@/components/nodes/cells';
import { useRemote } from '@/store/remoteDialog';
import NodeDetailModal from '@/components/nodes/NodeDetailModal';
import NodesGraphView from '@/components/nodes/NodesGraphView';
import GatewayModal from '@/components/gateways/GatewayModal';
import { GatewayShareModal } from '@/components/gateways/GatewayShare';
import GatewayImportModal from '@/components/gateways/GatewayImportModal';
import GatewayDetailModal from '@/components/gateways/GatewayDetailModal';
import { dropPaths, findGateway, lastError, pathRoot, type GatewayRow } from '@/components/gateways/rows';
import { AreaList, Dot, useLayout, type AreaItem } from '@/shell/area';
import { retryGateway, type Gateway } from '@/api';


interface EditTarget { editing: Gateway | null; prefill?: Partial<Gateway> | null }

/**
 * Nodes: the tree the gateways expose (nested discovery), as a tree table
 * or a topology (the top bar title switches). Read-only but for the
 * client's own path settings: nested discovery and disabled paths.
 */
export default function NodesPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const showRemote = useRemote((s) => s.show);
  // a node's remote dialog; restricted access has no management: what it reaches
  const remote = (key: string, restricted?: boolean) => showRemote(key, restricted ? 'access' : 'manage');
  const status = useLive((s) => s.status);
  const tree = useLive((s) => s.tree);
  const { data: cfgDoc } = useConfig();
  const cfg = cfgDoc?.config;
  const save = useSaveConfig();
  // The console layout lists the tree in its panel: the page is the canvas.
  const console_ = useLayout() === 'console';
  const [pageView, setPageView] = usePageView('nodes');
  const view = console_ ? 'topo' : pageView;
  const confirm = useConfirm();

  const { self, roots } = useMemo(() => buildNodeTree(status, tree, cfg), [status, tree, cfg]);
  const topology = useMemo(() => [self, ...roots], [self, roots]);

  // Nested toggles in flight: the row says "syncing" for a moment.

  // rows folded by the user (a view setting of this list, not the
  // configuration: every subtree a gateway reports is shown)
  const [folded, setFolded] = useState<Set<string>>(() => {
    try { return new Set(JSON.parse(localStorage.getItem('hy-nodes-folded') || '[]') as string[]); } catch { return new Set(); }
  });
  const toggleFold = useCallback((key: string) => {
    setFolded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      try { localStorage.setItem('hy-nodes-folded', JSON.stringify([...next])); } catch { /* private mode */ }
      return next;
    });
  }, []);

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
    expanded: !folded.has(n.key),
    pinned: n.is_self,
    className: n.is_self ? 'self-row'
      : [n.depth > 0 ? 'sub-row' : '', n.disabled ? 'disabled-row' : ''].filter(Boolean).join(' ') || undefined,
    children: n.children?.length ? n.children.map(rowOf) : undefined,
  }), [folded]);
  const treeNodes = useMemo(() => (roots.length ? [rowOf(self), ...roots.map(rowOf)] : []), [roots, self, rowOf]);

  const selectableKeys = useMemo(() => {
    const out: string[] = [];
    const walk = (ns: TreeNode<NodeEntry>[]) => ns.forEach((n) => { out.push(n.key); if (n.children) walk(n.children); });
    walk(treeNodes);
    return out;
  }, [treeNodes]);
  const selection = useSelection(selectableKeys);
  // the title bar's search finds gateways and nodes, and selects the one picked
  usePageSearch({
    page: 'network', label: t('nav.network'),
    results: (s) => selectableKeys.filter((k) => k !== self.key && (!s || k.toLowerCase().includes(s))).slice(0, 30)
      .map((k) => ({ key: k, label: <PathHops path={k} />, run: () => selection.selectKeys([k]) })),
  });
  // other pages ask for gateways by their configured name
  const cfgToKey = useMemo(() => new Map(roots.filter((r) => r.gw).map((r) => [r.gw!.cfg.name, r.key])), [roots]);
  useNavSelect([...selectableKeys, ...cfgToKey.keys()], { selectKeys: (ks) => selection.selectKeys(ks.map((k) => cfgToKey.get(k) ?? k)) });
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

  // ---------------------------------------------------------------- gateways
  // The roots are the configured gateways: added, imported, edited,
  // retried, switched and removed here.
  const gwRows = useMemo(() => roots.map((r) => r.gw).filter((g): g is GatewayRow => !!g), [roots]);
  const edit = useModalState<EditTarget>();
  const importer = useModalState();
  const gwDetail = useModalState<string>();
  const share = useModalState<GatewayRow>();
  // the service may rename the entry shown to its node's own name
  const gwShown = useRef<GatewayRow | undefined>(undefined);
  const gwDetailRow = gwDetail.data === undefined || gwDetail.data === null ? undefined
    : gwRows.find((r) => r.cfg.name === gwDetail.data)
      ?? gwRows.find((r) => !!gwShown.current && r.cfg === findGateway(gwRows.map((x) => x.cfg), gwShown.current.cfg));
  gwShown.current = gwDetailRow;
  const open = (key: string, from?: Parameters<typeof detail.show>[1]) => {
    const g = roots.find((r) => r.key === key)?.gw;
    if (g) gwDetail.show(g.cfg.name, from);
    else if (key !== '__self__') detail.show(key, from);
  };
  const openEdit = (row: GatewayRow, from?: Parameters<typeof edit.show>[1]) => edit.show({ editing: row.cfg }, from);
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const toggleGateways = async (list: GatewayRow[], enabled: boolean) => {
    const names = new Set(list.filter((r) => !r.cfg.disabled !== enabled).map((r) => r.cfg.name));
    try {
      await save((c) => { c.gateways = c.gateways.map((g) => (names.has(g.name) ? { ...g, disabled: enabled ? undefined : true } : g)); });
      toast.success(`${enabled ? t('app.bulkEnable') : t('app.bulkDisable')}: ${names.size}`);
    } catch (e) { fail(e); }
  };
  const removeGateways = async (list: GatewayRow[]) => {
    const ok = await confirm({
      title: t('app.bulkDelete'), message: t('app.bulkDeleteConfirm', { count: list.length }),
      danger: true, confirmText: t('app.delete'), cancelText: t('app.cancel'),
    });
    if (!ok) return;
    const gone = new Set(list.map((r) => r.cfg.name));
    const paths = list.map(pathRoot);
    try {
      await save((c) => {
        c.gateways = c.gateways.filter((g) => !gone.has(g.name));
        // their path settings go too, unless another gateway is that node
        const kept = new Set(gwRows.filter((r) => !gone.has(r.cfg.name)).flatMap((r) => [r.cfg.name, pathRoot(r)]));
        for (const root of paths) if (!kept.has(root)) dropPaths(c, root);
      });
      selection.clear();
      toast.success(`${t('app.bulkDelete')}: ${gone.size}`);
    } catch (e) { fail(e); }
  };
  const retry = async (list: GatewayRow[]) => {
    try {
      await Promise.all(list.map((r) => retryGateway(r.cfg.name)));
      toast.success(`${t('gateways.retry')}: ${list.length}`);
    } catch (e) { fail(e); }
  };

  // ---------------------------------------------------------------- columns
  const ownIP = useLive((st) => st.status?.public_ip);
  const ownEgress = ownIP && (ownIP.ipv4 || ownIP.ipv6) ? {
    ipv4: ownIP.ipv4 ? { ip: ownIP.ipv4, ok: true } : null,
    ipv6: ownIP.ipv6 ? { ip: ownIP.ipv6, ok: true } : null,
  } : null;
  const columns: TreeColumn<NodeEntry>[] = [
    {
      key: 'status', title: t('nodes.status'), width: '75px', className: 'col-status',
      // Latency in ms; this device first, unreachable / unmeasured rows last.
      sortValue: (n) => {
        if (n.is_self) return 0;
        if (n.incompatible || n.disabled || !n.connected) return null;
        return n.latency_ms > 0 ? n.latency_ms : null;
      },
      render: (n) => latencyCell(t, n),
    },
    {
      key: 'node', title: t('nodes.node'), className: 'col-name',
      sortValue: (n) => n.name || null,
      render: (n, meta) => {
        const g = n.gateway;
        // A node's name opens its remote dialog, as in hy2scale; the row
        // elsewhere opens its details. Not this device, a member path or a
        // node not connected.
        const reachable = !n.is_self && n.connected && !n.native && !n.key.startsWith('@');
        const nameEl = reachable ? (
          <a href="#" className="peer-link peer-name-cell" title={t('remote.open')} data-testid={`row-manage-${n.key}`}
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); remote(n.key, n.restricted); }}>{n.name}</a>
        ) : (
          <span className="peer-name-cell" style={n.is_self ? { color: 'var(--primary)' } : undefined}>{n.name}</span>
        );
        // The chevron folds the row's subtree (a view setting); rows
        // without children show a still one.
        const canExpand = !n.is_self && !!n.children?.length;
        const chevron = (rotated: boolean) => <IconChevronRight size={18} strokeWidth={2.5} className={rotated ? 'rot-90' : undefined} />;
        const triangle = canExpand ? (
          <button
            type="button"
            className="hy-tree-toggle"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              toggleFold(meta.nodeKey);
            }}
            aria-label={folded.has(meta.nodeKey) ? t('app.expand') : t('app.collapse')}
            title={folded.has(meta.nodeKey) ? t('app.expand') : t('app.collapse')}
          >
            {chevron(!folded.has(meta.nodeKey))}
          </button>
        ) : (
          <span className="hy-tree-toggle hy-tree-toggle-disabled" aria-hidden="true">{chevron(true)}</span>
        );
        const sub = n.gw
          ? (n.connected ? (g?.addr || null) : (n.gw.cfg.disabled ? null : lastError(n.gw) || n.gw.cfg.addrs?.[0] || null))
          : n.via ? t('nodes.via', { name: n.via }) : null;
        return (
          <TreeCell meta={meta}>
            {triangle}
            <span className="sub-name-wrap">
              {nameEl}
              {n.version && <VersionBadge version={n.version} incompatible={n.incompatible} className="version-after-name" />}
              {g?.node_only && n.connected && (
                <> <span title={t('nodes.nodeOnlyTitle')} data-testid="node-only-badge"><Badge variant="muted">{t('nodes.nodeOnly')}</Badge></span></>
              )}
              {n.native && !n.unsupported && <> <Badge variant="muted">{t('nodes.native')}</Badge></>}
              {n.unsupported && (
                <> <span title={t('nodes.unsupportedTitle')} data-testid="unsupported-badge"><Badge variant="muted">{t('nodes.unsupported')}</Badge></span></>
              )}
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
      // this device: its own public addresses, as the status reports them
      render: (n) => (n.is_self
        ? (ownEgress ? <EgressCell t={t} egress={ownEgress} /> : <span className="iface-muted">—</span>)
        : <EgressCell t={t} egress={n.egress} probed={n.egress_probed} />),
    },
    {
      key: 'traffic', title: t('nodes.traffic'), width: '160px', className: 'col-traffic',
      sortValue: (n) => (n.tx_rate || 0) + (n.rx_rate || 0),
      // below the gateways the rate is not reported: no 0 B/s
      render: (n) => (rateUnknown(n) || !n.connected ? <span className="text-muted">—</span> : (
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
  // gateways selected (roots only): their own actions; otherwise path actions
  const gwSel = items.map((n) => n.gw).filter((g): g is GatewayRow => !!g);
  const onlyGateways = gwSel.length > 0 && gwSel.length === items.length;
  const retryable = gwSel.filter((r) => !r.cfg.disabled && !r.st?.connected);
  // the page's own actions sit in the title bar: add a gateway (an import
  // link on hover) and, in the client layout, the list / topology switch
  usePageActions('network', [
    { key: 'add', icon: <IconPlus size={16} />, label: t('gateways.add'), testId: 'add-gateway-btn',
      onClick: (e) => edit.show({ editing: null, prefill: null }, e),
      items: [{ key: 'import', icon: <IconLink size={14} />, label: t('gateways.importTitle'), testId: 'add-gateway-link', onClick: (e) => importer.show(undefined, e) }] },
    !console_ && { key: 'view', pin: true, icon: pageView === 'topo' ? <IconList size={16} /> : <IconNetwork size={16} />, testId: 'view-switch',
      label: t(pageView === 'topo' ? 'app.viewList' : 'app.viewTopo'), onClick: () => setPageView(pageView === 'topo' ? 'list' : 'topo') },
  ]);
  const actionsFor = (inline: boolean): ReactNode => (
    <ResponsiveActions selectedCount={selection.count} onClearSelection={selection.clear} inline={inline}>
      {onlyGateways ? <>
        {gwSel.some((r) => r.cfg.disabled) && <Button size="sm" onClick={() => toggleGateways(gwSel, true)}>{t('app.bulkEnable')}</Button>}
        {gwSel.some((r) => !r.cfg.disabled) && <Button size="sm" onClick={() => toggleGateways(gwSel, false)}>{t('app.bulkDisable')}</Button>}
        {retryable.length > 0 && <Button size="sm" onClick={() => retry(retryable)}>{t('gateways.retry')}</Button>}
        <Button size="sm" variant="danger" onClick={() => removeGateways(gwSel)}>{t('app.bulkDelete')}</Button>
        {gwSel.length === 1 && <Button size="sm" variant="success" data-testid="edit-selected-btn" onClick={(e) => openEdit(gwSel[0], e)}>{t('app.edit')}</Button>}
      </> : <>
        {items.some((n) => n.disabled) && (
          <Button size="sm" onClick={() => run(() => setDisabled(keys, false), t('app.bulkEnable'), keys.length)}>{t('app.bulkEnable')}</Button>
        )}
        {items.some((n) => !n.disabled) && (
          <Button size="sm" onClick={() => run(() => setDisabled(keys, true), t('app.bulkDisable'), keys.length)}>{t('app.bulkDisable')}</Button>
        )}
      </>}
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

  // console layout: the panel is the list (gateways with their node
  // trees); the page is the canvas. A click selects on the canvas, a double
  // click opens the details.
  const nodeItems: AreaItem[] = [];
  const walk = (n: NodeEntry, depth: number) => {
    const gw = n.gw;
    nodeItems.push({
      key: n.key,
      label: n.name,
      depth,
      lead: <Dot tone={n.disabled ? 'gray' : n.connected ? 'green' : gw?.st?.phase === 'connecting' ? 'orange' : 'red'} />,
      meta: n.disabled ? t('gateways.disabled') : n.latency_ms > 0 ? `${n.latency_ms} ms` : n.latency_ms < 0 ? t('nodes.offline') : '',
      muted: n.disabled,
      active: selection.selected.has(n.key),
      onClick: () => { selection.clear(); selection.toggle(n.key); },
      onOpen: (el) => open(n.key, el),
      testId: `panel-node-${n.key}`,
    });
    (n.children || []).forEach((c) => walk(c, depth + 1));
  };
  roots.forEach((r) => walk(r, 0));
  const panel = (
    <AreaList page title={t('nav.network')}
      groups={[{ key: 'nodes', items: nodeItems }]} />
  );

  const dialogs = (
    <>
      <GatewayModal {...edit.modalProps} editing={edit.data?.editing ?? null} prefill={edit.data?.prefill ?? null} />
      <GatewayImportModal
        {...importer.modalProps}
        onImport={(prefill, anchor) => { importer.close(); edit.show({ editing: null, prefill }, anchor); }}
      />
    </>
  );
  // nothing configured yet: the guide instead of an empty list or canvas
  if (!console_ && cfg && !cfg.gateways?.length) {
    return (
      <div className="hy-page">
        {panel}
        <EmptyGuide art={<NodesArt />} title={t('guide.nodes.title')} text={t('guide.nodes.text')} testId="nodes-guide"
          actions={<>
            <GuideAction primary icon={IconServer} label={t('gateways.add')} onClick={(e) => edit.show({ editing: null, prefill: null }, e)} testId="guide-add-gateway" />
            <GuideAction icon={IconLink} label={t('gateways.importTitle')} onClick={(e) => importer.show(undefined, e)} testId="guide-import-gateway" />
          </>} />
        {dialogs}
      </div>
    );
  }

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
            onOpenDetails={(qpath, anchor) => open(qpath, anchor)}
            onOpenRemote={(qpath) => remote(qpath)}
            isReachableAt={reach}
            actions={actionsFor(true)}
            empty={roots.length ? undefined : empty}
          />
        ) : (
          <Card fill={1} title={t('nodes.title')} count={treeNodes.length} actions={actionsFor(false)} noPadding>
            <TreeTable
              id="nodes"
              columns={columns}
              nodes={treeNodes}
              emptyText={empty}
              selection={selection}
              isSelectable={() => true}
              paginate={false}
              onRowClick={(tn, _m, origin) => open(tn.key, origin)}
            />
          </Card>
        )}
      </div>

      <NodeDetailModal
        {...detail.modalProps}
        qpath={detail.data ?? null}
        self={self}
        roots={roots}
      />
      {dialogs}
      <GatewayDetailModal
        {...gwDetail.modalProps}
        row={gwDetailRow}
        onRetry={(r) => retry([r])}
        onEdit={(r, anchor) => { gwDetail.close(); openEdit(r, anchor); }}
        onShare={(r, anchor) => { gwDetail.close(); share.show(r, anchor); }}
      />
      <GatewayShareModal {...share.modalProps} row={share.data ?? undefined} />
    </div>
  );
}
