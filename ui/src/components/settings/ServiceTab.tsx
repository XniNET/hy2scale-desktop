import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Card, DetailGrid, IconFolderOpen, IconRotateCw, IconTrash, SectionDivider, toast, useConfirm } from '@hy2scale/ui';
import { getShellInfo, getSystem, shellAction } from '@/api';
import { showServiceError } from '@/components/ServiceError';
import { useLive } from '@/store/live';
import { fmtClock, fmtSince } from '@/utils/time';

export default function ServiceTab() {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const status = useLive((s) => s.status);
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, refetchInterval: 5000 });
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem });
  const [busy, setBusy] = useState<string>('');

  const act = async (action: string, done: string) => {
    setBusy(action);
    try {
      await shellAction(action);
      toast.success(t(done));
      await qc.invalidateQueries({ queryKey: ['shell'] });
    } catch (e) {
      showServiceError(e);
    } finally {
      setBusy('');
    }
  };

  const restart = async () => {
    if (await confirm({ title: t('settings.restart'), message: t('settings.restartConfirm') })) act('restart-service', 'settings.restarted');
  };
  const repair = async () => {
    if (await confirm({ title: t('service.repair'), message: t('settings.repairConfirm') })) act('update-service', 'service.repaired');
  };
  const uninstall = async () => {
    if (await confirm({ title: t('settings.uninstall'), message: t('settings.uninstallConfirm'), danger: true })) act('uninstall-service', 'settings.uninstalled');
  };
  const reveal = async () => {
    try { await shellAction('reveal-config'); } catch (e) { toast.error(String((e as Error).message || e)); }
  };

  const svc = info?.service;
  const state = !svc ? null : !svc.installed
    ? <Badge variant="muted">{t('settings.svcMissing')}</Badge>
    : svc.running ? <Badge variant="green">{t('settings.svcRunning')}</Badge> : <Badge variant="red">{t('settings.svcStopped')}</Badge>;
  const rc = status?.reconcile;
  const dash = '—';

  return (
    <>
      <Card title={t('settings.service')}
        actions={svc?.installed ? (
          <>
            <Button size="sm" icon={<IconRotateCw size={14} />} loading={busy === 'restart-service'} onClick={restart} data-testid="svc-restart">{t('settings.restart')}</Button>
            {!svc.newer && <Button size="sm" loading={busy === 'update-service'} onClick={repair} data-testid="svc-repair">{svc.outdated ? t('service.update') : t('service.repair')}</Button>}
            <Button size="sm" variant="danger" icon={<IconTrash size={14} />} loading={busy === 'uninstall-service'} onClick={uninstall} data-testid="svc-uninstall">{t('settings.uninstall')}</Button>
          </>
        ) : undefined}>
        <DetailGrid variant="plain" items={[
          [t('settings.svcState'), state ?? dash],
          [t('settings.daemonVersion'), status?.version || sys?.version || dash],
          [t('settings.appVersion'), info?.version || dash],
          [t('about.core'), status?.core_version || sys?.core_version || dash],
          [t('settings.started'), status?.started ? <span title={fmtClock(status.started, true)}>{fmtSince(status.started)}</span> : dash],
          [t('settings.servicePath'), svc?.path || dash],
        ]} />
        <SectionDivider>{t('settings.configFile')}</SectionDivider>
        <div className="sys-path">
          <span className="sys-path-text mono" title={sys?.config_path}>{sys?.config_path || dash}</span>
          <Button size="sm" icon={<IconFolderOpen size={14} />} disabled={!sys?.config_path} onClick={reveal} data-testid="svc-reveal">{t('settings.reveal')}</Button>
        </div>
      </Card>
      <Card title={t('settings.keeper')}>
        <DetailGrid variant="plain" items={[
          [t('settings.applies'), rc ? rc.applies : dash],
          [t('settings.repairs'), rc ? rc.repairs : dash],
          // a zero time (never repaired) is no time
          [t('settings.lastRepair'), rc?.last_repair && !rc.last_repair.startsWith('0001-') ? fmtClock(rc.last_repair, true) : dash],
          [t('settings.lastReport'), rc?.last_report || dash],
          [t('settings.lastError'), rc?.last_error ? <span className="sys-err">{rc.last_error}</span> : dash],
        ]} />
      </Card>
    </>
  );
}
