import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge, Button, Card, FormGroup, FormStack, Input, Modal, Table, Toggle, useConfirm, useToast, type Column,
} from '@hy2scale/ui';
import {
  createNetwork, getNetworkCode, joinNetwork, leaveNetwork, patchNetwork, type ClientMember, type ClientNetwork, type ClientNetworkPatch,
} from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { copyToClipboard } from '@/utils/clipboard';
import { PathHops } from '@/components/flows/FlowCells';

/** How a member is reached, as the network page shows it. */
function MemberPath({ m }: { m: ClientMember }) {
  const { t } = useTranslation();
  if (!m.online || m.path === 'offline') return <span className="text-muted">{t('net.offline')}</span>;
  if (m.path === 'local') return <span>{t('net.thisDevice')}</span>;
  if (m.path === 'direct') return <Badge variant="green">{t('net.direct')}</Badge>;
  if (m.path === 'relayed' || !m.path) return <Badge variant="blue">{t('net.relayed')}</Badge>;
  return <PathHops path={m.path} />;
}

/**
 * The client networks this device has joined: one panel each, with its
 * members (devices that hold the same code). Members are reached as @name
 * in paths, like nodes.
 */
export default function NetworksSection() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { data: nets = [] } = useNetworks();
  const [dialog, setDialog] = useState<'create' | 'join' | 'invite' | null>(null);
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [created, setCreated] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ['networks'] });
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const patch = (id: string, p: ClientNetworkPatch) => patchNetwork(id, p).then(refresh).catch(fail);
  const openDialog = (d: 'create' | 'join') => { setName(''); setCode(''); setCreated(null); setDialog(d); };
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
    if (ok) leaveNetwork(n.id).then(refresh).catch(fail);
  };
  const copy = async (text: string) => { if (await copyToClipboard(text)) toast.success(t('net.copied')); };

  const columns: Column<ClientMember>[] = [
    { key: 'name', title: t('net.member'), render: (m) => (
      <span className="net-member"><span className={m.online ? 'net-dot on' : 'net-dot'} /><b>{m.path === 'local' ? m.name : `@${m.name}`}</b></span>
    ), sortValue: (m) => m.name },
    { key: 'ipv4', title: 'IPv4', render: (m) => <code className="net-addr" onClick={() => copy(m.ipv4)}>{m.ipv4}</code>, sortValue: (m) => m.ipv4 },
    { key: 'ipv6', title: 'IPv6', render: (m) => <code className="net-addr" onClick={() => copy(m.ipv6)}>{m.ipv6}</code>, defaultHidden: true },
    { key: 'path', title: t('net.path'), render: (m) => <MemberPath m={m} /> },
    { key: 'latency', title: t('net.latency'), render: (m) => (m.online && m.latency_ms != null ? <span className="mono">{m.latency_ms} ms</span> : '—'),
      sortValue: (m) => m.latency_ms ?? Infinity },
    { key: 'exit', title: t('net.exit'), render: (m) => (m.allow_exit ? <Badge variant="green">{t('net.exitAllowed')}</Badge> : <span className="text-muted">—</span>) },
  ];

  return (
    <>
      {nets.length === 0 && (
        <Card title={t('net.title')} actions={<>
          <Button size="sm" onClick={() => openDialog('join')}>{t('net.join')}</Button>
          <Button size="sm" variant="primary" onClick={() => openDialog('create')}>{t('net.create')}</Button>
        </>}>
          <div className="net-empty">{t('net.none')}</div>
        </Card>
      )}
      {nets.map((n, i) => (
        <div key={n.id} id={`net-${n.id}`} className="net-anchor"><Card title={<span className="net-title">{n.name}
          <Badge variant={n.enabled && n.state === 'online' ? 'green' : 'muted'}>{t(n.enabled ? `net.state.${n.state}` : 'net.disabled', { defaultValue: n.state })}</Badge></span>}
          count={n.members.length} noPadding
          actions={<>
            <label className="net-switch">{t('net.enabled')}
              <Toggle size="sm" checked={n.enabled} onChange={(e) => patch(n.id, { enabled: e.target.checked })} aria-label={t('net.enabled')} /></label>
            <label className="net-switch" title={t('net.allowExitHint')}>{t('net.allowExit')}
              <Toggle size="sm" checked={n.allow_exit} onChange={(e) => patch(n.id, { allow_exit: e.target.checked })} aria-label={t('net.allowExit')} /></label>
            {i === 0 && <>
              <Button size="sm" onClick={() => openDialog('join')}>{t('net.join')}</Button>
              <Button size="sm" onClick={() => openDialog('create')}>{t('net.create')}</Button>
            </>}
            <Button size="sm" onClick={() => invite(n)}>{t('net.invite')}</Button>
            <Button size="sm" variant="danger" onClick={() => leave(n)}>{t('net.leave')}</Button>
          </>}>
          <div className="net-info">
            <span>{t('net.thisDevice')}</span>
            <code className="net-addr" onClick={() => copy(n.ipv4)}>{n.ipv4}</code>
            <code className="net-addr" onClick={() => copy(n.ipv6)}>{n.ipv6}</code>
            <span className="text-muted">{n.ipv4_prefix} · {n.ipv6_prefix}</span>
          </div>
          <Table id={`net-${n.id}`} columns={columns} data={[...n.members].sort((a, b) => Number(b.path === 'local') - Number(a.path === 'local'))} rowKey={(m) => m.device} paginate={false}
            emptyText={t('net.noMembers')} />
        </Card></div>
      ))}

      <Modal open={dialog !== null} onClose={() => setDialog(null)} title={dialog === 'invite' ? `${t('net.invite')} · ${name}` : t(dialog === 'join' ? 'net.join' : 'net.create')}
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
    </>
  );
}
