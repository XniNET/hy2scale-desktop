import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { Button, Modal } from '@hy2scale/ui';

// A failed service action (install, update, repair, restart, uninstall)
// stays on screen until closed: a toast is gone in seconds, and an update
// reloads the window under it. Missing administrator rights are named.

const useServiceError = create<{ message: string | null }>(() => ({ message: null }));

/** Shows that a service action failed, with the system's own words. */
export function showServiceError(e: unknown) {
  useServiceError.setState({ message: String((e as Error)?.message || e) });
}

// the words Windows and macOS use when the action could not get the rights
const DENIED = /access is denied|requires administrator|not permitted|operation not permitted|authorization|cancel/i;

/** Mounted once, under every page. */
export default function ServiceErrorDialog() {
  const { t } = useTranslation();
  const message = useServiceError((s) => s.message);
  const close = () => useServiceError.setState({ message: null });
  const denied = !!message && DENIED.test(message);
  return (
    <Modal open={!!message} onClose={close} title={t('service.failed')}
      footer={<Button variant="primary" onClick={close}>{t('app.close')}</Button>}>
      <div className="svc-error" data-testid="service-error">
        {denied && <p>{t('service.needAdmin')}</p>}
        <pre className="svc-error-detail">{message}</pre>
      </div>
    </Modal>
  );
}
