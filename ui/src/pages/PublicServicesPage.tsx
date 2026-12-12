import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, Toggle, useToast } from '@hy2scale/ui';
import { getRendezvous, patchRendezvous, refreshPublicList, setNetworkPublic, type Rendezvous } from '@/api/rendezvous';

/**
 * Public rendezvous: whether client-network members may use public
 * services to find each other when they share no hy2scale node, and which
 * public-services list is in use. The services themselves stay in the API.
 */
export default function PublicServicesPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { data, error } = useQuery<Rendezvous>({ queryKey: ['rendezvous'], queryFn: getRendezvous, refetchInterval: 10000, retry: false });
  const [busy, setBusy] = useState(false);

  const refresh = () => qc.invalidateQueries({ queryKey: ['rendezvous'] });
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const run = (p: Promise<unknown>) => p.then(refresh).catch(fail);
  const when = (v: string | null) => (v ? new Date(v).toLocaleString() : '—');
  const check = async () => {
    setBusy(true);
    try { await refreshPublicList(); toast.success(t('pub.listChecked')); } catch (e) { fail(e); } finally { setBusy(false); refresh(); }
  };

  if (error && !data) {
    return <div className="hy-page pub-page" data-testid="public-page"><Card title={t('pub.title')}><div className="net-empty">{t('pub.unavailable')}</div></Card></div>;
  }
  if (!data) return <div className="hy-page pub-page" data-testid="public-page" />;
  const gh = data.github;

  return (
    <div className="hy-page pub-page" data-testid="public-page">
      <Card title={t('pub.title')} actions={
        <label className="net-switch">{t('pub.use')}
          <Toggle size="sm" checked={!data.never_public} aria-label={t('pub.use')}
            onChange={(e) => run(patchRendezvous({ never_public: !e.target.checked }))} /></label>
      }>
        <div className="pub-summary">
          <span>{t(data.never_public ? 'pub.offSummary' : 'pub.onSummary')}</span>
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
        <div className="pub-list" data-testid="pub-list-state">
          <span>
            {t(`pub.source.${gh.source}`)}
            {gh.sequence > 0 && <> · {t('pub.listState', { sequence: gh.sequence, expires: when(gh.expires) })}</>}
            {gh.local_error && <> · <span className="pub-error" title={gh.local_error}>{t('pub.localInvalid')}</span></>}
            {gh.last_check && <> · {t('pub.lastCheck', { time: when(gh.last_check) })}</>}
            {gh.error && <> · <span className="pub-error" title={gh.error}>{t('pub.health.failing')}</span></>}
          </span>
          <Button size="sm" loading={busy} data-testid="pub-list-check" onClick={check}>{t('pub.checkNow')}</Button>
        </div>
      </Card>
    </div>
  );
}
