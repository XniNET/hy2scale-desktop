import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Badge, Card, IconDownload, IconLayers, IconPlus, IconRoute, IconSplit, IconUpload, Table,
  useModalState, type Column, IconFilter,
} from '@hy2scale/ui';
import type { ConditionSet, PolicySet } from '@/api/policy';
import { useConfig } from '@/hooks/useConfig';
import { getGeoStatus } from '@/api';
import SetModal, { SetPane } from '@/components/policy/SetModal';
import DirectModal, { DirectPane } from '@/components/policy/DirectModal';
import { CaptureStrip } from '@/components/policy/CaptureStrip';
import { RefsBadge, RefsCell } from '@/components/policy/RefsLine';
import { EmptyGuide, GuideAction } from '@/components/guide/EmptyGuide';
import { RulesArt } from '@/components/guide/art';
import { useRulesImportExport } from '@/components/policy/RulesImportExport';
import { setRefs, type SetKind } from '@/components/policy/shared';
import { AreaList, useLayout } from '@/shell/area';
import { usePageActions } from '@/store/barActions';
import { useListView } from '@/store/listView';
import { usePageSearch } from '@/store/searchScope';

/**
 * Rules: one list of policy sets (where connections go, or whether they
 * may) and condition sets (reusable true / false), the direct entry (the
 * policy set flows start at) and what the system captures because of them.
 */
export default function RulesPage() {
  const { t } = useTranslation();
  const { data } = useConfig();
  const cfg = data?.config;
  const policy = cfg?.policy ?? null;
  // country and network conditions need a GeoIP database (the client's store)
  const { data: geoStatus } = useQuery({ queryKey: ['geo-status'], queryFn: getGeoStatus, staleTime: 30_000 });
  const geo = !!geoStatus?.available;
  const edit = useModalState<{ kind: SetKind; set: PolicySet | ConditionSet | null }>();
  const direct = useModalState();
  const io = useRulesImportExport(policy);

  // Other pages may open a policy set (state: { openSet: id }); taken once.
  const location = useLocation();
  const navigate = useNavigate();
  const openSet = (location.state as { openSet?: string } | null)?.openSet;
  useEffect(() => {
    if (!openSet || !data) return;
    const set = policy?.policies?.find((s) => s.id === openSet);
    if (set) edit.show({ kind: 'policy', set });
    navigate(location.pathname, { replace: true, state: null });
  }, [openSet, data]); // eslint-disable-line react-hooks/exhaustive-deps

  type Row = { kind: SetKind; set: PolicySet | ConditionSet; refs: ReturnType<typeof setRefs> };
  const rows: Row[] = useMemo(() => [
    ...(policy?.policies || []).map((set) => ({ kind: 'policy' as const, set, refs: setRefs(policy, set.id) })),
    ...(policy?.conditions || []).map((set) => ({ kind: 'condition' as const, set, refs: setRefs(policy, set.id) })),
  ], [policy]);

  const cols: Column<Row>[] = [
    {
      key: 'name', title: t('policy.name'), sortValue: (r) => r.set.name,
      render: (r) => (
        <span className="pset-name">
          <strong>{r.set.name}</strong>
          {policy?.direct === r.set.id && <Badge variant="blue">{t('policy.directEntryBadge')}</Badge>}
        </span>
      ),
    },
    {
      key: 'kind', title: t('policy.setKind'), sortValue: (r) => r.kind,
      render: (r) => <Badge variant={r.kind === 'policy' ? 'green' : 'muted'}>{t(r.kind === 'policy' ? 'policy.kindPolicy' : 'policy.kindCondition')}</Badge>,
    },
    { key: 'rules', title: t('policy.rules'), sortValue: (r) => r.set.rules.length, render: (r) => r.set.rules.length },
    { key: 'refs', title: t('policy.usedBy'), render: (r) => <RefsCell refs={r.refs} /> },
  ];

  const newPolicy = (e: MouseEvent) => edit.show({ kind: 'policy', set: null }, e);
  const directName = policy?.policies?.find((p) => p.id === policy.direct)?.name;
  const openFromStrip = (set: PolicySet, e: MouseEvent) => edit.show({ kind: 'policy', set }, e);

  // console layout: direct entry and the sets are the panel's list, the
  // page edits the one picked (direct entry first)
  const console_ = useLayout() === 'console';
  type Pick = { kind: 'direct' } | { kind: SetKind; id: string | null };
  const [pick, setPick] = useState<Pick>({ kind: 'direct' });
  const pickedSet = pick.kind === 'direct' || !pick.id ? null
    : ((pick.kind === 'policy' ? policy?.policies : policy?.conditions) || []).find((x) => x.id === pick.id) ?? null;
  useEffect(() => { // a deleted set falls back to direct entry
    if (pick.kind !== 'direct' && pick.id && data && !pickedSet) setPick({ kind: 'direct' });
  }, [pick, pickedSet, data]);
  const isPicked = (kind: SetKind, id: string) => pick.kind === kind && 'id' in pick && pick.id === id;
  const setItem = (kind: SetKind) => (set: PolicySet | ConditionSet) => ({
    key: set.id,
    label: set.name,
    lead: kind === 'policy' ? <IconSplit size={14} /> : <IconLayers size={14} />,
    meta: <span className="pset-dirmeta"><RefsBadge refs={setRefs(policy, set.id)} />{set.rules.length}</span>,
    active: isPicked(kind, set.id),
    onClick: () => setPick({ kind, id: set.id }),
  });
  // the page's own actions in the title bar: new set (a condition set,
  // import and export on hover), test, and the direct entry
  const menuRow = (key: string, label: string, Icon: typeof IconPlus, go: (e: MouseEvent<HTMLElement>) => void, close: () => void, testId?: string) => (
    <button key={key} type="button" className="mbr-menu-row" data-testid={testId} onClick={(e) => { close(); go(e); }}><Icon size={14} /><span>{label}</span></button>
  );
  const [listMode, listAction] = useListView('rules');
  // the title bar's search finds rule sets
  usePageSearch({
    page: 'rules', label: t('nav.rules'),
    results: (s) => [
      ...(policy?.policies || []).map((set) => ({ kind: 'policy' as const, set })),
      ...(policy?.conditions || []).map((set) => ({ kind: 'condition' as const, set })),
    ].filter(({ set }) => !s || set.name.toLowerCase().includes(s)).slice(0, 30).map(({ kind, set }) => ({
      key: `${kind}:${set.id}`, label: set.name, sub: t(kind === 'policy' ? 'policy.kindPolicy' : 'policy.kindCondition'),
      icon: kind === 'policy' ? <IconSplit size={14} /> : <IconLayers size={14} />,
      run: () => (console_ ? setPick({ kind, id: set.id }) : edit.show({ kind, set })),
    })),
  });
  usePageActions('rules', [
    { key: 'new', icon: <IconPlus size={16} />, label: t('policy.newPolicy'), testId: 'rules-new-policy',
      onClick: (e) => (console_ ? setPick({ kind: 'policy', id: null }) : newPolicy(e)),
      menu: (close) => <>
        {menuRow('condition', t('policy.newCondition'), IconLayers,
          (e) => (console_ ? setPick({ kind: 'condition', id: null }) : edit.show({ kind: 'condition', set: null }, e)), close, 'rules-new-condition')}
        {io.actions.map((x) => menuRow(x.key, String(x.label), x.key === 'import' ? IconUpload : IconDownload, (e) => x.onClick(e as MouseEvent<HTMLButtonElement>), close, x.testId))}
      </> },
    !console_ && { key: 'direct', icon: <IconRoute size={16} />, label: `${t('policy.directEntry')} · ${directName ?? t('policy.directNone')}`,
      testId: 'rules-direct', disabled: !policy?.policies?.length, onClick: (e) => direct.show(undefined, e) },
    listAction,
  ]);
  const panel = (
    <AreaList page title={t('nav.rules')}
      groups={[
        { key: 'entry', items: [{
          key: 'direct', label: t('policy.directEntry'), lead: <IconRoute size={14} />,
          meta: directName ?? t('policy.directNone'), active: pick.kind === 'direct', onClick: () => setPick({ kind: 'direct' }),
        }] },
        { key: 'policy', label: t('policy.kindPolicy'), items: (policy?.policies || []).map(setItem('policy')),
          tools: <button type="button" className="wb-icon" title={t('policy.newPolicy')} onClick={() => setPick({ kind: 'policy', id: null })}><IconPlus size={14} /></button> },
        { key: 'condition', label: t('policy.kindCondition'), items: (policy?.conditions || []).map(setItem('condition')),
          tools: <button type="button" className="wb-icon" title={t('policy.newCondition')} onClick={() => setPick({ kind: 'condition', id: null })}><IconPlus size={14} /></button> },
      ]} />
  );

  if (console_) {
    return (
      <div className="hy-page rules-page" data-testid="rules-page">
        {panel}
        <CaptureStrip policy={policy} onOpen={(set) => setPick({ kind: 'policy', id: set.id })} />
        {pick.kind === 'direct'
          ? <DirectPane policy={policy} />
          : <SetPane key={`${pick.kind}:${pick.id ?? 'new'}`} kind={pick.kind} editing={pickedSet} policy={policy} geo={geo}
              onDone={(id) => setPick(id ? { kind: pick.kind, id } : { kind: 'direct' })} />}
        {io.modal}
      </div>
    );
  }

  return (
    <div className="hy-page rules-page" data-testid="rules-page">
      <CaptureStrip policy={policy} onOpen={openFromStrip} />
      {data && !rows.length ? (
        <EmptyGuide art={<RulesArt />} title={t('guide.rules.title')} text={t('guide.rules.text')} testId="rules-empty"
          actions={<>
            <GuideAction primary icon={IconRoute} label={t('policy.newPolicy')} onClick={newPolicy} testId="guide-new-policy" />
            <GuideAction icon={IconFilter} label={t('policy.newCondition')} onClick={(e) => edit.show({ kind: 'condition', set: null }, e)} testId="guide-new-condition" />
            {io.actions.filter((x) => x.key === 'import').map((x) => (
              <GuideAction key={x.key} icon={IconUpload} label={t('policy.io.import')} onClick={(e) => x.onClick?.(e)} testId="guide-import-rules" />
            ))}
          </>} />
      ) : (
        <Card title={t('policy.sets')} count={rows.length} noPadding>
          <Table id="policy.sets" columns={cols} data={rows} rowKey={(r) => r.set.id} view={listMode}
            emptyText={t('policy.noSets')}
            onRowClick={(r, _i, o) => edit.show({ kind: r.kind, set: r.set }, o)} />
        </Card>
      )}
      <SetModal {...edit.modalProps} kind={edit.data?.kind ?? 'policy'} editing={edit.data?.set ?? null} policy={policy} geo={geo} />
      <DirectModal {...direct.modalProps} policy={policy} />
      {io.modal}
    </div>
  );
}
