import { type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  AppLayout, Sidebar, Topbar, useStoredState, boolCodec, type IconComponent,
  IconLayoutDashboard, IconWaypoints, IconSplit, IconServer, IconScrollText, IconSettings, IconList, IconNetwork,
  IconWrench, IconArrowLeftRight,
} from '@hy2scale/ui';
import { usePageViewStore, isTopoPage } from '@/store/pageView';
import { useLive } from '@/store/live';
import BrandLogo from '@/components/BrandLogo';
import ServiceUpdateBar from '@/components/ServiceUpdateBar';
import ConnectSwitch from '@/components/ConnectSwitch';
import PrefsMenu from '@/components/PrefsMenu';

// Sidebar icons: one per page, matching what the page manages.
const icons: Record<string, IconComponent> = {
  overview: IconLayoutDashboard,
  gateways: IconServer,       // the nodes this device signs in to
  nodes: IconWaypoints,       // the node tree they expose
  rules: IconSplit,           // where traffic goes
  connections: IconArrowLeftRight,
  logs: IconScrollText,
  tools: IconWrench,
  settings: IconSettings,
};

const navGroups: { key: string; label?: string; items: string[] }[] = [
  { key: 'main', items: ['overview'] },
  { key: 'network', label: 'nav.groupNetwork', items: ['gateways', 'nodes', 'rules'] },
  { key: 'activity', label: 'nav.groupActivity', items: ['connections', 'logs'] },
];
const bottomNav = ['tools', 'settings'];
export const navPaths: Record<string, string> = {
  overview: '/overview', gateways: '/gateways', nodes: '/nodes', rules: '/rules',
  connections: '/connections', logs: '/logs', tools: '/tools', settings: '/settings',
};
const navKeys = Object.keys(navPaths);

const COLLAPSE_KEY = 'hy-sidebar-collapsed';

export default function MainLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const status = useLive((s) => s.status);
  const [collapsed, setCollapsed] = useStoredState(COLLAPSE_KEY, false, boolCodec);
  const activePage = navKeys.find((k) => location.pathname.startsWith(navPaths[k])) || 'overview';
  const views = usePageViewStore((s) => s.views);
  const toggleView = usePageViewStore((s) => s.toggle);
  const switchable = isTopoPage(activePage);
  const view = switchable ? views[activePage] : 'list';
  const pageTitle = switchable ? (
    <button type="button" className="hy-view-switch" data-testid="view-switch"
      title={t(view === 'topo' ? 'app.viewList' : 'app.viewTopo')} onClick={() => toggleView(activePage)}>
      {t(`nav.${activePage}`)}
      {view === 'topo' ? <IconList /> : <IconNetwork />}
    </button>
  ) : t(`nav.${activePage}`);

  const navItem = (key: string) => {
    const Icon = icons[key];
    return { key, label: t(`nav.${key}`), icon: <Icon /> };
  };

  return (
    <AppLayout
      full={view === 'topo'}
      sidebarCollapsed={collapsed}
      sidebar={
        <Sidebar
          sections={navGroups.map((g) => ({ key: g.key, label: g.label ? t(g.label) : undefined, items: g.items.map(navItem) }))}
          bottomItems={bottomNav.map(navItem)}
          activeKey={activePage}
          onSelect={(key) => { if (navPaths[key]) navigate(navPaths[key]); }}
          collapsed={collapsed}
          onToggleCollapse={() => setCollapsed((v) => !v)}
          toggleLabel={t(collapsed ? 'app.expandNav' : 'app.collapseNav')}
          logo={
            <>
              <BrandLogo />
              <div>
                <div className="hy-brand">HY2 SCALE</div>
                {status?.version && <span className="version-badge" title={`core ${status.core_version}`}>v{status.version}</span>}
              </div>
            </>
          }
          header={<ConnectSwitch />}
        />
      }
      topbar={
        <Topbar title={pageTitle}>
          <div className="spacer" />
          {status?.name && (
            <button type="button" className="device-badge" title={t('app.deviceName')} data-testid="device-badge"
              onClick={() => navigate('/settings')}>{status.name}</button>
          )}
          <PrefsMenu />
        </Topbar>
      }
    >
      <ServiceUpdateBar />
      <div className="page-enter" key={activePage}>
        {children}
      </div>
    </AppLayout>
  );
}
