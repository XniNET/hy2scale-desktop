import { forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  Badge, Button, Card, DetailGrid, HoverCard, IconButton, IconChevronLeft, IconChevronRight, IconEllipsisVertical, IconLink, IconPencil, IconPlus, IconWandSparkles, Modal,
  Table, Toggle, type Column, IconKey,
} from '@hy2scale/ui';
import { getPendingAdmissions, resolveAdmission, type ClientMember, type ClientMembershipEvent, type ClientNetwork, type PendingAdmission } from '@/api';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNetworks } from '@/hooks/useNetworks';
import { useCaptureMode } from '@/shell/captureMode';
import { AreaList, Dot, useLayout, type AreaItem } from '@/shell/area';
import {
  DERPModal, EditModal, ExitModal, MemberPath, NetworkTitle, RoleBadge, SwitchOnButton, useNetStatus, offlineText, can, canRemove, exitSummary, memberCount, onlineCount, others,
  useNetworkActions, type NetworkActions,
} from '@/components/network/parts';
import { usePageActions } from '@/store/barActions';
import { useListView } from '@/store/listView';
import { useNavCycle } from '@/store/navCycle';
import { usePageSearch } from '@/store/searchScope';
import { useStaggerIn } from '@/shell/stagger';
import { ContentActions } from '@/shell/ContentActions';
import { latencyClass } from '@/utils/latency';
import { MemberSettingsModal, type MemberSettingsTab } from '@/components/network/MemberSettings';
import { EmptyGuide, GuideAction } from '@/components/guide/EmptyGuide';
import { MembersArt } from '@/components/guide/art';
import { MemberPathsLive } from '@/components/network/MemberPathsLive';
import { MemberTransportInfo } from '@/components/network/MemberTransport';
import { IPFlag } from '@/components/geo/CountryFlag';

type Dialog = 'edit' | 'exit' | 'derp' | 'events' | null;

/**
 * Client networks (rooms) and their members. The client layout shows the
 * rooms as a row of cards to pick from, a dashed card at the end to join
 * or create one; hovering a card opens what can be done with it. The
 * console layout lists the rooms and members in its panel.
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
  // another room: its members come in one by one
  const viewRef = useRef<HTMLDivElement>(null);
  useStaggerIn(viewRef, n?.id ?? '', !console_, '.hy-row-card, .hy-table tbody tr');
  const [listMode, listAction] = useListView('members');
  // the title bar's search finds rooms and members
  usePageSearch({
    page: 'members', label: t('nav.members'),
    results: (s) => nets.flatMap((x) => [
      { key: x.id, text: `${x.name} ${x.ipv4} ${x.ipv6} ${x.ipv4_prefix}`, label: x.name, sub: x.ipv4_prefix, run: () => choose(x.id) },
      ...x.members.map((m) => ({
        key: `${x.id}:${m.device}`, text: `${m.name} ${m.ipv4} ${m.ipv6} ${m.device}`,
        label: m.name ? `@${m.name}` : m.device.slice(0, 12), sub: `${x.name} · ${m.ipv4}`,
        run: () => choose(x.id, m.device),
      })),
    ]).filter((r) => !s || r.text.toLowerCase().includes(s)).slice(0, 30).map(({ text: _text, ...r }) => r),
  });
  // the title-bar button steps through the rooms
  useNavCycle('members', nets.map((x) => ({ key: x.id, label: x.name })), n?.id ?? null, (id) => choose(id));
  // the page's own actions in the title bar: invite to the room shown, join
  // or create one, table or cards
  usePageActions('members', [
    n && can(n, 'invite') && n.state !== 'left' && n.state !== 'removed'
      && { key: 'invite', icon: <IconLink size={16} />, label: t('net.invite'), testId: 'net-invite', onClick: () => a.invite(n) },
    // join (the bar's button; its menu creates), and create: buttons of their own in the directory
    { key: 'add', icon: <IconPlus size={16} />, label: t('net.add'), panelLabel: t('net.join'), testId: 'net-add', onClick: a.join,
      items: [{ key: 'create', icon: <IconWandSparkles size={14} />, label: t('net.create'), testId: 'net-create', onClick: a.create }] },
    listAction,
  ]);
  const dn = nets.find((x) => x.id === dialog.id) ?? null;

  // console layout: networks and their members are the panel's list
  const items: AreaItem[] = [];
  for (const x of nets) {
    items.push({
      key: x.id,
      label: x.name,
      lead: <Dot tone={x.enabled && x.state === 'online' ? 'green' : 'gray'} />,
      meta: `${onlineCount(x)}/${memberCount(x)}`,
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
        lead: <Dot tone={!m.online ? 'gray' : m.relay_only ? 'orange' : m.path_mode === 'aggregate' ? 'blue' : 'green'} />,
        meta: m.online ? (m.latency_ms != null ? `${m.latency_ms} ms` : m.path === 'direct' ? t('net.direct') : m.path === 'member_relay' ? t('net.memberRelayed') : t('net.relayed')) : offlineText(m, t),
        muted: !m.online,
        active: n?.id === x.id && member === m.device,
        onClick: () => choose(x.id, m.device),
        testId: `panel-member-${m.name}`,
      });
    }
  }

  return (
    <div className="hy-page members-page" data-testid="members-page">
      <AreaList page title={t('nav.members')} count={nets.length}
        empty={t('net.none')}
        groups={[{ key: 'nets', items }]} />

      {!console_ && !isLoading && nets.length === 0 ? (
        <EmptyGuide art={<MembersArt />} title={t('guide.members.title')} text={t('guide.members.text')} testId="members-guide"
          actions={<>
            <GuideAction primary icon={IconPlus} label={t('net.create')} onClick={a.create} testId="guide-create" />
            <GuideAction icon={IconKey} label={t('net.join')} onClick={a.join} testId="guide-join" />
          </>} />
      ) : !console_ && !isLoading && (
        <Rooms nets={nets} current={n} onPick={(id) => choose(id)} a={a} onDialog={openDialog} />
      )}
      {console_ && n && <RoomPanel n={n} a={a} onDialog={(k) => openDialog(k, n)} />}

      {n ? <div className="mbr-view" ref={viewRef}><NetworkView key={n.id} n={n} a={a} member={member} setMember={setMember} view={listMode} /></div>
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
  // a room picked from elsewhere (the title bar) is brought into view
  useEffect(() => {
    track.current?.querySelector<HTMLElement>('.mbr-room.on')?.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
  }, [current?.id]);

  return (
    <div className="mbr-rooms" data-testid="rooms">
      <div className={clsx('mbr-rooms-fade left', edge.left && 'show')} role="button" aria-label={t('net.prev')} onClick={() => page(-1)}><IconChevronLeft size={16} /></div>
      <div className="mbr-rooms-track" ref={track}>
        {nets.map((x) => (
          <HoverCard key={x.id} className="mbr-menu-card" clickToggles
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

/** One room: state, name, members online, its switch; IPv4 and IPv6 on two lines (the selected card scrolls a long IPv6 on hover). */
const RoomCard = forwardRef<HTMLDivElement, { n: ClientNetwork; on: boolean; onPick: () => void; a: NetworkActions } & React.HTMLAttributes<HTMLDivElement>>(
  function RoomCard({ n, on, onPick, a, ...rest }, ref) {
    const addrBox = useRef<HTMLSpanElement>(null);
    const addrText = useRef<HTMLSpanElement>(null);
    const [shift, setShift] = useState(0);
    // an inline text has no scroll width of its own: the box's is read
    // while it rests, the moving text's own width while it scrolls; again
    // when the card is picked or resized
    useLayoutEffect(() => {
      const box = addrBox.current, text = addrText.current;
      if (!box || !text) return;
      const measure = () => setShift(Math.max(0, (getComputedStyle(text).display === 'inline' ? box.scrollWidth : text.offsetWidth) - box.clientWidth));
      measure();
      const ro = new ResizeObserver(measure);
      ro.observe(box);
      return () => ro.disconnect();
    }, [n.ipv6, on]);
    const live = n.enabled && n.state === 'online';
    const status = useNetStatus(n);
    return (
      <div {...rest} ref={ref} role="button" tabIndex={0} className={clsx('mbr-room', on && 'on', !n.enabled && 'muted')}
        onClick={(e) => { onPick(); rest.onClick?.(e); }} onKeyDown={(e) => { if (e.key === 'Enter') onPick(); }} data-testid={`net-tab-${n.name}`}>
        <span className="mbr-room-head">
          <span className={clsx('net-dot', live && 'on')} />
          <b className="mbr-room-name">{n.name}</b>
          <span className="mbr-room-count">{onlineCount(n)}/{memberCount(n)}</span>
          {n.state !== 'left' && n.state !== 'removed' && (
            <span onClick={(e) => e.stopPropagation()}>
              <Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} />
            </span>
          )}
        </span>
        {/* not online while on: why, in place of the IPv4 address */}
        {n.enabled && !live
          ? <span className="mbr-room-state">{status.text}{status.switchOff && <SwitchOnButton />}</span>
          : <span className="mbr-room-addr" title={n.ipv4 || undefined}>{n.ipv4 || '—'}</span>}
        <span className={clsx('mbr-room-addr', on && shift > 0 && 'scroll')} ref={addrBox} title={n.ipv6 || undefined}>
          <span ref={addrText} style={{ '--shift': `${-shift}px`, '--dur': `${Math.max(4, shift / 18)}s` } as React.CSSProperties}>{n.ipv6 || '—'}</span>
        </span>
      </div>
    );
  },
);

/** What can be done with a room, by this device's rights. */
/**
 * Console layout: the room picked in the panel, as the page's first block.
 * Its addresses copy on a click; the exit and DERP values open their
 * settings; this device's switches sit with them.
 */
function RoomPanel({ n, a, onDialog }: { n: ClientNetwork; a: NetworkActions; onDialog: (k: Dialog) => void }) {
  const { t } = useTranslation();
  const departed = n.state === 'left' || n.state === 'removed';
  const addr = (v: string) => (v ? <code className="net-addr" title={v} onClick={() => a.copy(v)}>{v}</code> : '—');
  const pick = (value: string, k: Dialog, testId: string) => (
    <button type="button" className="mbr-room-pick" data-testid={testId} onClick={() => onDialog(k)}>{value}</button>
  );
  const more = (
    <HoverCard menu className="mbr-menu-card" content={(close) => (
      <div className="mbr-menu">
        <button type="button" className="mbr-menu-row" onClick={() => { close(); onDialog('events'); }}>
          <span>{t('net.events')}</span><span className="mbr-menu-meta">{n.events?.length ?? 0}</span>
        </button>
        <div className="mbr-menu-sep" />
        {departed
          ? <button type="button" className="mbr-menu-row danger" onClick={() => { close(); a.leave(n); }}>{t('net.deleteLocal')}</button>
          : <button type="button" className="mbr-menu-row danger" disabled={!can(n, 'leave')} title={can(n, 'leave') ? undefined : t('net.leaveTransferFirst')}
              onClick={() => { close(); a.leave(n); }}>{t('net.leave')}</button>}
      </div>
    )}>
      <button type="button" className="wb-icon" aria-label={t('net.actions')}><IconEllipsisVertical size={15} /></button>
    </HoverCard>
  );
  return (<>
    {/* the room's own actions sit in the content's bar */}
    <ContentActions>
      {!departed && can(n, 'invite') && <Button size="sm" icon={<IconLink size={14} />} onClick={() => a.invite(n)}>{t('net.invite')}</Button>}
      {!departed && <Button size="sm" onClick={() => onDialog('edit')}>{t('net.edit')}</Button>}
      {!departed && <Toggle size="sm" checked={n.enabled} aria-label={t('net.enabled')} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} />}
      {more}
    </ContentActions>
    <Card className="mbr-room-panel" title={<span className="net-title"><NetworkTitle n={n} /><RoleBadge role={n.role} /></span>}>
      {departed ? (
        n.departure && <p className="text-muted">{t(n.state === 'removed' ? 'net.removedDetails' : 'net.leftDetails', {
          author: n.members.find((m) => m.device === n.departure!.author)?.name || n.departure.author.slice(0, 12),
          time: new Date(n.departure.at).toLocaleString(),
        })}</p>
      ) : <>
        <DetailGrid variant="plain" minColumn={180} items={[
          { key: 'v4', label: 'IPv4', value: addr(n.ipv4) },
          { key: 'v6', label: 'IPv6', value: addr(n.ipv6) },
          { key: 'p4', label: `${t('net.prefix')} IPv4`, value: addr(n.ipv4_prefix) },
          { key: 'p6', label: `${t('net.prefix')} IPv6`, value: addr(n.ipv6_prefix) },
          { key: 'members', label: t('net.members'), value: t('net.onlineOf', { on: onlineCount(n), all: memberCount(n) }) },
          { key: 'exit', label: t('net.exitVia'), value: pick(exitSummary(n, t), 'exit', 'room-exit') },
          { key: 'derp', label: t('net.derp'), value: pick(n.derp?.length ? t('net.derpManual', { count: n.derp.length }) : t('net.derpAuto'), 'derp', 'room-derp') },
        ]} />
        <div className="mbr-room-switches"><SelfSwitches n={n} a={a} /></div>
      </>}
    </Card>
  </>);
}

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

/** A member's latency, coloured; this device and offline members show none. */
function Latency({ m }: { m: ClientMember }) {
  const { t } = useTranslation();
  if (m.path === 'local') return null;
  if (!m.online) return <span className="text-muted mbr-lat">{offlineText(m, t)}</span>;
  if (m.latency_ms == null) return <span className="text-muted mbr-lat">—</span>;
  return <span className={clsx('mono mbr-lat', latencyClass(m.latency_ms))}>{m.latency_ms} ms</span>;
}

/** The member's dot: grey offline, orange when only another member relays it, blue for aggregate, else green. */
export function memberDot(m: ClientMember): string {
  if (!m.online && m.path !== 'local') return 'net-dot';
  if (m.relay_only) return 'net-dot on relay';
  if (m.path_mode === 'aggregate') return 'net-dot on agg';
  return 'net-dot on';
}

/** The marks of a member: role, this device, the network's exit, what it allows. */
function MemberTags({ n, m }: { n: ClientNetwork; m: ClientMember }) {
  const { t } = useTranslation();
  const self = m.path === 'local';
  const exit = self ? n.allow_exit : m.allow_exit;
  const relay = self ? !!n.allow_relay : m.allow_relay;
  return <>
    {m.role === 'creator' || m.role === 'admin' ? <RoleBadge role={m.role} /> : <Badge variant="muted">{t('net.role.member')}</Badge>}
    {self && <Badge variant="muted">{t('net.thisDevice')}</Badge>}
    {n.exit?.device === m.device && <Badge variant="blue">{t('net.exitVia')}</Badge>}
    {exit && <Badge variant="green">{t('net.exit')}</Badge>}
    {relay && <Badge variant="green">{t('net.relay')}</Badge>}
  </>;
}

interface MemberAction { key: string; label: string; run: () => void; danger?: boolean; copy?: boolean }

/** The member dialogs opened from a member's actions. */
interface MemberDialogs { settings: (m: ClientMember) => void }

/** What can be done with a member, by this device's rights (the card menu and the details share it). */
function useMemberActions(n: ClientNetwork, a: NetworkActions, done: () => void, open: MemberDialogs) {
  const { t } = useTranslation();
  const cap = useCaptureMode();
  return (m: ClientMember): MemberAction[] => {
    const self = m.path === 'local';
    const after = (p: Promise<boolean>) => { p.then((ok) => { if (ok) done(); }); };
    const list: (MemberAction | false | '')[] = [
      !!m.ipv4 && { key: 'v4', label: t('net.copyAddr'), copy: true, run: () => a.copy(m.ipv4) },
      !!m.ipv6 && { key: 'v6', label: `${t('net.copy')} IPv6`, copy: true, run: () => a.copy(m.ipv6) },
      !self && !!m.name && { key: 'path', label: t('net.copyPath'), copy: true, run: () => a.copy(`@${m.name}`) },
      !self && { key: 'settings', label: t('net.pathsTransport'), run: () => open.settings(m) },
      !self && !!m.name && m.allow_exit && m.online && cap.modes
        && { key: 'exit', label: t('net.useAsExit'), run: () => cap.choose({ mode: 'global', exit: [`@${m.name}`] }) },
      !self && can(n, 'role') && m.role !== 'creator'
        && { key: 'role', label: t(m.role === 'admin' ? 'net.unmakeAdmin' : 'net.makeAdmin'), run: () => a.setRole(n, m, m.role === 'admin' ? 'member' : 'admin') },
      !self && can(n, 'transfer') && m.role !== 'creator' && { key: 'transfer', label: t('net.transfer'), run: () => after(a.transfer(n, m)) },
      // one met but not reached (no_relay) is there: its record would be back at once
      !self && !m.online && !m.no_relay && { key: 'forget', label: t('net.forget'), run: () => after(a.forget(n, m)) },
      !self && canRemove(n, m) && { key: 'remove', label: t('net.remove'), danger: true, run: () => after(a.remove(n, m)) },
    ];
    return list.filter(Boolean) as MemberAction[];
  };
}

/** This device's own switches in a network: exit and relay for members, discovery. */
function SelfSwitches({ n, a, row }: { n: ClientNetwork; a: NetworkActions; row?: boolean }) {
  const { t } = useTranslation();
  const one = (label: string, checked: boolean, key: 'allow_exit' | 'allow_exit_lan' | 'allow_relay') => (
    <label className={row ? 'mbr-menu-row toggle' : 'net-switch'} key={key}><span>{label}</span>
      <Toggle size="sm" checked={checked} aria-label={label} onChange={(e) => a.patch(n.id, { [key]: e.target.checked })} /></label>
  );
  return <>{one(t('net.allowExit'), n.allow_exit, 'allow_exit')}
    {n.allow_exit && one(t('net.allowExitLAN'), !!n.allow_exit_lan, 'allow_exit_lan')}
    {one(t('net.allowRelay'), !!n.allow_relay, 'allow_relay')}
    <label className={row ? 'mbr-menu-row toggle' : 'net-switch'} title={t('net.discoveryHint')}><span>{t('net.discovery')}</span>
      <Toggle size="sm" checked={!n.discovery_off} aria-label={t('net.discovery')} onChange={(e) => a.patch(n.id, { discovery_off: !e.target.checked })} /></label></>;
}

/** One room's members; a click opens a member's details and what can be done with it. */
function NetworkView({ n, a, member, setMember, view }: {
  n: ClientNetwork; a: NetworkActions; member: string | null; setMember: (d: string | null) => void; view: 'table' | 'cards';
}) {
  const { t } = useTranslation();
  const list = useMemo(() => [...n.members].sort((x, y) => Number(y.path === 'local') - Number(x.path === 'local')), [n.members]);
  const shown = n.members.find((m) => m.device === member) ?? null;
  const deviceLabel = (device: string) => n.members.find((m) => m.device === device)?.name || device || '—';
  const nameOf = (m: ClientMember) => (m.name ? `@${m.name}` : deviceLabel(m.device));
  // the member whose paths and transport are being edited, and the tab it opened on
  const [settingsOf, setSettingsOf] = useState<{ device: string; tab: MemberSettingsTab } | null>(null);
  const actionsOf = useMemberActions(n, a, () => setMember(null), {
    settings: (m) => { setMember(null); setSettingsOf({ device: m.device, tab: 'paths' }); },
  });
  const addr = (v: string) => <code className="net-addr" onClick={(e) => { e.stopPropagation(); a.copy(v); }}>{v}</code>;

  if (n.state === 'removed' || n.state === 'left') {
    return n.departure ? <p className="text-muted">{t(n.state === 'removed' ? 'net.removedDetails' : 'net.leftDetails', {
      author: deviceLabel(n.departure.author), time: new Date(n.departure.at).toLocaleString(),
    })}</p> : null;
  }

  const columns: Column<ClientMember>[] = [
    { key: 'name', title: t('net.member'), render: (m) => (
      <span className="net-member"><span className={memberDot(m)} /><b>{nameOf(m)}</b><MemberTags n={n} m={m} /></span>
    ), sortValue: (m) => m.name },
    { key: 'ipv4', title: 'IPv4', render: (m) => addr(m.ipv4), sortValue: (m) => m.ipv4 },
    { key: 'ipv6', title: 'IPv6', render: (m) => addr(m.ipv6), defaultHidden: true },
    { key: 'path', title: t('net.path'), render: (m) => <MemberPath m={m} /> },
    { key: 'latency', title: t('net.latency'), render: (m) => <Latency m={m} />, sortValue: (m) => m.latency_ms ?? Infinity },
    { key: 'seen', title: t('net.lastSeen'), render: (m) => (m.path === 'local' || !m.last_seen ? '—' : <span className="mono">{new Date(m.last_seen).toLocaleTimeString()}</span>), defaultHidden: true },
  ];

  const card = (m: ClientMember) => {
    const actions = actionsOf(m);
    const self = m.path === 'local';
    return (
      <div className="mbr-card">
        <div className="mbr-card-top">
          <span className={memberDot(m)} />
          <b className="mbr-card-name">{nameOf(m)}</b>
          {(m.public_ipv4 || m.public_ipv6) && <IPFlag addr={(m.public_ipv4 || m.public_ipv6)!} />}
          <Latency m={m} />
        </div>
        <div className="mbr-card-tags"><MemberTags n={n} m={m} /></div>
        <div className="mbr-card-addr">
          <code title={m.ipv4}>{m.ipv4 || '—'}</code>
          <code className="v6" title={m.ipv6}>{m.ipv6 || '—'}</code>
          <HoverCard menu className="mbr-menu-card" content={(close) => (
            <div className="mbr-menu">
              {actions.map((x) => (
                <button key={x.key} type="button" className={clsx('mbr-menu-row', x.danger && 'danger')} onClick={() => { close(); x.run(); }}>{x.label}</button>
              ))}
              {self && <><div className="mbr-menu-sep" /><SelfSwitches n={n} a={a} row /></>}
              <div className="mbr-menu-sep" />
              <button type="button" className="mbr-menu-row" onClick={() => { close(); setMember(m.device); }}>{t('net.details')}</button>
            </div>
          )}>
            <button type="button" className="mbr-card-more" aria-label={t('net.actions')}><IconEllipsisVertical size={15} /></button>
          </HoverCard>
        </div>
      </div>
    );
  };

  return (
    <>
      <Admissions n={n} />
      <Card title={t('net.members')} count={memberCount(n)} noPadding>
        <Table id="net-members" columns={columns} paginate={false} emptyText={t('net.noMembers')} rowKey={(m) => m.device}
          data={list} view={view} renderCard={card} onRowClick={(m) => setMember(m.device)} />
      </Card>
      <MemberModal n={n} m={shown} a={a} actions={shown ? actionsOf(shown) : []} onClose={() => setMember(null)}
        onSettings={(m, tab) => setSettingsOf({ device: m.device, tab })} />
      <MemberSettingsModal n={n} m={n.members.find((m) => m.device === settingsOf?.device) ?? null} tab={settingsOf?.tab}
        onClose={() => setSettingsOf(null)} />
    </>
  );
}

/** A member's details, laid out like a connection's: who it is, how this device reaches it now, its addresses. */
function MemberModal({ n, m, a, actions, onClose, onSettings }: {
  n: ClientNetwork; m: ClientMember | null; a: NetworkActions; actions: MemberAction[]; onClose: () => void;
  onSettings: (m: ClientMember, tab: MemberSettingsTab) => void;
}) {
  const { t } = useTranslation();
  const self = m?.path === 'local';
  const title = m ? (m.name ? `@${m.name}` : m.device.slice(0, 12)) : '';
  const meta = (label: string, value?: string | null) => !value ? null : (
    <button type="button" className="fd-meta-row" onClick={() => a.copy(value)}><span>{label}</span><code>{value}</code></button>
  );
  // a public address: its flag (hover: where it is), copied on a click
  const pub = (label: string, value?: string) => !value ? null : (
    <button type="button" className="fd-meta-row" onClick={() => a.copy(value)}><span>{label}</span><code><IPFlag addr={value} />{value}</code></button>
  );
  const stat = (label: string, value: React.ReactNode, cls?: string) => (
    <div className="fd-stat"><span>{label}</span><b className={cls}>{value}</b></div>
  );
  const allows = (on: boolean) => (on ? t('net.exitAllowed') : '—');
  return (
    <Modal open={!!m} onClose={onClose} wide
      title={m ? <span className="mbr-detail-title"><span className={memberDot(m)} />{title}</span> : ''}
      footer={<div className="mbr-detail-foot" data-testid="member-actions">
        {/* the details copy themselves on a click, and their sections open the settings: only the other actions here */}
        {actions.filter((x) => !x.copy && x.key !== 'settings').map((x) => <Button key={x.key} variant={x.danger ? 'danger' : 'default'}
          onClick={x.run} data-testid={`member-action-${x.key}`}>{x.label}</Button>)}
        <span className="spacer" />
        <Button onClick={onClose}>{t('app.close')}</Button>
      </div>}>
      {m && (
        <div className="fd mbr-detail" data-testid="member-detail">
          <div className="fd-stats">
            {stat(t('net.latency'), self ? '—' : !m.online ? <span className="text-muted">{offlineText(m, t)}</span>
              : m.latency_ms != null ? <span className={latencyClass(m.latency_ms)}>{m.latency_ms} ms</span> : '—')}
            {stat(t('net.role'), m.role ? t(`net.role.${m.role}`) : '—')}
            {stat(t('net.exit'), allows(self ? n.allow_exit : m.allow_exit))}
            {stat(t('net.relay'), allows(self ? !!n.allow_relay : m.allow_relay))}
          </div>

          {!self && (
            <section className="fd-sec">
              <div className="fd-label">
                {t('net.paths')}
                {m.path_mode && <Badge variant={m.path_mode === 'aggregate' ? 'blue' : 'green'}>
                  {t(m.path_mode === 'aggregate' ? 'exit.modeSpeed' : 'exit.modeStability')}</Badge>}
                <IconButton icon={IconPencil} iconSize={13} label={t('net.editPaths')} className="mbr-sec-edit"
                  onClick={() => onSettings(m, 'paths')} data-testid="member-edit-paths" />
              </div>
              <MemberPathsLive n={n} device={m.device} />
            </section>
          )}

          {!self && (
            <section className="fd-sec">
              <div className="fd-label">
                {t('net.transport')}
                <IconButton icon={IconPencil} iconSize={13} label={t('net.editTransport')} className="mbr-sec-edit"
                  onClick={() => onSettings(m, 'transport')} data-testid="member-edit-transport" />
              </div>
              <MemberTransportInfo n={n} device={m.device} />
            </section>
          )}

          <div className="fd-meta">
            {meta('IPv4', m.ipv4)}
            {meta('IPv6', m.ipv6)}
            {pub(t('net.publicIPv4'), m.public_ipv4)}
            {pub(t('net.publicIPv6'), m.public_ipv6)}
            {meta(t('net.device'), m.device)}
            {!self && meta(t('net.lastSeen'), m.last_seen ? new Date(m.last_seen).toLocaleString() : null)}
          </div>

          {self && <div className="mbr-detail-switches"><SelfSwitches n={n} a={a} /></div>}
        </div>
      )}
    </Modal>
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
