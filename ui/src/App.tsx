import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';

// The gateways are the roots of the network page (old links keep their state).
function ToNetwork() {
  const location = useLocation();
  return <Navigate to="/network" replace state={location.state} />;
}
// Connections and logs are the two sub-pages of Activity.
function ToActivity({ tab }: { tab: string }) {
  const location = useLocation();
  return <Navigate to="/activity" replace state={{ ...(location.state as object | null), tab }} />;
}
import { useLive } from '@/store/live';
import MainLayout from '@/components/MainLayout';
import ServiceGate from '@/components/ServiceGate';
import WindowBar from '@/shell/WindowBar';
import { inAppWindow } from '@/shell/native';

const OverviewPage = lazy(() => import('@/pages/OverviewPage'));
const NodesPage = lazy(() => import('@/pages/NodesPage'));
const MembersPage = lazy(() => import('@/pages/MembersPage'));
const RulesPage = lazy(() => import('@/pages/RulesPage'));
const ActivityPage = lazy(() => import('@/pages/ActivityPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));
const TrayPage = lazy(() => import('@/pages/TrayPage'));

export default function App() {
  const daemonDown = useLive((s) => s.daemonDown);
  const name = useLive((s) => s.status?.name);
  const ready = useLive((s) => s.status !== null);
  const tray = useLocation().pathname === '/tray';

  useEffect(() => {
    document.title = name ? `${name} - hy2scale` : 'hy2scale';
  }, [name]);

  // The tray popover is its own window: no title bar, no navigation.
  if (tray && ready) return <Suspense fallback={null}><TrayPage /></Suspense>;
  // Before the main window's layout: a bar with the window's controls only
  // (the app's window has no frame of its own on Windows).
  const bare = (body: React.ReactNode) => (inAppWindow()
    ? <div className="win-shell"><WindowBar bare /><div className="win-bare">{body}</div></div>
    : <>{body}</>);
  if (daemonDown) return bare(<ServiceGate />);
  if (!ready) return bare(<div className="app-boot"><span className="hy-spinner md" /></div>);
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
          <Route path="/activity" element={<ActivityPage />} />
          <Route path="/connections" element={<ToActivity tab="connections" />} />
          <Route path="/logs" element={<ToActivity tab="logs" />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
