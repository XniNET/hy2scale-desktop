import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Badge, Button, Card, HoverCard, IconChevronRight, IconConditionSet, IconDownload, IconEllipsisVertical, IconFolderOpen, IconList, IconPlay, IconPlus, IconPolicySet, IconUpload,
  TreeCell, TreeTable, toast, useConfirm, useModalState, useSelection, type TreeColumn, type TreeNode,
} from '@hy2scale/ui';
import type { ConditionSet, PolicySet } from '@/api/policy';
import type { RuleGroup } from '@/api/policy';
import { isSaveCancelled, useConfig, useSaveConfig } from '@/hooks/useConfig';
import { ApiError, getGeoStatus } from '@/api';
import { useMayLeave } from '@/hooks/useLeaveGuard';
import SetModal, { SetPane } from '@/components/policy/SetModal';
import TestModal, { TestPane } from '@/components/policy/DirectModal';
import GroupModal from '@/components/policy/GroupModal';
import { RuleCards, type RuleCard } from '@/components/policy/RuleCards';
import { CaptureStrip } from '@/components/policy/CaptureStrip';
import { RefsBadge, RefsCell, refsList } from '@/components/policy/RefsLine';
import { EmptyGuide, GuideAction } from '@/components/guide/EmptyGuide';
import ResponsiveActions from '@/components/ResponsiveActions';
import { RulesArt } from '@/components/guide/art';
import { useRulesImportExport } from '@/components/policy/RulesImportExport';
import { setRefs, type SetKind } from '@/components/policy/shared';
import { currentGroup, groupsOf, issueText, keepPrimary, scopePolicy, scopeTarget, useRulesCheck, type Scope } from '@/components/policy/groups';
import { AreaList, useLayout } from '@/shell/area';
import { usePageActions } from '@/store/barActions';
import { useListView } from '@/store/listView';
import { usePageSearch } from '@/store/searchScope';

type AnySet = PolicySet | ConditionSet;
type SetRow = { type: 'set'; scope: Scope; kind: SetKind; set: AnySet; refs: ReturnType<typeof setRefs>; primary: boolean };
type GroupRow = { type: 'group'; group: RuleGroup; current: boolean };
type Row = SetRow | GroupRow;

const setKey = (r: { scope: Scope; kind: SetKind; set: { id: string } }) => `${r.scope}|${r.kind}:${r.set.id}`;
const rowKey = (r: Row) => (r.type === 'group' ? `group:${r.group.id}` : setKey(r));

/**
 * Rules: the policy sets (where connections go, or whether they may) and
 * condition sets (reusable true / false) of the default group, and the rule
 * groups, each with sets of its own. Every group has one primary policy
 * set; the rule mode uses one group, starting at its primary set.
 */
export default function RulesPage() {
  const { t } = useTranslation();
  const { data } = useConfig();
  const cfg = data?.config;
  const policy = cfg?.policy ?? null;
  const groups = useMemo(() => groupsOf(cfg), [cfg]);
  const using = currentGroup(cfg);
  // sets that cannot be used (too deep, a cycle, using one), per group
  const check = useRulesCheck();
  const activePolicy = scopePolicy(cfg, using);
  // country and network conditions need a GeoIP database (the client's store)
  const { data: geoStatus } = useQuery({ queryKey: ['geo-status'], queryFn: getGeoStatus, staleTime: 30_000 });
  const geo = !!geoStatus?.available;
  const edit = useModalState<{ kind: SetKind; set: AnySet | null; scope: Scope }>();
  const test = useModalState<Scope>();
  const groupEdit = useModalState<RuleGroup | null>();
  const io = useRulesImportExport(policy);
  // open groups (cards and table): remembered while the page is up
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set());
  const toggleGroup = (id: string) => setOpenGroups((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  // Other pages may open a policy set (state: { openSet: id }) of the group in use; taken once.
  const location = useLocation();
  const navigate = useNavigate();
  const openSet = (location.state as { openSet?: string } | null)?.openSet;
  useEffect(() => {
    if (!openSet || !data) return;
    const set = activePolicy?.policies?.find((s) => s.id === openSet);
    if (set) edit.show({ kind: 'policy', set, scope: using });
    navigate(location.pathname, { replace: true, state: null });
  }, [openSet, data]); // eslint-disable-line react-hooks/exhaustive-deps

  const setRows = (scope: Scope): SetRow[] => {
    const p = scopePolicy(cfg, scope);
    return [
      ...(p?.policies || []).map((set) => ({ type: 'set' as const, scope, kind: 'policy' as const, set, refs: setRefs(p, set.id), primary: p?.direct === set.id })),
      ...(p?.conditions || []).map((set) => ({ type: 'set' as const, scope, kind: 'condition' as const, set, refs: setRefs(p, set.id), primary: false })),
    ];
  };
  const rootRows = useMemo(() => setRows(''), [cfg]); // eslint-disable-line react-hooks/exhaustive-deps
  const groupRows: GroupRow[] = groups.map((group) => ({ type: 'group', group, current: using === group.id }));
  const allSetRows = useMemo(() => [...rootRows, ...groups.flatMap((g) => setRows(g.id))], [cfg]); // eslint-disable-line react-hooks/exhaustive-deps

  const [listMode, listAction] = useListView('rules');
  const tableView = listMode === 'table';
  // rows can be picked in the table view (cards have their own menu)
  const selection = useSelection(useMemo(() => (tableView ? [...groups.map((g) => `group:${g.id}`), ...allSetRows.map(setKey)] : []), [groups, allSetRows, tableView]));
  const picked = allSetRows.filter((r) => selection.selected.has(setKey(r)));
  const pickedGroups = groups.filter((g) => selection.selected.has(`group:${g.id}`));
  const pickedCount = picked.length + pickedGroups.length;
  const save = useSaveConfig({ checkCapture: true });
  const confirm = useConfirm();
  const fail = (e: unknown) => {
    if (!isSaveCancelled(e) && !(e instanceof ApiError && e.status === 409)) toast.error(String((e as Error)?.message || e));
  };
  const setPrimary = async (scope: Scope, id: string) => {
    try {
      await save((c) => { scopeTarget(c, scope).direct = id; });
      toast.success(t('policy.saved'));
    } catch (e) { fail(e); }
  };
  const useGroup = async (id: Scope) => {
    try {
      await save((c) => { c.capture = { ...(c.capture ?? {}), group: id || undefined }; });
      toast.success(t('policy.saved'));
    } catch (e) { fail(e); }
  };
  // deleting sets: refused while another set of their group still uses one
  // (being a group's primary set does not hold it: the next one takes over)
  // deleting groups (with their sets) and sets in one go; a set of a group
  // being deleted goes with it
  const removeRows = async (groupList: RuleGroup[], setList: SetRow[]) => {
    const goneGroups = new Set(groupList.map((g) => g.id));
    const list = setList.filter((r) => !r.scope || !goneGroups.has(r.scope));
    if (!list.length && !groupList.length) return;
    const ids = new Set(list.map((r) => `${r.scope}|${r.set.id}`));
    const blocking = list.flatMap((r) => r.refs.filter((f) => f.kind !== 'direct' && !ids.has(`${r.scope}|${f.id}`)))
      .filter((f, i, all) => all.findIndex((g) => g.kind === f.kind && g.id === f.id) === i);
    if (blocking.length) { toast.error(t('policy.inUse', { refs: refsList(blocking, t) })); return; }
    const count = list.length + groupList.length;
    const message = count > 1 ? t('policy.deleteManyConfirm', { count })
      : groupList.length ? t('policy.group.deleteConfirm', { name: groupList[0].name })
      : t('policy.deleteConfirm', { name: list[0].set.name });
    if (!await confirm({ title: t('app.delete'), message, danger: true, confirmText: t('app.delete'), cancelText: t('app.cancel') })) return;
    try {
      await save((c) => {
        for (const scope of new Set(list.map((r) => r.scope))) {
          if (!scope && !c.policy) continue;
          const p = scopeTarget(c, scope);
          const gone = (kind: SetKind, id: string) => list.some((r) => r.scope === scope && r.kind === kind && r.set.id === id);
          p.policies = (p.policies || []).filter((s) => !gone('policy', s.id));
          p.conditions = (p.conditions || []).filter((s) => !gone('condition', s.id));
          keepPrimary(p);
        }
        if (goneGroups.size) {
          if (c.policy) c.policy.groups = groupsOf(c).filter((x) => !goneGroups.has(x.id));
          // the rule mode goes back to the default group
          if (c.capture?.group && goneGroups.has(c.capture.group)) c.capture = { ...c.capture, group: undefined };
        }
      });
      selection.clear();
      toast.success(t('policy.deleted'));
    } catch (e) { fail(e); }
  };
  const removeSets = (list: SetRow[]) => removeRows([], list);
  const removeGroup = (g: RuleGroup) => removeRows([g], []);

  const menu = (content: (close: () => void) => ReactNode, testId: string) => (
    <HoverCard menu className="mbr-menu-card" content={(close) => <div className="mbr-menu">{content(close)}</div>}>
      <button type="button" className="mbr-card-more" aria-label={t('net.actions')} data-testid={testId}><IconEllipsisVertical size={15} /></button>
    </HoverCard>
  );
  const row = (label: string, go: (e: MouseEvent) => void, close: () => void, testId: string, danger?: boolean) => (
    <button type="button" className={danger ? 'mbr-menu-row danger' : 'mbr-menu-row'} data-testid={testId} onClick={(e) => { close(); go(e); }}>{label}</button>
  );
  const setMenu = (r: SetRow) => menu((close) => <>
    {row(t('app.edit'), (e) => edit.show({ kind: r.kind, set: r.set, scope: r.scope }, e), close, 'set-menu-edit')}
    {r.kind === 'policy' && !r.primary && row(t('policy.setDirect'), () => setPrimary(r.scope, r.set.id), close, 'set-menu-direct')}
    <div className="mbr-menu-sep" />
    {row(t('app.delete'), () => removeSets([r]), close, 'set-menu-delete', true)}
  </>, 'set-menu');
  const groupMenu = (g: GroupRow) => menu((close) => <>
    {!g.current && row(t('policy.group.use'), () => useGroup(g.group.id), close, 'group-menu-use')}
    {row(t('policy.newPolicy'), (e) => edit.show({ kind: 'policy', set: null, scope: g.group.id }, e), close, 'group-menu-new-policy')}
    {row(t('policy.newCondition'), (e) => edit.show({ kind: 'condition', set: null, scope: g.group.id }, e), close, 'group-menu-new-condition')}
    {row(t('policy.test'), (e) => test.show(g.group.id, e), close, 'group-menu-test')}
    {row(t('policy.group.rename'), (e) => groupEdit.show(g.group, e), close, 'group-menu-rename')}
    <div className="mbr-menu-sep" />
    {row(t('app.delete'), () => removeGroup(g.group), close, 'group-menu-delete', true)}
  </>, 'group-menu');

  // a row's name and marks
  const setIcon = (kind: SetKind, size = 14) => (kind === 'policy'
    ? <IconPolicySet size={size} className="pset-icon policy" title={t('policy.kindPolicy')} />
    : <IconConditionSet size={size} className="pset-icon condition" title={t('policy.kindCondition')} />);
  const issueOf = (r: SetRow) => (r.kind === 'policy' ? check[r.scope]?.policies : check[r.scope]?.conditions)?.[r.set.id];
  const setName = (r: SetRow) => (
    <span className="pset-name">
      {setIcon(r.kind)}
      <strong>{r.set.name}</strong>
      {r.primary && <Badge variant="blue">{t('policy.directEntryBadge')}</Badge>}
      {issueOf(r) && (
        <span title={issueText(t, issueOf(r)!, scopePolicy(cfg, r.scope))} data-testid="set-unusable">
          <Badge variant="red">{t('policy.unusable.badge')}</Badge>
        </span>
      )}
    </span>
  );
  const groupName = (g: GroupRow) => (
    <span className="pset-name">
      <IconFolderOpen size={14} className="rule-group-icon" />
      <strong>{g.group.name}</strong>
      {g.current && <Badge variant={check[g.group.id]?.unusable ? 'red' : 'green'}>{t('policy.group.current')}</Badge>}
      {check[g.group.id]?.unusable && (
        <span title={t('policy.unusable.group')} data-testid="group-unusable"><Badge variant="red">{t('policy.unusable.badge')}</Badge></span>
      )}
    </span>
  );
  const kindBadge = (r: Row) => r.type === 'group'
    ? <Badge variant="muted">{t('policy.group.kind')}</Badge>
    : <Badge variant={r.kind === 'policy' ? 'green' : 'muted'}>{t(r.kind === 'policy' ? 'policy.kindPolicy' : 'policy.kindCondition')}</Badge>;
  const primaryOf = (g: RuleGroup) => g.policies?.find((p) => p.id === g.direct)?.name;
  const groupCount = (g: RuleGroup) => (g.policies?.length ?? 0) + (g.conditions?.length ?? 0);

  // ------------------------------------------------------------- table view
  type T = Row;
  const cols: TreeColumn<T>[] = [
    {
      key: 'name', title: t('policy.name'), sortValue: (r) => (r.type === 'group' ? r.group.name : r.set.name),
      render: (r, meta) => (
        <TreeCell meta={meta}>
          {r.type === 'group' ? (
            <button type="button" className="hy-tree-toggle" aria-label={t(openGroups.has(r.group.id) ? 'app.collapse' : 'app.expand')}
              onClick={(e) => { e.stopPropagation(); toggleGroup(r.group.id); }}>
              <IconChevronRight size={18} strokeWidth={2.5} className={openGroups.has(r.group.id) ? 'rot-90' : undefined} />
            </button>
          ) : <span className="hy-tree-toggle pset-toggle-room" aria-hidden="true" />}
          {r.type === 'group' ? groupName(r) : setName(r)}
        </TreeCell>
      ),
    },
    { key: 'kind', title: t('policy.setKind'), sortValue: (r) => (r.type === 'group' ? '0' : r.kind), render: kindBadge },
    {
      key: 'rules', title: t('policy.rules'), sortValue: (r) => (r.type === 'group' ? groupCount(r.group) : r.set.rules.length),
      render: (r) => (r.type === 'group' ? t('policy.group.setCount', { count: groupCount(r.group) }) : r.set.rules.length),
    },
    {
      key: 'refs', title: t('policy.usedBy'),
      render: (r) => (r.type === 'group' ? <span className="text-muted">{primaryOf(r.group) ? `${t('policy.directEntryBadge')} · ${primaryOf(r.group)}` : '—'}</span> : <RefsCell refs={r.refs} />),
    },
    { key: 'actions', title: '', className: 'col-actions', render: (r) => (r.type === 'group' ? groupMenu(r) : setMenu(r)) },
  ];
  const nodes: TreeNode<T>[] = [
    ...groupRows.map((g) => ({
      key: rowKey(g), data: g as T, expanded: openGroups.has(g.group.id),
      children: setRows(g.group.id).map((r) => ({ key: setKey(r), data: r as T })),
    })),
    ...rootRows.map((r) => ({ key: setKey(r), data: r as T })),
  ];

  // -------------------------------------------------------------- card view
  const setCard = (r: SetRow): RuleCard => ({
    key: setKey(r), outline: r.scope || undefined, className: [r.scope && 'in-group', issueOf(r) && 'unusable'].filter(Boolean).join(' ') || undefined,
    title: setName(r),
    fields: [
      { key: 'rules', label: t('policy.rules'), value: r.set.rules.length },
      { key: 'refs', label: t('policy.usedBy'), value: <RefsCell refs={r.refs} /> },
    ],
    end: setMenu(r),
    onClick: (o) => edit.show({ kind: r.kind, set: r.set, scope: r.scope }, o),
    testId: `set-card-${r.set.id}`,
  });
  const cards: RuleCard[] = [
    ...groupRows.flatMap((g) => {
      const open = openGroups.has(g.group.id);
      const own: RuleCard = {
        key: rowKey(g), outline: open ? g.group.id : undefined, className: open ? 'rule-group-card open' : 'rule-group-card',
        title: groupName(g),
        fields: [
          { key: 'rules', label: t('policy.sets'), value: groupCount(g.group) },
          { key: 'primary', label: t('policy.directEntryBadge'), value: primaryOf(g.group) ?? '—' },
        ],
        end: groupMenu(g),
        onClick: () => toggleGroup(g.group.id),
        testId: `group-card-${g.group.id}`,
      };
      if (!open) return [own];
      const inner = setRows(g.group.id).map(setCard);
      // an empty group offers its first set
      if (!inner.length) {
        inner.push({
          key: `${g.group.id}|new`, outline: g.group.id, className: 'in-group rule-group-new',
          title: <span className="pset-name"><IconPlus size={14} /><strong>{t('policy.newPolicy')}</strong></span>, fields: [],
          onClick: (o) => edit.show({ kind: 'policy', set: null, scope: g.group.id }, o), testId: `group-new-${g.group.id}`,
        });
      }
      return [own, ...inner];
    }),
    ...rootRows.map(setCard),
  ];
  const openList = [...openGroups].filter((id) => groups.some((g) => g.id === id));

  const newPolicy = (e: MouseEvent) => edit.show({ kind: 'policy', set: null, scope: '' }, e);
  const openFromStrip = (set: PolicySet, e: MouseEvent) => edit.show({ kind: 'policy', set, scope: using }, e);

  // console layout: the primary set and the sets are the panel's list, the
  // page edits the one picked (the primary set first)
  const console_ = useLayout() === 'console';
  type Pick = { kind: 'direct' } | { kind: SetKind; id: string | null; scope: Scope };
  const [pick, setPick] = useState<Pick>({ kind: 'direct' });
  // another one picked: unsaved edits are asked about first
  const mayLeave = useMayLeave();
  const choose = (next: typeof pick) => {
    if (JSON.stringify(next) === JSON.stringify(pick)) return;
    void mayLeave().then((ok) => { if (ok) setPick(next); });
  };
  const pickedPolicy = pick.kind === 'direct' ? null : scopePolicy(cfg, pick.scope);
  const pickedSet = pick.kind === 'direct' || !pick.id ? null
    : ((pick.kind === 'policy' ? pickedPolicy?.policies : pickedPolicy?.conditions) || []).find((x) => x.id === pick.id) ?? null;
  useEffect(() => { // a deleted set falls back to the primary set
    if (pick.kind !== 'direct' && pick.id && data && !pickedSet) setPick({ kind: 'direct' });
  }, [pick, pickedSet, data]);
  const isPicked = (scope: Scope, kind: SetKind, id: string) => pick.kind === kind && pick.scope === scope && pick.id === id;
  const setItem = (scope: Scope, kind: SetKind) => (set: AnySet) => ({
    key: `${scope}|${set.id}`,
    label: set.name,
    lead: setIcon(kind),
    muted: !!(kind === 'policy' ? check[scope]?.policies : check[scope]?.conditions)?.[set.id],
    meta: <span className="pset-dirmeta"><RefsBadge refs={setRefs(scopePolicy(cfg, scope), set.id)} />
      <span className="pset-rulecount" title={t('policy.rules')}><IconList size={11} />{set.rules.length}</span></span>,
    active: isPicked(scope, kind, set.id),
    onClick: () => choose({ kind, id: set.id, scope }),
  });
  // the title bar's search finds rule sets and groups
  usePageSearch({
    page: 'rules', label: t('nav.rules'),
    results: (s) => [
      ...groups.filter((g) => !s || g.name.toLowerCase().includes(s)).map((g) => ({
        key: `group:${g.id}`, label: g.name, sub: t('policy.group.kind'), icon: <IconFolderOpen size={14} />,
        run: () => setOpenGroups((o) => new Set(o).add(g.id)),
      })),
      ...allSetRows.filter((r) => !s || r.set.name.toLowerCase().includes(s)).map((r) => ({
        key: setKey(r), label: r.set.name,
        sub: [r.scope ? groups.find((g) => g.id === r.scope)?.name : '', t(r.kind === 'policy' ? 'policy.kindPolicy' : 'policy.kindCondition')].filter(Boolean).join(' · '),
        icon: setIcon(r.kind),
        run: () => (console_ ? choose({ kind: r.kind, id: r.set.id, scope: r.scope }) : edit.show({ kind: r.kind, set: r.set, scope: r.scope })),
      })),
    ].slice(0, 30),
  });
  usePageActions('rules', [
    { key: 'new', icon: <IconPlus size={16} />, label: t('policy.newPolicy'), testId: 'rules-new-policy',
      onClick: (e) => (console_ ? choose({ kind: 'policy', id: null, scope: '' }) : newPolicy(e)),
      items: [
        { key: 'condition', icon: <IconConditionSet size={14} />, label: t('policy.newCondition'), testId: 'rules-new-condition',
          onClick: (e) => (console_ ? choose({ kind: 'condition', id: null, scope: '' }) : edit.show({ kind: 'condition', set: null, scope: '' }, e)) },
        { key: 'group', icon: <IconFolderOpen size={14} />, label: t('policy.group.new'), testId: 'rules-new-group', onClick: (e) => groupEdit.show(null, e) },
      ] },
    // the default group's test (a group's own is in its menu)
    { key: 'test', icon: <IconPlay size={16} />, label: t('policy.test'), testId: 'rules-test',
      onClick: (e) => (console_ ? choose({ kind: 'direct' }) : test.show('', e)) },
    // import and export, each its own action
    ...io.actions.map((x) => ({ key: x.key, icon: x.key === 'import' ? <IconUpload size={16} /> : <IconDownload size={16} />, label: String(x.label),
      testId: x.testId, onClick: (e: MouseEvent<HTMLElement>) => x.onClick(e as MouseEvent<HTMLButtonElement>) })),
    listAction,
  ]);
  // the directory by rule group: the default group first, then the others,
  // each with its policy and condition sets (the page's actions above them)
  const groupTools = (scope: Scope) => (
    <button type="button" className="wb-icon" title={t('policy.newPolicy')} onClick={() => choose({ kind: 'policy', id: null, scope })}><IconPlus size={14} /></button>
  );
  const groupLabel = (name: string, scope: Scope) => [name, using === scope && t('policy.group.current'), check[scope]?.unusable && t('policy.unusable.badge')].filter(Boolean).join(' · ');
  const panel = (
    <AreaList page title={t('nav.rules')}
      groups={[
        { key: 'group:', label: groupLabel(t('policy.group.default'), ''), tools: groupTools(''),
          items: [...(policy?.policies || []).map(setItem('', 'policy')), ...(policy?.conditions || []).map(setItem('', 'condition'))] },
        ...groups.map((g) => ({
          key: `group:${g.id}`, label: groupLabel(g.name, g.id), tools: <>{groupTools(g.id)}{groupMenu({ type: 'group', group: g, current: using === g.id })}</>,
          items: [...(g.policies || []).map(setItem(g.id, 'policy')), ...(g.conditions || []).map(setItem(g.id, 'condition'))],
        })),
      ]} />
  );

  const modals = <>
    <SetModal {...edit.modalProps} kind={edit.data?.kind ?? 'policy'} editing={edit.data?.set ?? null}
      scope={edit.data?.scope ?? ''} policy={scopePolicy(cfg, edit.data?.scope ?? '')} geo={geo} />
    <TestModal {...test.modalProps} scope={test.data ?? ''} policy={scopePolicy(cfg, test.data ?? '')}
      groupName={test.data ? groups.find((g) => g.id === test.data)?.name : undefined} />
    <GroupModal {...groupEdit.modalProps} editing={groupEdit.data ?? null}
      onDone={(id) => { if (!groupEdit.data) setOpenGroups((o) => new Set(o).add(id)); }} />
    {io.modal}
  </>;

  if (console_) {
    return (
      <div className="hy-page rules-page" data-testid="rules-page">
        {panel}
        <CaptureStrip policy={activePolicy} onOpen={(set) => choose({ kind: 'policy', id: set.id, scope: using })} />
        {pick.kind === 'direct'
          ? <TestPane policy={scopePolicy(cfg, '')} />
          : <SetPane key={`${pick.scope}|${pick.kind}:${pick.id ?? 'new'}`} kind={pick.kind} editing={pickedSet} scope={pick.scope}
              policy={pickedPolicy} geo={geo} onDone={(id) => setPick(id ? { kind: pick.kind, id, scope: pick.scope } : { kind: 'direct' })} />}
        {modals}
      </div>
    );
  }

  const empty = !rootRows.length && !groups.length;
  return (
    <div className="hy-page rules-page" data-testid="rules-page">
      <CaptureStrip policy={activePolicy} onOpen={openFromStrip} />
      {data && empty ? (
        <EmptyGuide art={<RulesArt />} title={t('guide.rules.title')} text={t('guide.rules.text')} testId="rules-empty"
          actions={<>
            <GuideAction primary icon={IconPolicySet} label={t('policy.newPolicy')} onClick={newPolicy} testId="guide-new-policy" />
            <GuideAction icon={IconConditionSet} label={t('policy.newCondition')} onClick={(e) => edit.show({ kind: 'condition', set: null, scope: '' }, e)} testId="guide-new-condition" />
            {io.actions.filter((x) => x.key === 'import').map((x) => (
              <GuideAction key={x.key} icon={IconUpload} label={t('policy.io.import')} onClick={(e) => x.onClick?.(e)} testId="guide-import-rules" />
            ))}
          </>} />
      ) : (
        <>
        <ResponsiveActions selectedCount={selection.count} onClearSelection={selection.clear}>
          {/* one picked: its own actions; several (sets and groups mixed): delete */}
          {pickedCount === 1 && picked.length === 1 && picked[0].kind === 'policy' && !picked[0].primary && (
            <Button size="sm" data-testid="sel-direct" onClick={() => setPrimary(picked[0].scope, picked[0].set.id)}>{t('policy.setDirect')}</Button>
          )}
          {pickedCount === 1 && pickedGroups.length === 1 && using !== pickedGroups[0].id && (
            <Button size="sm" data-testid="sel-use" onClick={() => useGroup(pickedGroups[0].id)}>{t('policy.group.use')}</Button>
          )}
          <Button size="sm" variant="danger" data-testid="sel-delete" onClick={() => removeRows(pickedGroups, picked)}>{t('app.bulkDelete')}</Button>
          {pickedCount === 1 && picked.length === 1 && (
            <Button size="sm" variant="success" data-testid="sel-edit" onClick={(e) => edit.show({ kind: picked[0].kind, set: picked[0].set, scope: picked[0].scope }, e)}>{t('app.edit')}</Button>
          )}
          {pickedCount === 1 && pickedGroups.length === 1 && (
            <Button size="sm" variant="success" data-testid="sel-rename" onClick={(e) => groupEdit.show(pickedGroups[0], e)}>{t('app.rename')}</Button>
          )}
        </ResponsiveActions>
        <Card title={t('policy.sets')} count={rootRows.length + groups.length} noPadding>
          {tableView ? (
            <TreeTable id="policy.sets" columns={cols} nodes={nodes} selection={selection}
              emptyText={t('policy.noSets')}
              onRowClick={(n, _m, o) => (n.data.type === 'group' ? toggleGroup(n.data.group.id) : edit.show({ kind: n.data.kind, set: n.data.set, scope: n.data.scope }, o))} />
          ) : (
            <RuleCards cards={cards} open={openList} />
          )}
        </Card>
        </>
      )}
      {modals}
    </div>
  );
}
