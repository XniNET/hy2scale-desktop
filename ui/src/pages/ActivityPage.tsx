import { useTranslation } from 'react-i18next';
import TabbedPage from '@/components/TabbedPage';
import ConnectionsPage from '@/pages/ConnectionsPage';
import LogsPage from '@/pages/LogsPage';

/** Activity: the connections and the logs, as two sub-pages. */
export default function ActivityPage() {
  const { t } = useTranslation();
  return (
    <TabbedPage title={t('nav.activity')} tabs={[
      { key: 'connections', label: t('nav.connections'), render: () => <ConnectionsPage /> },
      { key: 'logs', label: t('nav.logs'), render: () => <LogsPage /> },
    ]} />
  );
}
