import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, IconRotateCw, IconShield } from '@hy2scale/ui';
import { getShellInfo, shellAction } from '@/api';
import { showServiceError } from '@/components/ServiceError';
import { useLive } from '@/store/live';
import BrandLogo from '@/components/BrandLogo';
import InstallButton from '@/components/InstallButton';
import PrefsMenu from '@/components/PrefsMenu';
import { gateState, SERVICE_GRACE_MS } from '@/components/gateState';

/**
 * Shown instead of the app while the daemon cannot be reached: it is
 * not installed (first run), not running, or refusing this account. For
 * its first seconds an installed service is taken to be starting.
 */
export default function ServiceGate() {
  const { t } = useTranslation();
  const err = useLive((s) => s.daemonError);
  const { data: info, refetch } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, refetchInterval: 3000 });
  const [busy, setBusy] = useState(false);
  const [doing, setDoing] = useState<string | null>(null);
  const [waited, setWaited] = useState(0);
  useEffect(() => {
    const timer = setTimeout(() => setWaited(SERVICE_GRACE_MS), SERVICE_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  const state = gateState(info?.service, waited);

  const act = async (action: string) => {
    setBusy(true);
    setDoing(action);
    try {
      await shellAction(action);
      await refetch();
    } catch (e: any) {
      showServiceError(e);
    } finally {
      setBusy(false);
      setDoing(null);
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
        <div className="svc-title">{state === 'starting' && <span className="hy-spinner sm" />}{t(`service.${state}`)}</div>
        {state !== 'starting' && <div className="svc-msg">{t(`service.${state}Hint`)}</div>}
        {err && state === 'notRunning' && <div className="svc-err">{err}</div>}
        <div className="svc-actions">
          {state === 'denied' && <Button variant="primary" icon={<IconShield size={14} />} loading={busy} onClick={() => act('allow-account')}>{t('service.allow')}</Button>}
          {state === 'notRunning' && <>
            <Button variant="primary" icon={<IconRotateCw size={14} />} loading={busy} onClick={() => act('start-service')}>{t('service.start')}</Button>
            <Button disabled={busy} onClick={() => act('update-service')} data-testid="service-repair">{t('service.repair')}</Button>
          </>}
          {state === 'notInstalled' && (info?.os === 'windows' ? <>
            {/* Windows: install, or run without installing (portable) */}
            <InstallButton className="wel-btn primary svc-install" running={doing === 'install-app'} withApp onClick={() => act('install-app')} disabled={busy}>
              {t('welcome.run.install')}
            </InstallButton>
            <Button disabled={busy} onClick={() => act('run-portable')} data-testid="service-portable">{t('welcome.run.portable')}</Button>
          </> : (
            <InstallButton className="wel-btn primary svc-install" running={doing === 'install-service'} onClick={() => act('install-service')} disabled={busy}>
              {t('service.install')}
            </InstallButton>
          ))}
        </div>
      </div>
    </div>
  );
}
