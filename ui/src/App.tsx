import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { useLive } from '@/store/live';
import MainLayout from '@/components/MainLayout';
import ServiceGate from '@/components/ServiceGate';

const OverviewPage = lazy(() => import('@/pages/OverviewPage'));
const GatewaysPage = lazy(() => import('@/pages/GatewaysPage'));
const NodesPage = lazy(() => import('@/pages/NodesPage'));
const RulesPage = lazy(() => import('@/pages/RulesPage'));
const ConnectionsPage = lazy(() => import('@/pages/ConnectionsPage'));
const LogsPage = lazy(() => import('@/pages/LogsPage'));
const ToolsPage = lazy(() => import('@/pages/ToolsPage'));
const SettingsPage = lazy(() => import('@/pages/SettingsPage'));

export default function App() {
  const daemonDown = useLive((s) => s.daemonDown);
  const name = useLive((s) => s.status?.name);
  const ready = useLive((s) => s.status !== null);

  useEffect(() => {
    document.title = name ? `${name} - hy2scale` : 'hy2scale';
  }, [name]);

  if (daemonDown) return <ServiceGate />;
  if (!ready) return <div className="app-boot"><span className="hy-spinner md" /></div>;
  return (
    <MainLayout>
      <Suspense fallback={null}>
        <Routes>
          <Route path="/overview" element={<OverviewPage />} />
          <Route path="/gateways" element={<GatewaysPage />} />
          <Route path="/nodes" element={<NodesPage />} />
          <Route path="/rules" element={<RulesPage />} />
          <Route path="/connections" element={<ConnectionsPage />} />
          <Route path="/logs" element={<LogsPage />} />
          <Route path="/tools" element={<ToolsPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </Suspense>
    </MainLayout>
  );
}
