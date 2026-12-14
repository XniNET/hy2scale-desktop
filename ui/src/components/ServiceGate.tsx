import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, IconPower, IconRotateCw, IconShield } from '@hy2scale/ui';
import { getShellInfo, shellAction } from '@/api';
import { showServiceError } from '@/components/ServiceError';
import { useLive } from '@/store/live';
import BrandLogo from '@/components/BrandLogo';
import PrefsMenu from '@/components/PrefsMenu';

/**
 * Shown instead of the app while the daemon cannot be reached: it is
 * not installed (first run), not running, or refusing this account.
 */
export default function ServiceGate() {
  const { t } = useTranslation();
  const err = useLive((s) => s.daemonError);
  const { data: info, refetch } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, refetchInterval: 3000 });
  const [busy, setBusy] = useState(false);
  const installed = info?.service.installed ?? false;
  const denied = installed && (info?.service.denied ?? false);
  const state = denied ? 'denied' : installed ? 'notRunning' : 'notInstalled';

  const act = async (action: string) => {
    setBusy(true);
    try {
      await shellAction(action);
      await refetch();
    } catch (e: any) {
      showServiceError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="svc-gate">
      <div className="svc-card" data-testid="service-gate">
        <div className="svc-head">
          <BrandLogo size={32} />
          <span className="hy-brand">HY2 SCALE</span>
          <div className="spacer" />
          <PrefsMenu />
        </div>
        <div className="svc-title">{t(`service.${state}`)}</div>
        <div className="svc-msg">{t(`service.${state}Hint`)}</div>
        {err && state === 'notRunning' && <div className="svc-err">{err}</div>}
        <div className="svc-actions">
          {state === 'denied' && <Button variant="primary" icon={<IconShield size={14} />} loading={busy} onClick={() => act('allow-account')}>{t('service.allow')}</Button>}
          {state === 'notRunning' && <>
            <Button variant="primary" icon={<IconRotateCw size={14} />} loading={busy} onClick={() => act('start-service')}>{t('service.start')}</Button>
            <Button disabled={busy} onClick={() => act('update-service')} data-testid="service-repair">{t('service.repair')}</Button>
          </>}
          {state === 'notInstalled' && (info?.os === 'windows' ? <>
            {/* Windows: install, or run without installing (portable) */}
            <Button variant="primary" icon={<IconPower size={14} />} loading={busy} onClick={() => act('install-app')}>{t('welcome.run.install')}</Button>
            <Button disabled={busy} onClick={() => act('run-portable')} data-testid="service-portable">{t('welcome.run.portable')}</Button>
          </> : <Button variant="primary" icon={<IconPower size={14} />} loading={busy} onClick={() => act('install-service')}>{t('service.install')}</Button>)}
        </div>
      </div>
    </div>
  );
}
