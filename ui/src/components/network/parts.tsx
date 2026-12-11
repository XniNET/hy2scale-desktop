import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge, Button, FormGroup, FormStack, Input, Modal, SegmentedControl, Select, Textarea, Toggle, useConfirm, useToast,
} from '@hy2scale/ui';
import {
  createNetwork, getNetworkCode, joinNetwork, leaveNetwork, patchNetwork,
  type ClientMember, type ClientNetwork, type ClientNetworkPatch,
} from '@/api';
import { copyToClipboard } from '@/utils/clipboard';
import { PathHops } from '@/components/flows/FlowCells';

/** How a member is reached. */
export function MemberPath({ m }: { m: ClientMember }) {
  const { t } = useTranslation();
  if (!m.online || m.path === 'offline') return <span className="text-muted">{t('net.offline')}</span>;
  if (m.path === 'local') return <span>{t('net.thisDevice')}</span>;
  if (m.path === 'direct') return <Badge variant="green">{t('net.direct')}</Badge>;
  if (m.path === 'relayed' || !m.path) return <Badge variant="blue">{t('net.relayed')}</Badge>;
  return <PathHops path={m.path} />;
}

export type NetworkActions = ReturnType<typeof useNetworkActions>;

/**
 * Create, join, invite, change and leave client networks, with the
 * dialogs that go with them (render `dialogs` once).
 */
export function useNetworkActions() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [dialog, setDialog] = useState<'create' | 'join' | 'invite' | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ['networks'] });
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const patch = (id: string, p: ClientNetworkPatch) => patchNetwork(id, p).then(refresh).then(() => true).catch((e) => { fail(e); return false; });
  const open = (d: 'create' | 'join') => { setName(''); setCode(''); setCreated(null); setDialog(d); };
  const submit = async () => {
    if (!name.trim() || (dialog === 'join' && !code.trim())) return;
    setBusy(true);
    try {
      if (dialog === 'create') { const r = await createNetwork(name.trim()); setCreated(r.code); }
      else { await joinNetwork(name.trim(), code.trim()); setDialog(null); }
      await refresh();
    } catch (e) { fail(e); } finally { setBusy(false); }
  };
  const invite = (n: ClientNetwork) => getNetworkCode(n.id)
    .then((r) => { setName(n.name); setCreated(r.code); setDialog('invite'); })
    .catch(fail);
  const leave = async (n: ClientNetwork) => {
    const ok = await confirm({ title: t('net.leave'), message: t('net.leaveConfirm', { name: n.name }), danger: true,
      confirmText: t('net.leave'), cancelText: t('app.cancel') });
    if (ok) return leaveNetwork(n.id).then(refresh).then(() => true).catch((e) => { fail(e); return false; });
    return false;
  };
  const copy = async (text: string) => { if (await copyToClipboard(text)) toast.success(t('net.copied')); };

  const dialogs = (
    <Modal open={dialog !== null} onClose={() => setDialog(null)}
      title={dialog === 'invite' ? `${t('net.invite')} · ${name}` : t(dialog === 'join' ? 'net.join' : 'net.create')}
      footer={created ? <Button variant="primary" onClick={() => setDialog(null)}>{t('app.close')}</Button> : <>
        <Button onClick={() => setDialog(null)}>{t('app.cancel')}</Button>
        <Button variant="primary" loading={busy} onClick={submit}>{t(dialog === 'join' ? 'net.join' : 'net.create')}</Button>
      </>}>
      {created ? (
        <FormStack gap={12}>
          <FormGroup label={t('net.code')} hint={t('net.codeHint')}>
            <div className="input-with-action">
              <Input value={created} readOnly className="mono" />
              <Button onClick={() => copy(created)}>{t('net.copy')}</Button>
            </div>
          </FormGroup>
        </FormStack>
      ) : (
        <FormStack gap={16}>
          <FormGroup label={t('net.name')} hint={t('net.nameHint')}>
            <Input value={name} onChange={(e) => setName(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} maxLength={63} autoFocus
              onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
          </FormGroup>
          {dialog === 'join' && (
            <FormGroup label={t('net.code')}>
              <Input value={code} onChange={(e) => setCode(e.target.value)} className="mono"
                onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} />
            </FormGroup>
          )}
        </FormStack>
      )}
    </Modal>
  );

  return { create: () => open('create'), join: () => open('join'), invite, leave, patch, copy, dialogs };
}

/** The switches and buttons of one network. */
export function NetworkTools({ n, a, extra }: { n: ClientNetwork; a: NetworkActions; extra?: ReactNode }) {
  const { t } = useTranslation();
  return <>
    <label className="net-switch">{t('net.enabled')}
      <Toggle size="sm" checked={n.enabled} onChange={(e) => a.patch(n.id, { enabled: e.target.checked })} aria-label={t('net.enabled')} /></label>
    <label className="net-switch" title={t('net.allowExitHint')}>{t('net.allowExit')}
      <Toggle size="sm" checked={n.allow_exit} onChange={(e) => a.patch(n.id, { allow_exit: e.target.checked })} aria-label={t('net.allowExit')} /></label>
    <label className="net-switch" title={t('net.allowRelayHint')}>{t('net.allowRelay')}
      <Toggle size="sm" checked={!!n.allow_relay} onChange={(e) => a.patch(n.id, { allow_relay: e.target.checked })} aria-label={t('net.allowRelay')} /></label>
    {extra}
    <Button size="sm" onClick={() => a.invite(n)}>{t('net.invite')}</Button>
    <Button size="sm" variant="danger" onClick={() => a.leave(n)}>{t('net.leave')}</Button>
  </>;
}

export function NetworkTitle({ n }: { n: ClientNetwork }) {
  const { t } = useTranslation();
  const status = n.state === 'waiting_for_room' && n.reason
    ? t(`net.state.${n.reason}`, { defaultValue: t('net.state.waiting_for_room') })
    : t(`net.state.${n.state}`, { defaultValue: t('net.state.waiting_for_room') });
  return <span className="net-title">{n.name}
    <Badge variant={n.enabled && n.state === 'online' ? 'green' : 'muted'}>{n.enabled ? status : t('net.disabled')}</Badge></span>;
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
export const onlineCount = (n: ClientNetwork) => others(n).filter((m) => m.online).length;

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

/** One member's details. */
export function memberFields(m: ClientMember, t: (k: string) => string, copy: (s: string) => void) {
  const addr = (v: string) => <code className="net-addr" onClick={() => copy(v)}>{v}</code>;
  return [
    { key: 'path', label: t('net.path'), value: <MemberPath m={m} /> },
    { key: 'lat', label: t('net.latency'), value: m.online && m.latency_ms != null && m.path !== 'local' ? `${m.latency_ms} ms` : '—' },
    { key: 'v4', label: 'IPv4', value: addr(m.ipv4) },
    { key: 'v6', label: 'IPv6', value: addr(m.ipv6) },
    { key: 'exit', label: t('net.exit'), value: m.allow_exit ? t('net.exitAllowed') : '—' },
    { key: 'relay', label: t('net.relay'), value: m.allow_relay ? t('net.exitAllowed') : '—' },
    { key: 'seen', label: t('net.lastSeen'), value: m.last_seen ? new Date(m.last_seen).toLocaleString() : '—' },
    { key: 'dev', label: t('net.device'), value: <code className="net-addr" title={m.device} onClick={() => copy(m.device)}>{m.device.slice(0, 16)}</code> },
  ];
}
