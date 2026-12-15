import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { Button, FormGroup, FormStack, Input, Modal, toast } from '@hy2scale/ui';
import { pagePath, usePages } from '@/store/pages';

/** The open-a-site dialog, for a node path (null: closed). */
export const useOpenWeb = create<{ path: string | null; show: (path: string | null) => void }>((set) => ({
  path: null,
  show: (path) => set({ path }),
}));

/** Asks for an address and opens it in the pages area through the node. */
export default function OpenWebDialog() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const path = useOpenWeb((s) => s.path);
  const show = useOpenWeb((s) => s.show);
  const openWeb = usePages((s) => s.openWeb);
  const [site, setSite] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { setSite(''); }, [path]);
  const submit = async () => {
    if (!path || !site.trim()) return;
    setBusy(true);
    try {
      const p = await openWeb(path, site.trim());
      show(null);
      navigate(pagePath(p.id));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={!!path} onClose={() => show(null)} title={t('web.title', { node: path ?? '' })}
      footer={<>
        <span className="spacer" />
        <Button variant="primary" onClick={submit} disabled={busy || !site.trim()} data-testid="web-open">{t('web.open')}</Button>
        <Button onClick={() => show(null)}>{t('app.cancel')}</Button>
      </>}>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <FormStack>
          <FormGroup label={t('web.address')}>
            <Input value={site} onChange={(e) => setSite(e.target.value)} placeholder="https://example.com" autoFocus className="mono" data-testid="web-address" />
          </FormGroup>
          <button type="submit" hidden />
        </FormStack>
      </form>
    </Modal>
  );
}
