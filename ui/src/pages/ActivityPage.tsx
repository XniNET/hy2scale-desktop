import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import ConnectionsPage from '@/pages/ConnectionsPage';
import LogsPage from '@/pages/LogsPage';
import { AreaList, useLayout } from '@/shell/area';
import { useNavCycle } from '@/store/navCycle';

/**
 * Activity: the connections (/activity) or the logs (/activity/logs). In
 * the tabs layout the title bar's Activity button switches between them;
 * in the console layout the area panel lists both.
 */
export default function ActivityPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const logs = useLocation().pathname.startsWith('/activity/logs');
  const console_ = useLayout() === 'console';
  useNavCycle('activity', [{ key: 'connections', label: t('nav.connections') }, { key: 'logs', label: t('nav.logs') }],
    logs ? 'logs' : 'connections', (k) => navigate(k === 'logs' ? '/activity/logs' : '/activity'), true);
  return (
    <>
      {console_ && (
        <AreaList page title={t('nav.activity')} groups={[{ key: 'sub', items: [
          { key: 'connections', label: t('nav.connections'), active: !logs, onClick: () => navigate('/activity') },
          { key: 'logs', label: t('nav.logs'), active: logs, onClick: () => navigate('/activity/logs') },
        ] }]} />
      )}
      {logs ? <LogsPage /> : <ConnectionsPage />}
    </>
  );
}
