import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, IconRotateCw, toast } from '@hy2scale/ui';
import { getShellInfo, shellAction } from '@/api';
import { showServiceError } from '@/components/ServiceError';
import { useUpdating } from '@/store/updating';

/** Shown above the page while the running service is not the app's version:
 * an older one is updated; beside a newer one (this is an old copy) the
 * installed app opens instead. */
export default function ServiceUpdateBar() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, refetchInterval: 30000 });
  const [busy, setBusy] = useState(false);
  const updating = useUpdating((s) => !!s.version);
  const { outdated, newer } = info?.service ?? {};
  if (!info || (!outdated && !newer) || updating) return null;
  const openInstalled = async () => {
    setBusy(true);
    try {
      await shellAction('keep-installed'); // this copy closes
    } catch (e) {
      showServiceError(e);
      setBusy(false);
    }
  };
  const update = async () => {
    setBusy(true);
    try {
      await shellAction('update-service');
      toast.success(t('service.updated'));
      await qc.invalidateQueries({ queryKey: ['shell'] });
    } catch (e) {
      showServiceError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="svc-update-bar" data-testid="service-update-bar">
      <span>{t('service.outdated', { service: info.service.version, app: info.version })}</span>
      {outdated && <Button size="sm" variant="primary" icon={<IconRotateCw size={14} />} loading={busy} onClick={update} data-testid="service-update">{t('service.update')}</Button>}
      {newer && info.os === 'windows' && <Button size="sm" variant="primary" loading={busy} onClick={openInstalled} data-testid="service-open-installed">{t('service.openInstalled')}</Button>}
    </div>
  );
}
