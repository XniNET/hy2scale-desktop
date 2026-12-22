import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { useLocation } from 'react-router-dom';
import {
  Badge, Button, Card, IconChevronRight, IconPause, IconPlay, IconTrash, Table, boolCodec, useStoredState, toast, useConfirm, useModalState, useSelection,
  type Column,
} from '@hy2scale/ui';
import { closeAllFlows, closeFlow, type FlowInfo, type Flows } from '@/api';
import { fmtBytes } from '@/hooks/useFormat';
import { subscribeFlows, useLive } from '@/store/live';
import { fmtClock, fmtDur } from '@/utils/time';
import ResponsiveActions from '@/components/ResponsiveActions';
import FlowDetail from '@/components/flows/FlowDetail';
import { AppCell, DestCell, EgressCell, ProtoBadge, RouteCell, RuleCell } from '@/components/flows/FlowCells';
import {
  byNewest, durSec, flowKind, flowMatches, ruleText, startMs, type FlowKind,
} from '@/components/flows/flowUtils';
import { AreaList, useLayout } from '@/shell/area';
import { usePageActions } from '@/store/barActions';
import { usePageSearch } from '@/store/searchScope';
import AppIcon from '@/components/flows/AppIcon';
import { appName, appPathOf, groupApps, hasParts, programKey, type AppGroup } from '@/components/flows/apps';
import { useEgressOf } from '@/components/flows/egress';

type View = 'live' | 'ended';
const ALL_KINDS: FlowKind[] = ['exit', 'direct', 'denied', 'failed'];

/** Re-renders every second while `on`; returns the current time. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [on]);
  return now;
}

const EMPTY: Flows = { live: [], recent: [] };

export default function ConnectionsPage() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const location = useLocation();
  const streamed = useLive((s) => s.flows);
  useEffect(() => subscribeFlows(), []);

  const [view, setView] = useState<View>('live');
  // the kinds shown (checkboxes; all at first)
  const [kinds, setKinds] = useState<Set<FlowKind>>(() => new Set(ALL_KINDS));
  const toggleKind = (k: FlowKind) => setKinds((v) => { const n = new Set(v); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const [kindsOpen, setKindsOpen] = useStoredState<boolean>('hy-flows-kinds-open', false, boolCodec);
  const [query, setQuery] = useState('');
  // the app chosen, or one program of it; '' = all
  const [app, setApp] = useState('');
  const [program, setProgram] = useState('');
  const pick = (a: string, p = '') => { setApp(a); setProgram(p); };
  const [openApps, setOpenApps] = useState<Set<string>>(() => new Set());
  const toggleOpen = (k: string) => setOpenApps((v) => { const n = new Set(v); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  // Pause freezes the list (and the clock) as it is
  const [frozen, setFrozen] = useState<{ flows: Flows; now: number } | null>(null);
  const paused = frozen !== null;
  const clock = useNow(!paused);
  const flows = frozen?.flows ?? streamed ?? EMPTY;
  const now = frozen?.now ?? clock;

  // a search handed over by another page (a destination on the Overview)
  const pendingView = useRef(false);
  useEffect(() => {
    const s = (location.state as { search?: string } | null)?.search;
    if (typeof s === 'string') { setQuery(s); setKinds(new Set(ALL_KINDS)); setView('live'); pendingView.current = true; }
  }, [location.key]);
  // ...shown among the ended flows when none of the live ones matches
  useEffect(() => {
    if (!pendingView.current || !streamed) return;
    pendingView.current = false;
    const q = query.trim().toLowerCase();
    if (q && !streamed.live.some((f) => flowMatches(f, q)) && streamed.recent.some((f) => flowMatches(f, q))) setView('ended');
  }, [streamed]); // eslint-disable-line react-hooks/exhaustive-deps

  const q = query.trim().toLowerCase();
  const grouped = useMemo(() => groupApps(flows.live, flows.recent), [flows]);
  const inApp = (f: FlowInfo) => !app || (grouped.of(f) === app && (!program || programKey(f) === program));
  const pass = (f: FlowInfo) => kinds.has(flowKind(f)) && inApp(f) && flowMatches(f, q);
  const live = useMemo(() => flows.live.filter(pass).sort(byNewest), [flows, kinds, q, app, program]); // eslint-disable-line react-hooks/exhaustive-deps
  const ended = useMemo(() => flows.recent.filter(pass).sort(byNewest), [flows, kinds, q, app, program]); // eslint-disable-line react-hooks/exhaustive-deps
  // the apps seen in the list, for the filter (the chosen one stays listed)
  const lastPicked = useRef<AppGroup | null>(null);
  const apps = useMemo(() => {
    const now_ = grouped.apps.find((a) => a.key === app);
    if (now_ || !app) { lastPicked.current = now_ ?? null; return grouped.apps; }
    return lastPicked.current ? [{ ...lastPicked.current, live: 0, programs: [] }, ...grouped.apps] : grouped.apps;
  }, [grouped, app]);
  const rows = view === 'live' ? live : ended;

  const keys = useMemo(() => rows.map((f) => String(f.id)), [rows]);
  const selection = useSelection(keys);
  const selected = rows.filter((f) => selection.selected.has(String(f.id)));
  const detail = useModalState<FlowInfo>();
  // the detail follows its flow while it runs
  const current = detail.data
    ? flows.live.find((f) => f.id === detail.data!.id) ?? flows.recent.find((f) => f.id === detail.data!.id) ?? detail.data
    : undefined;

  const togglePause = () => setFrozen(paused ? null : { flows: streamed ?? EMPTY, now: Date.now() });

  const failMsg = (e: unknown) => toast.error(String((e as Error)?.message || e));
  const closeSelected = async () => {
    const res = await Promise.allSettled(selected.map((f) => closeFlow(f.id)));
    const ok = res.filter((r) => r.status === 'fulfilled').length;
    const bad = res.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    if (ok) toast.success(t('flows.closed', { count: ok }));
    if (bad) failMsg(bad.reason);
    selection.clear();
  };
  const closeAll = async (e: React.MouseEvent) => {
    const n = flows.live.length;
    const yes = await confirm({
      title: t('flows.closeAll'), message: t('flows.closeAllConfirm', { count: n }), danger: true,
      confirmText: t('flows.closeAll'), animateFrom: { x: e.clientX, y: e.clientY },
    });
    if (!yes) return;
    try {
      const r = await closeAllFlows();
      toast.success(t('flows.closed', { count: r.closed }));
      selection.clear();
    } catch (err) { failMsg(err); }
  };

  const egressOf = useEgressOf();
  const columns: Column<FlowInfo>[] = [
    { key: 'dest', title: t('flows.col.destination'), hideable: false, render: (f) => <DestCell f={f} />, sortValue: (f) => f.host || f.dst },
    // no app column where it says the same on every row (one app of one program, or one program)
    ...(program || (app && !apps.some((a) => a.key === app && hasParts(a))) ? [] : [{ key: 'app', title: t('flows.col.app'), render: (f: FlowInfo) => <AppCell f={f} />, sortValue: (f: FlowInfo) => appName(f) }]),
    { key: 'proto', title: t('flows.col.protocol'), render: (f) => <ProtoBadge net={f.net} />, sortValue: (f) => f.net },
    // where it left: the exit's public address with its flag (rule and
    // route are wide and in the details; they can be shown)
    { key: 'egress', title: t('flows.col.egress'), render: (f) => <EgressCell f={f} of={egressOf} />, sortValue: (f) => egressOf(f).ip ?? egressOf(f).path ?? f.action },
    { key: 'rule', title: t('flows.col.rule'), className: 'col-wide', defaultHidden: true, render: (f) => <RuleCell f={f} />, sortValue: (f) => (f.reason === 'default' ? 'Default' : ruleText(f)) },
    { key: 'route', title: t('flows.col.route'), className: 'col-wide', defaultHidden: true, render: (f) => <RouteCell f={f} />, sortValue: (f) => (f.action === 'exit' ? f.paths?.[0] ?? '' : f.action) },
    { key: 'up', title: '↑', menuTitle: t('flows.col.up'), className: 'num', render: (f) => <span className="nowrap stat-up">{fmtBytes(f.up || 0)}</span>, sortValue: (f) => f.up || 0 },
    { key: 'down', title: '↓', menuTitle: t('flows.col.down'), className: 'num', render: (f) => <span className="nowrap stat-down">{fmtBytes(f.down || 0)}</span>, sortValue: (f) => f.down || 0 },
    { key: 'dur', title: t('flows.col.duration'), className: 'num', render: (f) => <span className="nowrap flow-mono">{fmtDur(durSec(f, now))}</span>, sortValue: (f) => durSec(f, now) },
    { key: 'start', title: t('flows.col.started'), render: (f) => <span className="nowrap flow-mono">{fmtClock(f.start)}</span>, sortValue: (f) => startMs(f) },
  ];

  // the kinds, counted in the list shown (its app and search, any kind)
  const kindCount = useMemo(() => {
    const m = new Map<string, number>();
    const base = view === 'live' ? flows.live : flows.recent;
    for (const f of base) if (inApp(f) && flowMatches(f, q)) m.set(flowKind(f), (m.get(flowKind(f)) || 0) + 1);
    return m;
  }, [flows, view, app, program, q]); // eslint-disable-line react-hooks/exhaustive-deps
  const kindLabel = (k: FlowKind) => t(k === 'direct' ? 'flows.act.default' : k === 'denied' ? 'flows.act.deny' : `flows.act.${k}`);

  const empty = (flows.live.length || flows.recent.length) && (q || kinds.size < ALL_KINDS.length || app)
    ? t('app.noResults') : view === 'live' ? t('flows.empty.live') : t('flows.empty.ended');

  // console layout: the apps beside the page pick the app filter
  const console_ = useLayout() === 'console';
  // the arrow that opens an app's programs; its place is kept without one
  const arrow = (a: AppGroup) => hasParts(a) ? (
    <span role="button" tabIndex={-1} className={clsx('flow-app-more', openApps.has(a.key) && 'open')} aria-label={t('flows.programs')}
      aria-expanded={openApps.has(a.key)} data-testid="flow-app-more"
      onClick={(e) => { e.stopPropagation(); toggleOpen(a.key); }}><IconChevronRight size={13} /></span>
  ) : <span className="flow-app-more none" aria-hidden="true" />;
  const anyParts = apps.some(hasParts);
  const panel = (
    <AreaList title={t('flows.col.app')} count={apps.length}
      groups={[{ key: 'apps', items: [
        { key: '', label: t('flows.allApps'), lead: <>{anyParts && <span className="flow-app-more none" aria-hidden="true" />}<span className="flow-app-all" aria-hidden="true" /></>, meta: String(flows.live.length), active: !app, onClick: () => pick('') },
        ...apps.flatMap((a) => [
          { key: a.key, label: a.name, lead: <>{anyParts && arrow(a)}<AppIcon name={a.name} path={a.path} size={16} /></>, meta: String(a.live),
            active: app === a.key && !program, onClick: () => pick(app === a.key && !program ? '' : a.key) },
          ...(openApps.has(a.key) && hasParts(a) ? a.programs.map((p) => ({
            key: `${a.key}|${p.key}`, label: p.name, depth: 2.6, muted: true, meta: String(p.live),
            active: app === a.key && program === p.key, onClick: () => (program === p.key ? pick(a.key) : pick(a.key, p.key)),
          })) : []),
        ]),
      ] }, { key: 'kinds', label: t('flows.kinds'), items: ALL_KINDS.map((k) => ({
        key: k, label: kindLabel(k), lead: <input type="checkbox" checked={kinds.has(k)} readOnly tabIndex={-1} aria-hidden="true" />,
        meta: String(kindCount.get(k) || 0), muted: !kinds.has(k), onClick: () => toggleKind(k),
      })) }]} />
  );

  // the title bar's search filters this list as you type, and lists the
  // matching connections to open
  usePageSearch({
    page: 'connections', label: t('nav.connections'), query, setQuery,
    results: (s) => [...new Map([...flows.live, ...flows.recent].map((f) => [f.id, f] as const)).values()].filter((f) => flowMatches(f, s)).slice(0, 20).map((f) => ({
      key: String(f.id), label: f.host || f.dst, sub: [appName(f), f.host ? f.dst : '', egressOf(f).ip].filter(Boolean).join(' · '),
      icon: <AppIcon name={appName(f)} path={appPathOf(f)} size={16} />, run: () => detail.show(f),
    })),
  });
  // the page's own actions in the title bar: pause the list, close every connection
  usePageActions('connections', [
    { key: 'pause', icon: paused ? <IconPlay size={16} /> : <IconPause size={16} />, label: paused ? t('flows.resume') : t('flows.pause'),
      active: paused, onClick: togglePause, testId: 'flows-pause' },
    { key: 'close-all', icon: <IconTrash size={16} />, label: t('flows.closeAll'), danger: true, disabled: !flows.live.length,
      onClick: closeAll, testId: 'flows-close-all' },
  ]);
  // client layout: the apps on the left, like the settings' contents
  const appList = !console_ && (
    <nav className="flow-apps" data-testid="flow-apps">
      <div className="flow-apps-list">
        <button type="button" className={clsx('flow-app', !app && 'on')} onClick={() => pick('')}>
          {anyParts && <span className="flow-app-more none" aria-hidden="true" />}<span className="flow-app-all" aria-hidden="true" /><span className="flow-app-name">{t('flows.allApps')}</span>
          <span className="flow-app-count">{flows.live.length}</span>
        </button>
        {apps.map((a) => (
          <div key={a.key} className="flow-app-group" data-testid="flow-app">
            <button type="button" className={clsx('flow-app', app === a.key && !program && 'on')} onClick={() => pick(app === a.key && !program ? '' : a.key)} title={a.path}>
              {anyParts && arrow(a)}<AppIcon name={a.name} path={a.path} size={18} /><span className="flow-app-name">{a.name}</span>
              <span className="flow-app-count">{a.live}</span>
            </button>
            {hasParts(a) && (
              <div className={clsx('flow-programs', openApps.has(a.key) && 'open')} aria-hidden={!openApps.has(a.key)}><div>
                {a.programs.map((p) => (
                  <button type="button" key={p.key} tabIndex={openApps.has(a.key) ? 0 : -1} title={p.path}
                    className={clsx('flow-app flow-program', app === a.key && program === p.key && 'on')}
                    onClick={() => (program === p.key ? pick(a.key) : pick(a.key, p.key))}>
                    <span className="flow-app-name">{p.name}</span><span className="flow-app-count">{p.live}</span>
                  </button>
                ))}
              </div></div>
            )}
          </div>
        ))}
      </div>
      {/* the kinds, at the bottom, opened when wanted */}
      <div className={clsx('flow-kinds', kindsOpen && 'open')}>
        <button type="button" className="flow-kinds-head" onClick={() => setKindsOpen(!kindsOpen)} aria-expanded={kindsOpen} data-testid="flow-kinds-toggle">
          <IconChevronRight size={13} className="flow-kinds-chev" />{t('flows.kinds')}
          <span className="flow-app-count">{kinds.size}/{ALL_KINDS.length}</span>
        </button>
        <div className="flow-kinds-body" aria-hidden={!kindsOpen}><div>
          {ALL_KINDS.map((k) => (
            <label key={k} className="flow-kind" data-testid={`flow-kind-${k}`}>
              <input type="checkbox" checked={kinds.has(k)} tabIndex={kindsOpen ? 0 : -1} onChange={() => toggleKind(k)} />
              <span className="flow-app-name">{kindLabel(k)}</span>
              <span className="flow-app-count">{kindCount.get(k) || 0}</span>
            </label>
          ))}
        </div></div>
      </div>
    </nav>
  );
  return (
    <div className={clsx('hy-page flows-page', !console_ && 'with-apps')}>
      {panel}
      {appList}
      <Card
        noPadding
        title={
          <span className="flow-views" role="tablist">
            {(['live', 'ended'] as const).map((v) => (
              <button type="button" key={v} role="tab" aria-selected={view === v} className={clsx('flow-view', view === v && 'on')}
                onClick={() => setView(v)} data-testid={`flows-view-${v}`}>
                {t(v === 'live' ? 'flows.live' : 'flows.ended')}<span className="flow-view-count">{v === 'live' ? live.length : ended.length}</span>
              </button>
            ))}
            {paused && <Badge variant="orange">{t('flows.paused')}</Badge>}
          </span>
        }
        actions={
          <ResponsiveActions selectedCount={view === 'live' ? selected.length : 0} onClearSelection={selection.clear}>
            {selected.length > 0 && view === 'live' && (
              <Button size="sm" variant="danger" onClick={closeSelected} data-testid="flows-close">{t('app.close')}</Button>
            )}
          </ResponsiveActions>
        }
      >
        <Table
          id="flows"
          columns={columns}
          data={rows}
          rowKey={(f) => String(f.id)}
          selection={view === 'live' ? selection : undefined}
          emptyText={empty}
          onRowClick={(f, _i, origin) => detail.show(f, origin)}
        />
      </Card>
      <FlowDetail {...detail.modalProps} flow={current} now={now} />
    </div>
  );
}
