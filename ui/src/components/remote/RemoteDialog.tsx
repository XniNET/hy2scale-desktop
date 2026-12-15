import { useTranslation } from 'react-i18next';
import { Button, Modal, SegmentedControl } from '@hy2scale/ui';
import { useLive } from '@/store/live';
import { useManage } from '@/hooks/useManage';
import { useRemote, type RemoteTab } from '@/store/remoteDialog';
import ManageTab from './ManageTab';
import AccessTab from './AccessTab';

/**
 * A node's remote dialog (hy2scale's RemoteModal): its management (sign-in,
 * panel, restart, upgrade) and what this device reaches through it (a
 * site, mapped ports), one node path at a time.
 */
export default function RemoteDialog() {
  const { t } = useTranslation();
  const path = useRemote((s) => s.path);
  const tab = useRemote((s) => s.tab);
  const show = useRemote((s) => s.show);
  const setTab = useRemote((s) => s.setTab);
  const gateways = useLive((s) => s.status?.gateways);
  const close = () => show(null);
  const { manage } = useManage(close);
  const hops = path ? path.split('/') : [];
  const name = hops[hops.length - 1] || '';
  // restricted access at the first hop: no management through it
  const gw = gateways?.find((g) => (g.actual || g.name) === hops[0]);
  const restricted = gw?.mode === 'restricted';
  return (
    <Modal open={!!path} onClose={close} wide title={t('remote.title', { node: path ?? '' })}
      footer={<><span className="spacer" /><Button onClick={close}>{t('app.close')}</Button></>}>
      {path && (
        <div className="rd" data-testid="remote-dialog">
          <SegmentedControl<RemoteTab> value={tab} onChange={setTab}
            items={[{ key: 'manage', label: t('remote.tabManage'), testId: 'remote-tab-manage' }, { key: 'access', label: t('remote.tabAccess'), testId: 'remote-tab-access' }]} />
          {tab === 'manage'
            ? <ManageTab key={path} path={path} name={name} restricted={restricted} onOpenPanel={() => manage(path)} />
            : <AccessTab key={path} path={path} onOpened={close} />}
        </div>
      )}
    </Modal>
  );
}
