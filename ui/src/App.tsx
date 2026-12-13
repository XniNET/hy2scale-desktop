import { lazy, Suspense, useEffect, type ComponentType } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

// The gateways are the roots of the network page (old links keep their state).
function ToNetwork() {
  const location = useLocation();
  return <Navigate to="/network" replace state={location.state} />;
}
// Connections and logs are the two sub-pages of Activity.
function ToActivity({ to }: { to: string }) {
  const location = useLocation();
  return <Navigate to={to} replace state={location.state} />;
}
import { useLive } from '@/store/live';
import MainLayout from '@/components/MainLayout';
import ServiceGate from '@/components/ServiceGate';
import WindowBar from '@/shell/WindowBar';
import { inAppWindow } from '@/shell/native';
import WelcomePage, { welcomeDone } from '@/pages/WelcomePage';

// Pages load on demand; a page whose file is gone (the app was rebuilt
// under an open window) reloads the window once instead of failing.
function page<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  pageLoaders.push(load);
  return lazy(() => load().catch((e) => {
    if (!sessionStorage.getItem('hy-reloaded')) { sessionStorage.setItem('hy-reloaded', '1'); location.reload(); }
    throw e;
  }));
}
const pageLoaders: (() => Promise<unknown>)[] = [];
const OverviewPage = page(() => import('@/pages/OverviewPage'));
const NodesPage = page(() => import('@/pages/NodesPage'));
const MembersPage = page(() => import('@/pages/MembersPage'));
const RulesPage = page(() => import('@/pages/RulesPage'));
const ActivityPage = page(() => import('@/pages/ActivityPage'));
const SettingsPage = page(() => import('@/pages/SettingsPage'));
const TrayPage = page(() => import('@/pages/TrayPage'));

export default function App() {
  const daemonDown = useLive((s) => s.daemonDown);
  const name = useLive((s) => s.status?.name);
  const ready = useLive((s) => s.status !== null);
  const path = useLocation().pathname;
  const tray = path === '/tray';
  const navigate = useNavigate();

  useEffect(() => {
    document.title = name ? `${name} - hy2scale` : 'hy2scale';
  }, [name]);
  // once the window is up, fetch every page ahead so opening one is instant
  useEffect(() => {
    sessionStorage.removeItem('hy-reloaded');
    const idle = (window as Window & { requestIdleCallback?: (f: () => void) => void }).requestIdleCallback ?? ((f: () => void) => setTimeout(f, 800));
    idle(() => { for (const load of pageLoaders) load().catch(() => {}); });
  }, []);

  // The tray popover is its own window: no title bar, no navigation.
  if (tray && ready) return <Suspense fallback={null}><TrayPage /></Suspense>;
  // Before the main window's layout: a bar with the window's controls only
  // (the app's window has no frame of its own on Windows).
  const bare = (body: React.ReactNode) => (inAppWindow()
    ? <div className="win-shell"><WindowBar bare /><div className="win-bare">{body}</div></div>
    : <>{body}</>);
  if (daemonDown) return bare(<ServiceGate />);
  if (!ready) return bare(<div className="app-boot"><span className="hy-spinner md" /></div>);
  // the first time the app opens (and whenever /welcome is opened on purpose)
  if (path === '/welcome' || !welcomeDone()) {
    return bare(<WelcomePage replay={path === '/welcome'} onDone={(to) => navigate(to ?? '/overview', { replace: true })} />);
  }
  return (
    <MainLayout>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/overview" element={<OverviewPage />} />
          <Route path="/gateways" element={<ToNetwork />} />
          <Route path="/network" element={<NodesPage />} />
          <Route path="/nodes" element={<Navigate to="/network" replace />} />
          <Route path="/members" element={<MembersPage />} />
          <Route path="/rules" element={<RulesPage />} />
          <Route path="/activity/*" element={<ActivityPage />} />
          <Route path="/connections" element={<ToActivity to="/activity" />} />
          <Route path="/logs" element={<ToActivity to="/activity/logs" />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
