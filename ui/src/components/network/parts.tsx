import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { EditableTitle,
  Badge, Button, FormGroup, FormStack, Input, Modal, SegmentedControl, Select, Tabs, Textarea, Toggle, useConfirm, useToast,
} from '@hy2scale/ui';
import {
  connect, createNetwork, createNetworkInvite, forgetNetworkMember, joinNetwork, leaveNetwork, patchNetwork, removeNetworkMember,
  setNetworkMemberRole, transferNetwork,
  type ClientMember, type ClientNetwork, type ClientNetworkPatch, type InviteExpiry,
} from '@/api';
import { copyToClipboard } from '@/utils/clipboard';
import { PathHops } from '@/components/flows/FlowCells';
import { useLive } from '@/store/live';
import InviteList, { invitesKey } from './InviteList';

/** What a member that is not online reads as: offline, or there but with no path to it. */
export const offlineText = (m: ClientMember, t: (k: string) => string) => t(m.no_relay ? 'net.noRelay' : 'net.offline');

/** How a member is reached. */
export function MemberPath({ m }: { m: ClientMember }) {
  const { t } = useTranslation();
  if (!m.online || m.path === 'offline') return <span className="text-muted">{offlineText(m, t)}</span>;
  if (m.path === 'local') return <span>{t('net.thisDevice')}</span>;
  if (m.path === 'direct') return <Badge variant="green">{t('net.direct')}</Badge>;
  if (m.path === 'member_relay') return <Badge variant="orange">{t('net.memberRelayed')}</Badge>;
  if (m.path === 'relayed' || !m.path) return <Badge variant="blue">{t('net.relayed')}</Badge>;
  return <PathHops path={m.path} />;
}

export type NetworkActions = ReturnType<typeof useNetworkActions>;

/** What this device may do in a network (the service's rights table). */
export const can = (n: ClientNetwork, right: string) => (n.my_rights || []).includes(right);
/** Whether this device may remove a member, given the member's role. */
export const canRemove = (n: ClientNetwork, m: ClientMember) => can(n, 'remove') && m.role !== 'creator'
  && (n.role === 'creator' || m.role === 'member' || !m.role);
const EXPIRIES: InviteExpiry[] = ['1h', '24h', '7d', 'never'];

/**
 * Create, join, invite, change and leave client networks, and manage
 * members, with the dialogs that go with them (render `dialogs` once).
 */
export function useNetworkActions(onAdded: (id: string) => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'create' | 'join' | 'invite' | null>(null);
  const [name, setName] = useState('');
  const [range, setRange] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [inviteNet, setInviteNet] = useState<ClientNetwork | null>(null);
  const [expiry, setExpiry] = useState<InviteExpiry>('24h');
  const [approval, setApproval] = useState(false);
  const [busy, setBusy] = useState(false);

  const nets = qc.getQueryData<ClientNetwork[]>(['networks']);
  const refresh = () => qc.invalidateQueries({ queryKey: ['networks'] });
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const run = (p: Promise<unknown>) => p.then(refresh).then(() => true).catch((e) => { fail(e); return false; });
  const patch = (id: string, p: ClientNetworkPatch) => run(patchNetwork(id, p));
  const close = () => { setDialog(null); setInviteCode(''); setInviteNet(null); };
  const open = (d: 'create' | 'join') => { if (!busy) { setName(''); setRange(''); setInviteCode(''); setDialog(d); } };
  const submit = async () => {
    if (busy || (dialog !== 'create' && dialog !== 'join')) return;
    const value = (dialog === 'create' ? name : inviteCode).trim();
    if (!value) return;
    setBusy(true);
    try {
      const { id } = await (dialog === 'create' ? createNetwork(value, range.trim() || undefined) : joinNetwork(value));
      close();
      onAdded(id);
      await refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  // an invite is made on demand, with the expiry chosen in the dialog
  const invite = (network: ClientNetwork) => { if (!busy) { setInviteNet(network); setInviteCode(''); setExpiry('24h'); setApproval(false); setDialog('invite'); } };
  const makeInvite = async () => {
    if (!inviteNet || busy) return;
    setBusy(true);
    try { setInviteCode((await createNetworkInvite(inviteNet.id, expiry, approval)).invite); void qc.invalidateQueries({ queryKey: invitesKey(inviteNet.id) }); } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const leave = async (n: ClientNetwork) => {
    const departed = n.state === 'left' || n.state === 'removed';
    const label = t(departed ? 'net.deleteLocal' : 'net.leave');
    const ok = await confirm({ title: label, message: t(departed ? 'net.deleteLocalConfirm' : 'net.leaveConfirm', { name: n.name }), danger: true,
      confirmText: label, cancelText: t('app.cancel') });
    if (ok) return leaveNetwork(n.id).then(refresh).then(() => true).catch((e) => { fail(e); return false; });
    return false;
  };
  const label = (m: ClientMember) => (m.name ? `@${m.name}` : m.device.slice(0, 12));
  const remove = async (n: ClientNetwork, m: ClientMember) => {
    const ok = await confirm({ title: t('net.remove'), message: t('net.removeConfirm', { name: label(m), net: n.name }), danger: true,
      confirmText: t('net.remove'), cancelText: t('app.cancel') });
    return ok ? run(removeNetworkMember(n.id, m.device)) : false;
  };
  const setRole = (n: ClientNetwork, m: ClientMember, role: 'admin' | 'member') => run(setNetworkMemberRole(n.id, m.device, role));
  const transfer = async (n: ClientNetwork, m: ClientMember) => {
    const ok = await confirm({ title: t('net.transfer'), message: t('net.transferConfirm', { name: label(m), net: n.name }), danger: true,
      confirmText: t('net.transfer'), cancelText: t('app.cancel') });
    return ok ? run(transferNetwork(n.id, m.device)) : false;
  };
  const forget = async (n: ClientNetwork, m: ClientMember) => {
    const ok = await confirm({ title: `${t('net.forget')} · ${label(m)}`, message: t('net.forgetHint'), confirmText: t('net.forget'), cancelText: t('app.cancel') });
    return ok ? run(forgetNetworkMember(n.id, m.device)) : false;
  };
  const copy = async (text: string) => { if (await copyToClipboard(text)) toast.success(t('net.copied')); };

  const dialogs = (
    <Modal open={dialog !== null} onClose={() => { if (!busy) close(); }}
      title={dialog === 'invite' ? `${t('net.invite')} · ${inviteNet?.name ?? ''}` : t('net.add')}
      footer={dialog === 'invite' ? (inviteCode
        ? <Button variant="primary" onClick={close}>{t('app.close')}</Button>
        : <>
          <Button disabled={busy} onClick={close}>{t('app.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={makeInvite}>{t('net.inviteMake')}</Button>
        </>) : <>
        <Button disabled={busy} onClick={close}>{t('app.cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={submit}>{t(dialog === 'join' ? 'net.join' : 'net.create')}</Button>
      </>}>
      {dialog === 'invite' ? (
        <FormStack gap={14}>
          <FormGroup label={t('net.inviteExpiry')}>
            {/* another choice is for another invite: the one made stays in the list */}
            <SegmentedControl<InviteExpiry> value={expiry} onChange={(v) => { if (!busy) { setExpiry(v); setInviteCode(''); } }}
              items={EXPIRIES.map((k) => ({ key: k, label: t(`net.expiry.${k}`) }))} />
          </FormGroup>
          <FormGroup label={t('net.requireApproval')} hint={t('net.requireApprovalHint')}>
            <Toggle checked={approval} disabled={busy} onChange={(e) => { setApproval(e.target.checked); setInviteCode(''); }} aria-label={t('net.requireApproval')} />
          </FormGroup>
          {inviteCode && (
            <FormGroup label={t('net.inviteCode')} hint={t('net.inviteHint')}>
              <div className="input-with-action">
                <Input value={inviteCode} readOnly className="mono" />
                <Button onClick={() => copy(inviteCode)}>{t('net.copy')}</Button>
              </div>
            </FormGroup>
          )}
          {inviteNet && <InviteList n={nets?.find((x) => x.id === inviteNet.id) ?? inviteNet} />}
        </FormStack>
      ) : (
        <FormStack gap={16}>
          <Tabs variant="underline" activeKey={dialog === 'join' ? 'join' : 'create'} onChange={(v) => { if (!busy) setDialog(v === 'join' ? 'join' : 'create'); }}
            items={[{ key: 'join', label: t('net.join') }, { key: 'create', label: t('net.create') }]} />
          {dialog === 'join' ? (
            <FormGroup label={t('net.inviteCode')}>
              <Input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} className="mono" autoFocus
                onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
            </FormGroup>
          ) : (
            <>
              <FormGroup label={t('net.name')} hint={t('net.nameHint')}>
                <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} maxLength={63} autoFocus
                  onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
              </FormGroup>
              <FormGroup label={`${t('net.prefix')} IPv4`} hint={t('net.rangeHint')}>
                <Input value={range} onChange={(e) => setRange(e.target.value.trim())} className="mono" placeholder={t('net.rangeAuto')}
                  onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
              </FormGroup>
            </>
          )}
        </FormStack>
      )}
    </Modal>
  );

  return { create: () => open('create'), join: () => open('join'), invite, leave, remove, setRole, transfer, forget, patch, copy, dialogs };
}

/** The switches and buttons of one network. */
export function NetworkTools({ n, a, onEdit, extra }: { n: ClientNetwork; a: NetworkActions; onEdit?: () => void; extra?: ReactNode }) {
  const { t } = useTranslation();
  if (n.state === 'left' || n.state === 'removed') {
    return <Button size="sm" variant="danger" onClick={() => a.leave(n)}>{t('net.deleteLocal')}</Button>;
  }
  return <>
    <label className="net-switch">{t('net.enabled')}
      <Toggle size="sm" checked={n.enabled} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} aria-label={t('net.enabled')} /></label>
    <label className="net-switch" title={t('net.allowExitHint')}>{t('net.allowExit')}
      <Toggle size="sm" checked={n.allow_exit} onChange={(e) => a.patch(n.id, { allow_exit: e.target.checked })} aria-label={t('net.allowExit')} /></label>
    {n.allow_exit && <label className="net-switch" title={t('net.allowExitLANHint')}>{t('net.allowExitLAN')}
      <Toggle size="sm" checked={!!n.allow_exit_lan} onChange={(e) => a.patch(n.id, { allow_exit_lan: e.target.checked })} aria-label={t('net.allowExitLAN')} /></label>}
    <label className="net-switch" title={t('net.allowRelayHint')}>{t('net.allowRelay')}
      <Toggle size="sm" checked={!!n.allow_relay} onChange={(e) => a.patch(n.id, { allow_relay: e.target.checked })} aria-label={t('net.allowRelay')} /></label>
    <label className="net-switch" title={t('net.discoveryHint')}>{t('net.discovery')}
      <Toggle size="sm" checked={!n.discovery_off} onChange={(e) => a.patch(n.id, { discovery_off: !e.target.checked })} aria-label={t('net.discovery')} /></label>
    {extra}
    {onEdit && <Button size="sm" onClick={onEdit}>{t('net.edit')}</Button>}
    {can(n, 'invite') && <Button size="sm" onClick={() => a.invite(n)}>{t('net.invite')}</Button>}
    <Button size="sm" variant="danger" disabled={!can(n, 'leave')} title={can(n, 'leave') ? undefined : t('net.leaveTransferFirst')}
      onClick={() => a.leave(n)}>{t('net.leave')}</Button>
  </>;
}

/**
 * The network's settings: name and IPv4 range are shared (creator and
 * admins), this device's IPv4 is its own. Sent as two changes.
 */
export function EditModal({ n, onClose, a }: { n: ClientNetwork | null; onClose: () => void; a: NetworkActions }) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [opened, setOpened] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [range, setRange] = useState('');
  const [mine, setMine] = useState('');
  const [busy, setBusy] = useState(false);
  if (n && opened !== n.id) { setOpened(n.id); setName(n.name); setRange(n.ipv4_prefix); setMine(n.ipv4); }
  if (!n && opened !== null) setOpened(null);
  const shared = !!n && can(n, 'settings');
  const save = async () => {
    if (!n || busy) return;
    const p: ClientNetworkPatch = {};
    if (shared && name.trim() && name.trim() !== n.name) p.name = name.trim();
    if (shared && range.trim() && range.trim() !== n.ipv4_prefix) p.ipv4_range = range.trim();
    if (p.ipv4_range && !(await confirm({ title: t('net.rangeChange'), message: t('net.rangeChangeConfirm'), confirmText: t('app.save'), cancelText: t('app.cancel') }))) return;
    setBusy(true);
    let ok = true;
    if (Object.keys(p).length) ok = await a.patch(n.id, p);
    if (ok && mine.trim() && mine.trim() !== n.ipv4) ok = await a.patch(n.id, { my_ipv4: mine.trim() });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open={!!n} onClose={() => { if (!busy) onClose(); }}
      title={n ? <EditableTitle value={name} onChange={setName} kicker={t('net.editRoom')} editLabel={t('app.rename')}
        disabled={!shared} maxLength={63} sanitize={(v) => v.toLowerCase().replace(/[^a-z0-9-]/g, '')} testId="net-name-title" /> : ''}
      footer={<>
        <Button disabled={busy} onClick={onClose}>{t('app.cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={save}>{t('app.save')}</Button>
      </>}>
      <FormStack gap={16}>
        <FormGroup label={`${t('net.prefix')} IPv4`} hint={shared ? t('net.rangeEditHint') : t('net.sharedReadOnly')}>
          <Input value={range} disabled={!shared} className="mono" onChange={(e) => setRange(e.target.value.trim())} />
        </FormGroup>
        <FormGroup label={`${t('net.thisDevice')} IPv4`} hint={t('net.myIpHint')}>
          <Input value={mine} className="mono" onChange={(e) => setMine(e.target.value.trim())} />
        </FormGroup>
      </FormStack>
    </Modal>
  );
}

/** A role as a badge (plain members show nothing). */
export function RoleBadge({ role }: { role?: string }) {
  const { t } = useTranslation();
  if (role === 'creator') return <Badge variant="blue">{t('net.role.creator')}</Badge>;
  if (role === 'admin') return <Badge variant="green">{t('net.role.admin')}</Badge>;
  return null;
}

/** What a network's state reads as, and whether the main switch keeps it off. */
export function useNetStatus(n: ClientNetwork) {
  const { t } = useTranslation();
  const blocked = n.state === 'range_conflict' || n.state === 'membership_persistence_failed' || n.state === 'left' || n.state === 'removed';
  // on but kept off this host: its range overlaps one the host uses
  const host = n.enabled && !blocked && !!n.host_conflict;
  // on, but the main switch keeps every network offline (a join waits too)
  const running = useLive((s) => { const st = s.status?.state.state; return st === 'on' || st === 'connecting'; });
  const switchOff = n.enabled && !blocked && n.state === 'offline' && !running;
  const text = host ? t('net.state.host_conflict') : switchOff ? t('net.state.switch_off')
    // a join says what became of it; without a place to meet, waiting for
    // the admission is not what is wrong
    : n.reason && (n.state === 'waiting_for_admission' || (n.state === 'cannot_rendezvous' && n.reason !== 'pending_join'))
      ? t(`net.state.${n.reason}`, { defaultValue: t(`net.state.${n.state}`) })
      : t(`net.state.${n.state}`, { defaultValue: t('net.state.waiting_for_members') });
  return { text: n.enabled || blocked ? text : t('net.disabled'), blocked, host, switchOff };
}

/** Turns the main switch on (a network kept offline by it). */
export function SwitchOnButton() {
  const { t } = useTranslation();
  return <Button size="sm" variant="primary" onClick={(e) => { e.stopPropagation(); void connect(); }}>{t('net.switchOn')}</Button>;
}

export function NetworkTitle({ n }: { n: ClientNetwork }) {
  const s = useNetStatus(n);
  return <span className="net-title">{n.name}
    <Badge variant={s.host ? 'orange' : n.enabled && n.state === 'online' ? 'green' : 'muted'}><span title={s.host ? n.host_conflict : n.state === 'range_conflict' ? n.reason : undefined}>{s.text}</span></Badge>
    {s.switchOff && <SwitchOnButton />}</span>;
}

export function DERPModal({ n, onClose, a }: { n: ClientNetwork; onClose: () => void; a: NetworkActions }) {
  const { t } = useTranslation();
  const [text, setText] = useState(() => (n.derp ?? []).join('\n'));
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    const derp = text.split('\n').map((line) => line.trim()).filter(Boolean);
    const ok = await a.patch(n.id, { derp });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open onClose={onClose} title={`${t('net.derp')} · ${n.name}`}
      footer={<>
        <Button onClick={onClose}>{t('app.cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={save}>{t('app.save')}</Button>
      </>}>
      <FormGroup label={t('net.derp')} hint={t('net.derpHint')}>
        <Textarea value={text} onChange={(event) => setText(event.target.value)} rows={4} className="mono" aria-label={t('net.derp')} />
      </FormGroup>
    </Modal>
  );
}

/** Members other than this device. */
export const others = (n: ClientNetwork) => n.members.filter((m) => m.path !== 'local' && m.device !== n.device);
/** A room's members, this device included (it is one of them, and shown with them): all, and online. */
export const memberCount = (n: ClientNetwork) => n.members.length;
export const onlineCount = (n: ClientNetwork) => n.members.filter((m) => m.online).length;

/** What the network's exit through a member is set to, in a few words. */
export function exitSummary(n: ClientNetwork, t: (k: string, o?: Record<string, unknown>) => string): string {
  if (!n.exit) return t('net.exitNone');
  const m = n.members.find((x) => x.device === n.exit!.device);
  const who = m ? `@${m.name}` : n.exit.device.slice(0, 8);
  return `${who} · ${n.exit.all ? t('net.exitAll') : t('net.exitPrefixes', { count: n.exit.prefixes?.length ?? 0 })}`;
}

/**
 * The network's exit through a member: all traffic, or only some ranges,
 * leaves through one member that allows it.
 */
export function ExitModal({ n, onClose, a }: { n: ClientNetwork | null; onClose: () => void; a: NetworkActions }) {
  const { t } = useTranslation();
  const [device, setDevice] = useState('');
  const [scope, setScope] = useState<'all' | 'prefixes'>('all');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  // load the current setting each time the dialog opens
  if (n && opened !== n.id) {
    setOpened(n.id);
    setDevice(n.exit?.device ?? '');
    setScope(n.exit && !n.exit.all ? 'prefixes' : 'all');
    setText((n.exit?.prefixes || []).join('\n'));
  }
  if (!n && opened !== null) setOpened(null);
  const choices = n ? others(n).filter((m) => m.allow_exit || m.device === n.exit?.device) : [];
  const save = async () => {
    if (!n) return;
    setBusy(true);
    const prefixes = text.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
    const ok = await a.patch(n.id, { exit: device ? { device, all: scope === 'all', prefixes: scope === 'all' ? null : prefixes } : null });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Modal open={!!n} onClose={onClose} title={n ? `${t('net.exitVia')} · ${n.name}` : ''}
      footer={<>
        <Button onClick={onClose}>{t('app.cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={save}>{t('app.save')}</Button>
      </>}>
      <FormStack gap={16}>
        <FormGroup label={t('net.member')} hint={t('net.exitChoicesHint')}>
          <Select value={device} onChange={(e) => setDevice(e.target.value)}
            options={[{ value: '', label: t('net.exitNone') }, ...choices.map((m) => ({ value: m.device, label: `@${m.name}` }))]} />
        </FormGroup>
        {device && (
          <FormGroup label={t('net.exitScope')}>
            <SegmentedControl value={scope} onChange={setScope}
              items={[{ key: 'all', label: t('net.exitAll') }, { key: 'prefixes', label: t('net.exitScopePrefixes') }]} />
          </FormGroup>
        )}
        {device && scope === 'prefixes' && (
          <FormGroup label={t('net.exitScopePrefixes')} hint={t('net.exitPrefixesHint')}>
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} className="mono" />
          </FormGroup>
        )}
      </FormStack>
    </Modal>
  );
}

