import { IconArrowLeftRight, IconScrollText } from '@hy2scale/ui';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import ConnectionsPage from '@/pages/ConnectionsPage';
import LogsPage from '@/pages/LogsPage';
import { AreaList, useLayout } from '@/shell/area';
import { useNavCycle } from '@/store/navCycle';
import { useStaggerIn } from '@/shell/stagger';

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
  // a switch between the two comes in like a page: the connections block by
  // block and row by row, the logs as a whole (client layout); the console
  // layout fades the new one in
  const sub = useRef<HTMLDivElement>(null);
  useStaggerIn(sub, logs ? 'logs' : 'connections', !console_, logs ? ':scope > *' : undefined);
  return (
    <>
      {console_ && (
        <AreaList page title={t('nav.activity')} groups={[{ key: 'sub', items: [
          { key: 'connections', label: t('nav.connections'), lead: <IconArrowLeftRight size={14} />, active: !logs, onClick: () => navigate('/activity') },
          { key: 'logs', label: t('nav.logs'), lead: <IconScrollText size={14} />, active: logs, onClick: () => navigate('/activity/logs') },
        ] }]} />
      )}
      <div ref={sub} key={logs ? 'logs' : 'connections'} className={console_ ? 'act-sub act-fade' : 'act-sub'}>
        {logs ? <LogsPage /> : <ConnectionsPage />}
      </div>
    </>
  );
}
