import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Badge, Button, Card, DetailGrid, HoverCard, IconChevronLeft, IconChevronRight, IconEllipsisVertical, IconKey, IconPlus, Modal,
  SegmentedControl, Table, Toggle, readStored, writeStored, type Column,
} from '@hy2scale/ui';
import { getPendingAdmissions, resolveAdmission, type ClientMember, type ClientMembershipEvent, type ClientNetwork, type PendingAdmission } from '@/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNetworks } from '@/hooks/useNetworks';
import { useCaptureMode } from '@/shell/captureMode';
import { AreaList, Dot, useLayout, type AreaItem } from '@/shell/area';
import {
  DERPModal, EditModal, ExitModal, MemberPath, NetworkTitle, RoleBadge, can, canRemove, exitSummary, memberFields, onlineCount, others,
  useNetworkActions, type NetworkActions,
} from '@/components/network/parts';
import MemberMap from '@/components/network/MemberMap';
import ResponsiveActions from '@/components/ResponsiveActions';

type View = 'list' | 'map';
const VIEW_KEY = 'hy-view:members';
type Dialog = 'edit' | 'exit' | 'derp' | 'events' | null;

/**
 * Client networks (rooms) and their members. The top-bar layout shows the
 * rooms as a row of cards to pick from, a dashed card at the end to join
 * or create one; hovering a card opens what can be done with it. The
 * sidebar layout lists the rooms and members in its panel.
 */
export default function MembersPage() {
  const { t } = useTranslation();
  const location = useLocation();
  const console_ = useLayout() === 'console';
  const { data: nets = [], isLoading } = useNetworks();
  const asked = location.state as { net?: string; member?: string } | null;
  const [pick, setPick] = useState<string | null>(asked?.net ?? null);
  const [member, setMember] = useState<string | null>(asked?.member ?? null);
  const [dialog, setDialog] = useState<{ kind: Dialog; id: string | null }>({ kind: null, id: null });
  useEffect(() => {
    if (asked?.net) { setPick(asked.net); setMember(asked.member ?? null); }
  }, [asked?.net, asked?.member]);
  const n = nets.find((x) => x.id === pick) ?? nets[0] ?? null;
  const choose = (id: string, device: string | null = null) => { setPick(id); setMember(device); };
  const a = useNetworkActions(choose);
  const openDialog = (kind: Dialog, net: ClientNetwork) => setDialog({ kind, id: net.id });
  const dn = nets.find((x) => x.id === dialog.id) ?? null;

  // sidebar layout: networks and their members are the panel's list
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
          <button type="button" className="wb-icon" aria-label={t('net.create')} onClick={a.create}><IconPlus size={15} /></button>
          <button type="button" className="wb-icon" aria-label={t('net.join')} onClick={a.join}><IconKey size={15} /></button>
        </>}
        empty={t('net.none')}
        groups={[{ key: 'nets', items }]} />

      {!console_ && !isLoading && (
        <Rooms nets={nets} current={n} onPick={(id) => choose(id)} a={a} onDialog={openDialog} />
      )}
      {console_ && n && (
        <Card title={<NetworkTitle n={n} />} actions={<>
          <Toggle size="sm" checked={n.enabled} aria-label={t('net.enabled')} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} />
          <HoverCard className="mbr-menu-card" content={(close) => <RoomMenu n={n} a={a} onDialog={(k) => { close(); openDialog(k, n); }} close={close} />}>
            <button type="button" className="wb-icon" aria-label={t('net.actions')}><IconEllipsisVertical size={15} /></button>
          </HoverCard>
        </>}>{null}</Card>
      )}

      {n ? <NetworkView key={n.id} n={n} a={a} member={member} setMember={setMember} />
        : !isLoading && console_ && (
          <Card title={t('nav.members')} actions={<>
            <Button size="sm" onClick={a.join}>{t('net.join')}</Button>
            <Button size="sm" onClick={a.create}>{t('net.create')}</Button>
          </>}>
            <div className="net-empty">{t('net.none')}</div>
          </Card>
        )}

      <EditModal n={dialog.kind === 'edit' ? dn : null} onClose={() => setDialog({ kind: null, id: null })} a={a} />
      <ExitModal n={dialog.kind === 'exit' ? dn : null} onClose={() => setDialog({ kind: null, id: null })} a={a} />
      {dialog.kind === 'derp' && dn && <DERPModal n={dn} onClose={() => setDialog({ kind: null, id: null })} a={a} />}
      <EventsModal n={dialog.kind === 'events' ? dn : null} onClose={() => setDialog({ kind: null, id: null })} />
      {a.dialogs}
    </div>
  );
}

/**
 * The rooms as a row of cards. It scrolls sideways (wheel or the arrow
 * buttons, no scroll bar); the last card joins or creates a room.
 */
function Rooms({ nets, current, onPick, a, onDialog }: {
  nets: ClientNetwork[]; current: ClientNetwork | null; onPick: (id: string) => void; a: NetworkActions;
  onDialog: (k: Dialog, n: ClientNetwork) => void;
}) {
  const { t } = useTranslation();
  const track = useRef<HTMLDivElement>(null);
  const [edge, setEdge] = useState({ left: false, right: false });
  useLayoutEffect(() => {
    const el = track.current;
    if (!el) return;
    const update = () => setEdge({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    // a mouse wheel scrolls the row sideways
    const wheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || el.scrollWidth <= el.clientWidth) return;
      e.preventDefault();
      el.scrollLeft += e.deltaY;
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    el.addEventListener('wheel', wheel, { passive: false });
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => { el.removeEventListener('scroll', update); el.removeEventListener('wheel', wheel); ro.disconnect(); };
  }, [nets.length]);
  const page = (dir: number) => track.current?.scrollBy({ left: dir * track.current.clientWidth * 0.8, behavior: 'smooth' });

  return (
    <div className="mbr-rooms" data-testid="rooms">
      <div className={clsx('mbr-rooms-fade left', edge.left && 'show')} role="button" aria-label={t('net.prev')} onClick={() => page(-1)}><IconChevronLeft size={16} /></div>
      <div className="mbr-rooms-track" ref={track}>
        {nets.map((x) => (
          <HoverCard key={x.id} className="mbr-menu-card"
            content={(close) => <RoomMenu n={x} a={a} onDialog={(k) => { close(); onDialog(k, x); }} close={close} />}>
            <RoomCard n={x} on={current?.id === x.id} onPick={() => onPick(x.id)} a={a} />
          </HoverCard>
        ))}
        <button type="button" className="mbr-room add" onClick={a.join} data-testid="room-add">
          <IconPlus size={18} /><span>{t('net.add')}</span>
        </button>
      </div>
      <div className={clsx('mbr-rooms-fade right', edge.right && 'show')} role="button" aria-label={t('net.next')} onClick={() => page(1)}><IconChevronRight size={16} /></div>
    </div>
  );
}

/** One room: state, name, members online, its switch; IPv4 and IPv6 on two lines (the selected card scrolls a long IPv6). */
const RoomCard = forwardRef<HTMLDivElement, { n: ClientNetwork; on: boolean; onPick: () => void; a: NetworkActions } & React.HTMLAttributes<HTMLDivElement>>(
  function RoomCard({ n, on, onPick, a, ...rest }, ref) {
    const addrBox = useRef<HTMLSpanElement>(null);
    const addrText = useRef<HTMLSpanElement>(null);
    const [shift, setShift] = useState(0);
    useLayoutEffect(() => {
      const box = addrBox.current, text = addrText.current;
      if (box && text) setShift(Math.max(0, text.scrollWidth - box.clientWidth));
    }, [n.ipv6]);
    const live = n.enabled && n.state === 'online';
    return (
      <div {...rest} ref={ref} role="button" tabIndex={0} className={clsx('mbr-room', on && 'on', !n.enabled && 'muted')}
        onClick={onPick} onKeyDown={(e) => { if (e.key === 'Enter') onPick(); }} data-testid={`net-tab-${n.name}`}>
        <span className="mbr-room-head">
          <span className={clsx('net-dot', live && 'on')} />
          <b className="mbr-room-name">{n.name}</b>
          <span className="mbr-room-count">{onlineCount(n)}/{others(n).length}</span>
          {n.state !== 'left' && n.state !== 'removed' && (
            <span onClick={(e) => e.stopPropagation()}>
              <Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} />
            </span>
          )}
        </span>
        <span className="mbr-room-addr">{n.ipv4 || '—'}</span>
        <span className={clsx('mbr-room-addr', on && shift > 0 && 'scroll')} ref={addrBox}>
          <span ref={addrText} style={{ '--shift': `${-shift}px`, '--dur': `${Math.max(4, shift / 18)}s` } as React.CSSProperties}>{n.ipv6 || '—'}</span>
        </span>
      </div>
    );
  },
);

/** What can be done with a room, by this device's rights. */
function RoomMenu({ n, a, onDialog, close }: { n: ClientNetwork; a: NetworkActions; onDialog: (k: Dialog) => void; close: () => void }) {
  const { t } = useTranslation();
  const departed = n.state === 'left' || n.state === 'removed';
  const copy = (label: string, value: string) => value && (
    <button type="button" className="mbr-menu-row copy" onClick={() => { a.copy(value); close(); }}>
      <span className="mbr-menu-label">{label}</span><code>{value}</code>
    </button>
  );
  const item = (label: string, onClick: () => void, meta?: string, danger?: boolean, disabled?: boolean, hint?: string) => (
    <button type="button" className={clsx('mbr-menu-row', danger && 'danger')} disabled={disabled} title={hint} onClick={onClick}>
      <span>{label}</span>{meta && <span className="mbr-menu-meta">{meta}</span>}
    </button>
  );
  return (
    <div className="mbr-menu" data-testid={`room-menu-${n.name}`}>
      <div className="mbr-menu-head"><NetworkTitle n={n} /></div>
      {copy('IPv4', n.ipv4)}
      {copy('IPv6', n.ipv6)}
      {copy(`${t('net.prefix')} IPv4`, n.ipv4_prefix)}
      {copy(`${t('net.prefix')} IPv6`, n.ipv6_prefix)}
      {!departed && <>
        <div className="mbr-menu-sep" />
        {can(n, 'invite') && item(t('net.invite'), () => { close(); a.invite(n); })}
        {item(t('net.edit'), () => onDialog('edit'))}
        {item(t('net.exitVia'), () => onDialog('exit'), exitSummary(n, t))}
        {item(t('net.derp'), () => onDialog('derp'), n.derp?.length ? t('net.derpManual', { count: n.derp.length }) : t('net.derpAuto'))}
      </>}
      {item(t('net.events'), () => onDialog('events'), String(n.events?.length ?? 0))}
      <div className="mbr-menu-sep" />
      {departed
        ? item(t('net.deleteLocal'), () => { close(); a.leave(n); }, undefined, true)
        : item(t('net.leave'), () => { close(); a.leave(n); }, undefined, true, !can(n, 'leave'), can(n, 'leave') ? undefined : t('net.leaveTransferFirst'))}
    </div>
  );
}

/** A room's membership events. */
function EventsModal({ n, onClose }: { n: ClientNetwork | null; onClose: () => void }) {
  const { t } = useTranslation();
  const deviceLabel = (device: string) => n?.members.find((m) => m.device === device)?.name || device || '—';
  const columns: Column<ClientMembershipEvent>[] = [
    { key: 'at', title: t('net.eventTime'), render: (event) => new Date(event.at).toLocaleString() },
    { key: 'kind', title: t('net.event'), render: (event) => t(`net.event.${event.kind}`) },
    { key: 'author', title: t('net.eventAuthor'), render: (event) => deviceLabel(event.author) },
    { key: 'target', title: t('net.device'), render: (event) => deviceLabel(event.target) },
    { key: 'valid', title: t('net.eventResult'), render: (event) => (
      <span title={event.reason || undefined}>{t(event.valid ? 'net.eventApplied' : 'net.eventRejected')}</span>
    ) },
  ];
  return (
    <Modal open={!!n} onClose={onClose} wide title={n ? `${t('net.events')} · ${n.name}` : ''}
      footer={<Button onClick={onClose}>{t('app.close')}</Button>}>
      {n && <Table id="net-membership-events" columns={columns} data={[...(n.events ?? [])].sort((left, right) => right.at - left.at)}
        rowKey={(event, index) => [event.at, event.author, index].join(':')} emptyText={t('net.noEvents')} />}
    </Modal>
  );
}

/** One room's members, as a list or a map, with what can be done with the selected one. */
function NetworkView({ n, a, member, setMember }: {
  n: ClientNetwork; a: NetworkActions; member: string | null; setMember: (d: string | null) => void;
}) {
  const { t } = useTranslation();
  const cap = useCaptureMode();
  const [view, setViewState] = useState<View>(() => (readStored(VIEW_KEY) === 'map' ? 'map' : 'list'));
  const setView = (v: View) => { writeStored(VIEW_KEY, v); setViewState(v); };
  const [detail, setDetail] = useState<string | null>(null);
  const list = useMemo(() => [...n.members].sort((x, y) => Number(y.path === 'local') - Number(x.path === 'local')), [n.members]);
  const sel = others(n).find((m) => m.device === member) ?? null;
  const shown = n.members.find((m) => m.device === detail) ?? null;
  const deviceLabel = (device: string) => n.members.find((m) => m.device === device)?.name || device || '—';
  const addr = (v: string) => <code className="net-addr" onClick={(e) => { e.stopPropagation(); a.copy(v); }}>{v}</code>;

  if (n.state === 'removed' || n.state === 'left') {
    return n.departure ? <p className="text-muted">{t(n.state === 'removed' ? 'net.removedDetails' : 'net.leftDetails', {
      author: deviceLabel(n.departure.author), time: new Date(n.departure.at).toLocaleString(),
    })}</p> : null;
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
    // this device's own row carries its switches; the others show what they allow
    { key: 'exit', title: t('net.exit'), render: (m) => (m.path === 'local'
      ? <span onClick={(e) => e.stopPropagation()}><Toggle size="sm" checked={n.allow_exit} aria-label={t('net.allowExit')} onChange={(e) => a.patch(n.id, { allow_exit: e.target.checked })} /></span>
      : m.allow_exit ? <Badge variant="green">{t('net.exitAllowed')}</Badge> : <span className="text-muted">—</span>) },
    { key: 'relay', title: t('net.relay'), render: (m) => (m.path === 'local'
      ? <span onClick={(e) => e.stopPropagation()}><Toggle size="sm" checked={!!n.allow_relay} aria-label={t('net.allowRelay')} onChange={(e) => a.patch(n.id, { allow_relay: e.target.checked })} /></span>
      : m.allow_relay ? <Badge variant="green">{t('net.exitAllowed')}</Badge> : <span className="text-muted">—</span>) },
    { key: 'seen', title: t('net.lastSeen'), render: (m) => (m.path === 'local' || !m.last_seen ? '—' : <span className="mono">{new Date(m.last_seen).toLocaleTimeString()}</span>), defaultHidden: true },
  ];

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
