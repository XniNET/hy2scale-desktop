import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Badge, Button, Card, DetailGrid, IconKey, IconPlus, Modal, SegmentedControl, Table, Toggle, readStored, writeStored,
  type Column,
} from '@hy2scale/ui';
import { getPendingAdmissions, resolveAdmission, type ClientMember, type ClientMembershipEvent, type ClientNetwork, type PendingAdmission } from '@/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNetworks } from '@/hooks/useNetworks';
import { useCaptureMode } from '@/shell/captureMode';
import { AreaList, Dot, useLayout, type AreaItem } from '@/shell/area';
import {
  DERPModal, EditModal, ExitModal, MemberPath, NetworkTitle, NetworkTools, RoleBadge, can, canRemove, exitSummary, memberFields, onlineCount, others,
  useNetworkActions, type NetworkActions,
} from '@/components/network/parts';
import MemberMap from '@/components/network/MemberMap';
import ResponsiveActions from '@/components/ResponsiveActions';

type View = 'list' | 'map';
const VIEW_KEY = 'hy-view:members';

/**
 * Client networks and their members, apart from the gateways' node trees:
 * members join by invitation, each with an
 * address in the network's ranges. The tabs layout lists the networks
 * above the one shown; the console layout lists them in its panel.
 */
export default function MembersPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const console_ = useLayout() === 'console';
  const { data: nets = [], isLoading } = useNetworks();
  const asked = location.state as { net?: string; member?: string } | null;
  const [pick, setPick] = useState<string | null>(asked?.net ?? null);
  const [member, setMember] = useState<string | null>(asked?.member ?? null);
  useEffect(() => {
    if (asked?.net) { setPick(asked.net); setMember(asked.member ?? null); }
  }, [asked?.net, asked?.member]);
  const n = nets.find((x) => x.id === pick) ?? nets[0] ?? null;
  const choose = (id: string, device: string | null = null) => { setPick(id); setMember(device); };
  const a = useNetworkActions(choose);

  const addButtons = (
    <>
      <Button size="sm" onClick={a.join}>{t('net.join')}</Button>
      <Button size="sm" onClick={a.create}>{t('net.create')}</Button>
    </>
  );

  // console layout: networks and their members are the panel's list
  const items: AreaItem[] = [];
  for (const x of nets) {
    items.push({
      key: x.id,
      label: x.name,
      lead: <Dot tone={x.enabled && x.state === 'online' ? 'green' : 'gray'} />,
      meta: `${onlineCount(x)}/${others(x).length}`,
      end: <Toggle size="sm" checked={x.enabled} aria-label={x.name} onChange={(e) => a.patch(x.id, { enabled: e.target.checked })} />,
      active: n?.id === x.id && !member,
      onClick: () => choose(x.id),
      testId: `panel-net-${x.name}`,
    });
    for (const m of others(x)) {
      items.push({
        key: `${x.id}:${m.device}`,
        label: m.name ? `@${m.name}` : m.device,
        depth: 1,
        lead: <Dot tone={m.online ? 'green' : 'gray'} />,
        meta: m.online ? (m.path === 'direct' ? (m.latency_ms != null ? `${m.latency_ms} ms` : t('net.direct')) : t('net.relayed')) : t('net.offline'),
        muted: !m.online,
        active: n?.id === x.id && member === m.device,
        onClick: () => choose(x.id, m.device),
        testId: `panel-member-${m.name}`,
      });
    }
  }

  return (
    <div className="hy-page members-page" data-testid="members-page">
      <AreaList title={t('nav.members')} count={nets.length}
        tools={<>
          <button type="button" className="wb-icon" title={t('net.create')} onClick={a.create}><IconPlus size={15} /></button>
          <button type="button" className="wb-icon" title={t('net.join')} onClick={a.join}><IconKey size={15} /></button>
        </>}
        empty={t('net.none')}
        groups={[{ key: 'nets', items }]} />

      {!console_ && nets.length > 0 && (
        <div className="mbr-nets" role="tablist">
          {nets.map((x) => (
            <button key={x.id} type="button" role="tab" aria-selected={n?.id === x.id}
              className={clsx('mbr-net', n?.id === x.id && 'on', !x.enabled && 'muted')}
              onClick={() => choose(x.id)} data-testid={`net-tab-${x.name}`}>
              <span className="mbr-net-head">
                <span className={clsx('net-dot', x.enabled && x.state === 'online' && 'on')} />
                <b>{x.name}</b>
                <span className="mbr-net-count">{onlineCount(x)}/{others(x).length}</span>
              </span>
              <span className="mbr-net-sub">{x.ipv4_prefix}</span>
            </button>
          ))}
          <div className="mbr-net-add">{addButtons}</div>
        </div>
      )}

      {n ? <NetworkView key={n.id} n={n} a={a} member={member} setMember={setMember} />
        : !isLoading && (
          <Card title={t('nav.members')} actions={addButtons}>
            <div className="net-empty">{t('net.none')}</div>
          </Card>
        )}
      {a.dialogs}
    </div>
  );
}

/** One network: its settings, then its members as a list or a map. */
function NetworkView({ n, a, member, setMember }: {
  n: ClientNetwork; a: NetworkActions; member: string | null; setMember: (d: string | null) => void;
}) {
  const { t } = useTranslation();
  const cap = useCaptureMode();
  const [view, setViewState] = useState<View>(() => (readStored(VIEW_KEY) === 'map' ? 'map' : 'list'));
  const setView = (v: View) => { writeStored(VIEW_KEY, v); setViewState(v); };
  const [exitOpen, setExitOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [derpOpen, setDERPOpen] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const list = useMemo(() => [...n.members].sort((x, y) => Number(y.path === 'local') - Number(x.path === 'local')), [n.members]);
  const sel = others(n).find((m) => m.device === member) ?? null;
  const shown = n.members.find((m) => m.device === detail) ?? null;
  const deviceLabel = (device: string) => n.members.find((m) => m.device === device)?.name || device || '—';
  const eventColumns: Column<ClientMembershipEvent>[] = [
    { key: 'at', title: t('net.eventTime'), render: (event) => new Date(event.at).toLocaleString() },
    { key: 'kind', title: t('net.event'), render: (event) => t(`net.event.${event.kind}`) },
    { key: 'author', title: t('net.eventAuthor'), render: (event) => deviceLabel(event.author) },
    { key: 'target', title: t('net.device'), render: (event) => deviceLabel(event.target) },
    { key: 'valid', title: t('net.eventResult'), render: (event) => (
      <span title={event.reason || undefined}>{t(event.valid ? 'net.eventApplied' : 'net.eventRejected')}</span>
    ) },
  ];
  const addr = (v: string) => <code className="net-addr" onClick={(e) => { e.stopPropagation(); a.copy(v); }}>{v}</code>;

  if (n.state === 'removed' || n.state === 'left') {
    return <Card title={<NetworkTitle n={n} />} actions={<NetworkTools n={n} a={a} />}>
      {n.departure && <p>{t(n.state === 'removed' ? 'net.removedDetails' : 'net.leftDetails', {
        author: deviceLabel(n.departure.author), time: new Date(n.departure.at).toLocaleString(),
      })}</p>}
    </Card>;
  }

  const columns: Column<ClientMember>[] = [
    { key: 'name', title: t('net.member'), render: (m) => (
      <span className="net-member"><span className={m.online ? 'net-dot on' : 'net-dot'} />
        <b>{m.name && m.path !== 'local' ? `@${m.name}` : deviceLabel(m.device)}</b>
        <RoleBadge role={m.role} />
        {m.path === 'local' && <Badge variant="muted">{t('net.thisDevice')}</Badge>}
        {n.exit?.device === m.device && <Badge variant="blue">{t('net.exitVia')}</Badge>}
      </span>
    ), sortValue: (m) => m.name },
    { key: 'ipv4', title: 'IPv4', render: (m) => addr(m.ipv4), sortValue: (m) => m.ipv4 },
    { key: 'ipv6', title: 'IPv6', render: (m) => addr(m.ipv6), defaultHidden: true },
    { key: 'path', title: t('net.path'), render: (m) => <MemberPath m={m} /> },
    { key: 'latency', title: t('net.latency'), render: (m) => (m.online && m.latency_ms != null && m.path !== 'local' ? <span className="mono">{m.latency_ms} ms</span> : '—'),
      sortValue: (m) => m.latency_ms ?? Infinity },
    { key: 'exit', title: t('net.exit'), render: (m) => (m.allow_exit ? <Badge variant="green">{t('net.exitAllowed')}</Badge> : <span className="text-muted">—</span>) },
    { key: 'relay', title: t('net.relay'), render: (m) => (m.allow_relay ? <Badge variant="green">{t('net.exitAllowed')}</Badge> : <span className="text-muted">—</span>), defaultHidden: true },
    { key: 'seen', title: t('net.lastSeen'), render: (m) => (m.path === 'local' || !m.last_seen ? '—' : <span className="mono">{new Date(m.last_seen).toLocaleTimeString()}</span>), defaultHidden: true },
  ];

  // what can be done with the selected member
  const canExit = !!sel?.name && sel.allow_exit && sel.online && cap.modes;
  const memberActions = sel && (
    <ResponsiveActions selectedCount={1} selectedLabel={sel.name ? `@${sel.name}` : sel.device.slice(0, 12)} onClearSelection={() => setMember(null)}>
      {sel.ipv4 && <Button size="sm" onClick={() => a.copy(sel.ipv4)}>{t('net.copyAddr')}</Button>}
      {sel.name && <Button size="sm" onClick={() => a.copy(`@${sel.name}`)}>{t('net.copyPath')}</Button>}
      {canExit && <Button size="sm" onClick={() => cap.choose({ mode: 'global', exit: [`@${sel.name}`] })}>{t('net.useAsExit')}</Button>}
      <Button size="sm" onClick={() => setDetail(sel.device)}>{t('net.details')}</Button>
      {can(n, 'role') && sel.role !== 'creator' && (
        <Button size="sm" onClick={() => a.setRole(n, sel, sel.role === 'admin' ? 'member' : 'admin')}>
          {t(sel.role === 'admin' ? 'net.unmakeAdmin' : 'net.makeAdmin')}</Button>
      )}
      {can(n, 'transfer') && sel.role !== 'creator' && <Button size="sm" onClick={() => a.transfer(n, sel)}>{t('net.transfer')}</Button>}
      {!sel.online && <Button size="sm" title={t('net.forgetHint')} onClick={() => { a.forget(n, sel); setMember(null); }}>{t('net.forget')}</Button>}
      {canRemove(n, sel) && <Button size="sm" variant="danger" onClick={() => a.remove(n, sel).then((ok) => { if (ok) setMember(null); })}>{t('net.remove')}</Button>}
    </ResponsiveActions>
  );

  return (
    <>
      <Card title={<NetworkTitle n={n} />} actions={<NetworkTools n={n} a={a} onEdit={() => setEditOpen(true)} />}>
        <DetailGrid variant="plain" minColumn={300} className="mbr-info" items={[
          { key: 'v4', label: `${t('net.thisDevice')} IPv4`, value: addr(n.ipv4) },
          { key: 'v6', label: `${t('net.thisDevice')} IPv6`, value: addr(n.ipv6) },
          { key: 'p4', label: `${t('net.prefix')} IPv4`, value: <span className="mono">{n.ipv4_prefix}</span> },
          { key: 'p6', label: `${t('net.prefix')} IPv6`, value: <span className="mono">{n.ipv6_prefix}</span> },
          { key: 'on', label: t('net.members'), value: t('net.onlineOf', { on: onlineCount(n), all: others(n).length }) },
          { key: 'creator', label: t('net.creator'), value: deviceLabel(n.creator) },
          { key: 'derp', label: t('net.derp'), value: (
            <span className="mbr-exit" title={n.derp?.join(', ')}>
              {n.derp?.length ? t('net.derpManual', { count: n.derp.length }) : t('net.derpAuto')}
              <Button size="sm" variant="ghost" onClick={() => setDERPOpen(true)}>{t('net.exitEdit')}</Button></span>
          ) },
          { key: 'exit', label: t('net.exitVia'), value: (
            <span className="mbr-exit">{exitSummary(n, t)}
              <Button size="sm" variant="ghost" onClick={() => setExitOpen(true)}>{t('net.exitEdit')}</Button></span>
          ) },
        ]} />
      </Card>

      <Admissions n={n} />

      <Card title={t('net.members')} count={others(n).length} noPadding
        actions={<>
          {memberActions}
          <SegmentedControl<View> value={view} onChange={setView}
            items={[{ key: 'list', label: t('net.viewList'), testId: 'mbr-view-list' }, { key: 'map', label: t('net.viewMap'), testId: 'mbr-view-map' }]} />
        </>}>
        {view === 'map' ? (
          <MemberMap n={n} selected={member} onSelect={setMember} onOpen={(m) => setDetail(m.device)} />
        ) : (
          <Table id="net-members" columns={columns} paginate={false} emptyText={t('net.noMembers')} rowKey={(m) => m.device}
            data={list}
            rowClassName={(m) => (m.device === member ? 'selected' : undefined)}
            onRowClick={(m) => { if (m.path !== 'local') setMember(m.device === member ? null : m.device); }} />
        )}
      </Card>

      <Card title={t('net.events')} noPadding>
        <Table id="net-membership-events" columns={eventColumns} data={[...(n.events ?? [])].sort((left, right) => right.at - left.at)}
          rowKey={(event, index) => [event.at, event.author, index].join(':')} emptyText={t('net.noEvents')} />
      </Card>

      <EditModal n={editOpen ? n : null} onClose={() => setEditOpen(false)} a={a} />
      <ExitModal n={exitOpen ? n : null} onClose={() => setExitOpen(false)} a={a} />
      {derpOpen && <DERPModal n={n} onClose={() => setDERPOpen(false)} a={a} />}
      <Modal open={!!shown} onClose={() => setDetail(null)}
        title={shown ? (shown.name && shown.path !== 'local' ? `@${shown.name}` : deviceLabel(shown.device)) : ''}
        footer={<Button onClick={() => setDetail(null)}>{t('app.close')}</Button>}>
        {shown && <DetailGrid minColumn={200} items={memberFields(shown, t, a.copy)} />}
      </Modal>
    </>
  );
}

/**
 * Joins that wait for approval: both sides see the same six-digit code;
 * the admitter compares it with the newcomer and approves or denies.
 */
function Admissions({ n }: { n: ClientNetwork }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data = [] } = useQuery<PendingAdmission[]>({
    queryKey: ['admissions', n.id], queryFn: () => getPendingAdmissions(n.id).catch(() => []), refetchInterval: 3000,
  });
  if (data.length === 0) return null;
  const admitter = !!n.role && can(n, 'invite');
  const decide = (id: string, approve: boolean) => resolveAdmission(n.id, id, approve)
    .finally(() => qc.invalidateQueries({ queryKey: ['admissions', n.id] }));
  return (
    <Card title={t(admitter ? 'net.pending' : 'net.awaitingApproval')} count={data.length}>
      <div className="mbr-admissions">
        {data.map((p) => (
          <div key={p.id} className="mbr-admission">
            <code className="mbr-sas">{p.sas.replace(/^(\d{3})(\d{3})$/, '$1 $2')}</code>
            <span className="text-muted">{admitter ? t('net.pendingHint', { device: p.device.slice(0, 12) }) : t('net.awaitingHint')}</span>
            {admitter && <>
              <Button size="sm" variant="primary" onClick={() => decide(p.id, true)}>{t('net.approve')}</Button>
              <Button size="sm" variant="danger" onClick={() => decide(p.id, false)}>{t('net.deny')}</Button>
            </>}
          </div>
        ))}
      </div>
    </Card>
  );
}
