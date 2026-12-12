import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge, Button, Card, FormGroup, FormStack, Input, Modal, Table, Toggle, useConfirm, useToast, type Column,
} from '@hy2scale/ui';
import {
  addEndpoint, getRendezvous, patchRendezvous, refreshPublicList, removeEndpoint, setEndpointEnabled, setNetworkPublic,
  type GitHubAddress, type Rendezvous, type RendezvousEndpoint, type RendezvousKind,
} from '@/api/rendezvous';
import { AreaList, useLayout } from '@/shell/area';

const KINDS: RendezvousKind[] = ['dht', 'nostr', 'mqtt', 'stun'];

/**
 * Public services that help client-network members find each other and
 * punch through NATs when they share no hy2scale node. Endpoints whose
 * operators have not allowed this use stay off in release builds.
 */
export default function PublicServicesPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const console_ = useLayout() === 'console';
  const { data, error } = useQuery<Rendezvous>({ queryKey: ['rendezvous'], queryFn: getRendezvous, refetchInterval: 10000, retry: false });
  const [kind, setKind] = useState<RendezvousKind | 'github' | 'all'>('all');
  const [adding, setAdding] = useState<'nostr' | 'mqtt' | null>(null);
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ['rendezvous'] });
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const run = (p: Promise<unknown>) => p.then(refresh).catch(fail);
  const release = data?.permission_mode !== 'dev';
  const locked = (e: RendezvousEndpoint) => (e.status === 'needs_permission' && release) || !!e.denied;

  const health = (e: RendezvousEndpoint) => {
    if (!e.enabled || data?.never_public) return <span className="text-muted">—</span>;
    if (!e.health) return <span className="text-muted">{t('pub.health.unused')}</span>;
    if (e.health.error) return <span className="pub-error" title={e.health.error}>{t('pub.health.failing')}</span>;
    return <span className="mono">{e.health.latency_ms != null ? `${e.health.latency_ms} ms` : t('pub.health.ok')}</span>;
  };
  const columns: Column<RendezvousEndpoint>[] = [
    { key: 'address', title: t('pub.endpoint'), render: (e) => (
      <span className="pub-endpoint"><code>{e.address}</code>{e.custom && <Badge variant="muted">{t('pub.custom')}</Badge>}</span>
    ), sortValue: (e) => e.address },
    { key: 'status', title: t('pub.status'), render: (e) => (e.denied
      ? <Badge variant="red">{t('pub.denied')}</Badge>
      : e.status === 'allowed' ? <Badge variant="green">{t('pub.allowed')}</Badge>
        : <Badge variant="orange">{t('pub.needsPermission')}</Badge>) },
    { key: 'health', title: t('pub.health.title'), render: health },
    { key: 'last', title: t('pub.lastOk'), render: (e) => (e.health?.last_ok ? <span className="mono">{new Date(e.health.last_ok).toLocaleTimeString()}</span> : '—'), defaultHidden: true },
    { key: 'enabled', title: t('pub.enabled'), render: (e) => (
      <span className="pub-toggle" title={locked(e) ? t(e.denied ? 'pub.deniedHint' : 'pub.needsPermissionHint') : undefined}>
        <Toggle size="sm" checked={e.enabled && !locked(e)} disabled={locked(e) || data?.never_public}
          aria-label={e.address} onChange={(ev) => run(setEndpointEnabled(e.id, ev.target.checked))} />
        {e.custom && (
          <Button size="sm" variant="ghost" onClick={async () => {
            if (await confirm({ title: t('pub.remove'), message: t('pub.removeConfirm', { address: e.address }), danger: true, confirmText: t('pub.remove'), cancelText: t('app.cancel') })) run(removeEndpoint(e.id));
          }}>{t('pub.remove')}</Button>
        )}
      </span>
    ) },
  ];

  const save = async () => {
    if (!adding || !address.trim() || busy) return;
    setBusy(true);
    try { await addEndpoint(adding, address.trim()); setAdding(null); setAddress(''); await refresh(); } catch (e) { fail(e); } finally { setBusy(false); }
  };

  const endpoints = data?.endpoints ?? [];
  const shown = KINDS.filter((k) => kind === 'all' || k === kind);
  const github = data?.github;
  const count = (k: RendezvousKind) => endpoints.filter((e) => e.kind === k && e.enabled && !locked(e)).length;

  return (
    <div className="hy-page pub-page" data-testid="public-page">
      <AreaList title={t('nav.public')}
        groups={[{ key: 'kinds', items: [
          { key: 'all', label: t('pub.all'), meta: String(endpoints.length), active: kind === 'all', onClick: () => setKind('all') },
          ...KINDS.map((k) => ({ key: k, label: t(`pub.kind.${k}`), meta: `${count(k)}/${endpoints.filter((e) => e.kind === k).length}`, active: kind === k, onClick: () => setKind(k) })),
          { key: 'github', label: t('pub.kind.github'), meta: github ? t(`pub.sourceShort.${github.source}`) : '—', active: kind === 'github', onClick: () => setKind('github') },
        ] }]} />

      {error && !data && <Card title={t('nav.public')}><div className="net-empty">{t('pub.unavailable')}</div></Card>}
      {data && (
        <>
          <Card title={t('pub.title')} actions={
            <label className="net-switch">{t('pub.use')}
              <Toggle size="sm" checked={!data.never_public} aria-label={t('pub.use')}
                onChange={(e) => run(patchRendezvous({ never_public: !e.target.checked }))} /></label>
          }>
            <div className="pub-summary">
              <span>{t(data.never_public ? 'pub.offSummary' : 'pub.onSummary')}</span>
              <Badge variant={release ? 'muted' : 'orange'}>{t(release ? 'pub.release' : 'pub.dev')}</Badge>
            </div>
            {data.networks.length > 0 && (
              <div className="pub-networks">
                <span className="text-muted">{t('pub.networks')}</span>
                {data.networks.map((n) => (
                  <label key={n.id} className="net-switch">{n.name}
                    <Toggle size="sm" checked={n.public} disabled={data.never_public} aria-label={n.name}
                      onChange={(e) => run(setNetworkPublic(n.id, e.target.checked))} /></label>
                ))}
              </div>
            )}
          </Card>

          {(kind === 'all' || kind === 'github') && (
            <GitHubCard data={data} onRefresh={async () => {
              try { await refreshPublicList(); toast.success(t('pub.listChecked')); } catch (e) { fail(e); } finally { refresh(); }
            }} />
          )}

          {shown.map((k) => (
            <Card key={k} title={t(`pub.kind.${k}`)} count={endpoints.filter((e) => e.kind === k).length} noPadding
              actions={!console_ || kind !== 'all' ? (k === 'nostr' || k === 'mqtt') && (
                <Button size="sm" onClick={() => { setAddress(''); setAdding(k); }}>{t('pub.add')}</Button>
              ) : undefined}>
              <div className="pub-hint">{t(`pub.kindHint.${k}`)}</div>
              <Table id={`pub-${k}`} columns={columns} paginate={false} rowKey={(e) => e.id}
                data={endpoints.filter((e) => e.kind === k)} emptyText={t('pub.none')} />
            </Card>
          ))}
        </>
      )}

      <Modal open={adding !== null} onClose={() => { if (!busy) setAdding(null); }}
        title={adding ? `${t('pub.add')} · ${t(`pub.kind.${adding}`)}` : ''}
        footer={<>
          <Button disabled={busy} onClick={() => setAdding(null)}>{t('app.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={save}>{t('pub.add')}</Button>
        </>}>
        <FormStack gap={14}>
          <FormGroup label={t('pub.address')} hint={t(adding === 'mqtt' ? 'pub.mqttHint' : 'pub.nostrHint')}>
            <Input value={address} onChange={(e) => setAddress(e.target.value)} className="mono" autoFocus
              placeholder={adding === 'mqtt' ? 'mqtts://broker.example:8883' : 'wss://relay.example'}
              onKeyDown={(e) => { if (e.key === 'Enter') save(); }} />
          </FormGroup>
        </FormStack>
      </Modal>
    </div>
  );
}

/** GitHub: where the signed public-services list is fetched from. */
function GitHubCard({ data, onRefresh }: { data: Rendezvous; onRefresh: () => Promise<void> }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const gh = data.github;
  const when = (v: string | null) => (v ? new Date(v).toLocaleString() : '—');
  // An error older than the newest success in the list was not retried
  // since: not checked lately, rather than failing.
  const newestOk = gh.raw.reduce((m, a) => Math.max(m, a.health?.last_ok ? Date.parse(a.health.last_ok) : 0), 0);
  const stale = (a: GitHubAddress) => {
    const tried = a.health?.checked ? Date.parse(a.health.checked) : 0;
    return newestOk > 0 && tried < newestOk;
  };
  const columns: Column<GitHubAddress>[] = [
    { key: 'address', title: t('pub.endpoint'), render: (a) => (
      <span className="pub-endpoint"><code>{a.origin ? 'raw.githubusercontent.com' : a.address}</code>{a.origin && <Badge variant="muted">{t('pub.origin')}</Badge>}</span>
    ) },
    { key: 'health', title: t('pub.health.title'), render: (a) => {
      if (!a.health) return <span className="text-muted">{t('pub.health.unused')}</span>;
      if (a.health.error) {
        return stale(a)
          ? <span className="text-muted" title={a.health.error}>{t('pub.health.stale')}</span>
          : <span className="pub-error" title={a.health.error}>{t('pub.health.failing')}</span>;
      }
      return <span className="mono">{a.health.latency_ms != null ? `${a.health.latency_ms} ms` : t('pub.health.ok')}</span>;
    } },
    { key: 'last', title: t('pub.lastOk'), render: (a) => (a.health?.last_ok ? <span className="mono">{new Date(a.health.last_ok).toLocaleTimeString()}</span> : '—') },
  ];
  return (
    <Card title={t('pub.kind.github')} count={gh.raw.length} noPadding
      actions={<Button size="sm" loading={busy} data-testid="pub-list-check"
        onClick={async () => { setBusy(true); try { await onRefresh(); } finally { setBusy(false); } }}>{t('pub.checkNow')}</Button>}>
      <div className="pub-hint" data-testid="pub-list-state">
        {t(`pub.source.${gh.source}`)}
        {gh.sequence > 0 && <> · {t('pub.listState', { sequence: gh.sequence, expires: when(gh.expires) })}</>}
        {gh.local_error && <> · <span className="pub-error" title={gh.local_error}>{t('pub.localInvalid')}</span></>}
        {gh.last_check && <> · {t('pub.lastCheck', { time: when(gh.last_check) })}</>}
        {gh.error && <> · <span className="pub-error" title={gh.error}>{t('pub.health.failing')}</span></>}
      </div>
      <Table id="pub-github" columns={columns} paginate={false} rowKey={(a) => a.address} data={gh.raw} emptyText={t('pub.none')} />
    </Card>
  );
}
