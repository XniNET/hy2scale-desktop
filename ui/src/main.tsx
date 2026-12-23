// Theme before the first React render (index.html already set it pre-paint).
import './theme';
import { useMotion } from './motion';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { LeaveGuard } from '@/hooks/useLeaveGuard';
import { QueryClientProvider } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { MotionConfig } from 'framer-motion';
import { ToastProvider, ConfirmProvider, setImperativeToast, useToast, UiLabelsProvider } from '@hy2scale/ui';
import '@hy2scale/ui/css';
import '@/styles/index.css';
import '@/i18n';
import { queryClient } from './queryClient';
import { startLive } from '@/store/live';
import ServiceErrorDialog from '@/components/ServiceError';
import App from './App';
import { installWindowDrag } from '@/shell/native';

startLive();
// The main window draws its own title bar; the tray popover is fixed.
if (location.pathname !== '/tray') installWindowDrag();

// Translated words for framework components (tables, controls, dialogs)
function UiLabels({ children }: { children: React.ReactNode }) {
  const { t, i18n } = useTranslation();
  const labels = React.useMemo(() => ({
    columns: t('table.columns'),
    reset: t('table.reset'),
    perPage: t('table.perPage'),
    total: (n: number) => t('table.total', { n }),
    prev: t('table.prev'),
    next: t('table.next'),
    generate: t('app.generate'),
    showPassword: t('app.showPassword'),
    hidePassword: t('app.hidePassword'),
    clear: t('app.clear'),
    menu: t('app.menu'),
    confirm: t('app.confirm'),
    cancel: t('app.cancel'),
    replaceFile: t('app.replaceFile'),
    search: t('app.search'),
    noResults: t('app.noResults'),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [i18n.language]);
  return <UiLabelsProvider labels={labels}>{children}</UiLabelsProvider>;
}

// Bridge imperative toast from inside React tree
function ToastBridge() {
  const toast = useToast();
  React.useEffect(() => { setImperativeToast(toast); }, [toast]);
  return null;
}

/** framer-motion follows the app's reduced motion (else the system's). */
function Motion({ children }: { children: React.ReactNode }) {
  const { pref } = useMotion();
  return <MotionConfig reducedMotion={pref ? 'always' : 'user'}>{children}</MotionConfig>;
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Motion>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <ToastProvider>
          <ConfirmProvider>
            <ToastBridge />
            <LeaveGuard />
            <UiLabels>
              <App />
              <ServiceErrorDialog />
            </UiLabels>
          </ConfirmProvider>
        </ToastProvider>
      </BrowserRouter>
    </QueryClientProvider>
    </Motion>
  </React.StrictMode>,
);
