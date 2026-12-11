import { useEffect, useMemo, useState, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Badge, Button, Card, ExpandButton, IconDownload, IconLayers, IconPlay, IconPlus, IconRoute, IconSplit, IconUpload, Table,
  useModalState, type Column,
} from '@hy2scale/ui';
import type { ConditionSet, PolicySet } from '@/api/policy';
import { useConfig } from '@/hooks/useConfig';
import SetModal, { SetPane } from '@/components/policy/SetModal';
import DirectModal, { DirectPane } from '@/components/policy/DirectModal';
import TestModal from '@/components/policy/TestModal';
import { CaptureStrip } from '@/components/policy/CaptureStrip';
import { refsText } from '@/components/policy/RefsLine';
import { useRulesImportExport } from '@/components/policy/RulesImportExport';
import { setRefs, type SetKind } from '@/components/policy/shared';
import { AreaList, useLayout } from '@/shell/area';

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
  const geo = (cfg?.geoip || []).some((p) => p.trim());
  const edit = useModalState<{ kind: SetKind; set: PolicySet | ConditionSet | null }>();
  const direct = useModalState();
  const test = useModalState();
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
    { key: 'refs', title: t('policy.usedBy'), render: (r) => <span className="muted">{refsText(r.refs, t)}</span> },
  ];

  const newPolicy = (e: MouseEvent) => edit.show({ kind: 'policy', set: null }, e);
  const newButton = (
    <ExpandButton variant="primary" label={`+ ${t('policy.newPolicy')}`} moreLabel={t('app.moreActions')}
      testId="rules-new-policy"
      onClick={newPolicy}
      actions={[{ key: 'condition', label: t('policy.newCondition'), testId: 'rules-new-condition',
        onClick: (e) => edit.show({ kind: 'condition', set: null }, e) }, ...io.actions]} />
  );
  const directName = policy?.policies?.find((p) => p.id === policy.direct)?.name;
  const buttons = (
    <div className="button-row">
      <Button onClick={(e) => direct.show(undefined, e)} disabled={!policy?.policies?.length}
        title={directName ?? t('policy.directNone')} data-testid="rules-direct">
        {t('policy.directEntry')}
      </Button>
      <Button onClick={(e) => test.show(undefined, e)} data-testid="rules-test">{t('policy.test')}</Button>
      {newButton}
    </div>
  );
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
    meta: String(set.rules.length),
    active: isPicked(kind, set.id),
    onClick: () => setPick({ kind, id: set.id }),
  });
  const io0 = io.actions.find((a) => a.key === 'import');
  const io1 = io.actions.find((a) => a.key === 'export');
  const panel = (
    <AreaList title={t('nav.rules')}
      tools={<>
        <button type="button" className="wb-icon" title={t('policy.test')} onClick={(e) => test.show(undefined, e)}><IconPlay size={15} /></button>
        {io0 && <button type="button" className="wb-icon" title={String(io0.label)} onClick={(e) => io0.onClick(e)}><IconUpload size={15} /></button>}
        {io1 && <button type="button" className="wb-icon" title={String(io1.label)} onClick={(e) => io1.onClick(e)}><IconDownload size={15} /></button>}
      </>}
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
        <TestModal {...test.modalProps} policy={policy} />
        {io.modal}
      </div>
    );
  }

  return (
    <div className="hy-page rules-page" data-testid="rules-page">
      <CaptureStrip policy={policy} onOpen={openFromStrip} />
      {data && !policy ? (
        <Card title={t('policy.sets')}>
          <div className="pempty" data-testid="rules-empty">
            <div className="pempty-title">{t('policy.noRules')}</div>
            {newButton}
          </div>
        </Card>
      ) : (
        <Card title={t('policy.sets')} count={rows.length} noPadding actions={buttons}>
          <Table id="policy.sets" columns={cols} data={rows} rowKey={(r) => r.set.id}
            emptyText={t('policy.noSets')}
            onRowClick={(r, _i, o) => edit.show({ kind: r.kind, set: r.set }, o)} />
        </Card>
      )}
      <SetModal {...edit.modalProps} kind={edit.data?.kind ?? 'policy'} editing={edit.data?.set ?? null} policy={policy} geo={geo} />
      <DirectModal {...direct.modalProps} policy={policy} />
      <TestModal {...test.modalProps} policy={policy} />
      {io.modal}
    </div>
  );
}
