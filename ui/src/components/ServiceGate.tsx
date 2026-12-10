import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Button, toast, IconPower, IconRotateCw } from '@hy2scale/ui';
import { getShellInfo, shellAction } from '@/api';
import { useLive } from '@/store/live';
import BrandLogo from '@/components/BrandLogo';
import PrefsMenu from '@/components/PrefsMenu';

/**
 * Shown instead of the app while the daemon cannot be reached: it is
 * not installed (first run), or not running.
 */
export default function ServiceGate() {
  const { t } = useTranslation();
  const err = useLive((s) => s.daemonError);
  const { data: info, refetch } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, refetchInterval: 3000 });
  const [busy, setBusy] = useState(false);
  const installed = info?.service.installed ?? false;

  const act = async (action: string) => {
    setBusy(true);
    try {
      await shellAction(action);
      await refetch();
    } catch (e: any) {
      toast.error(String(e.message || e));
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
        <div className="svc-title">{t(installed ? 'service.notRunning' : 'service.notInstalled')}</div>
        <div className="svc-msg">{t(installed ? 'service.notRunningHint' : 'service.notInstalledHint')}</div>
        {err && installed && <div className="svc-err">{err}</div>}
        <div className="svc-actions">
          {installed
            ? <Button variant="primary" icon={<IconRotateCw size={14} />} loading={busy} onClick={() => act('restart-service')}>{t('service.start')}</Button>
            : <Button variant="primary" icon={<IconPower size={14} />} loading={busy} onClick={() => act('install-service')}>{t('service.install')}</Button>}
        </div>
      </div>
    </div>
  );
}
