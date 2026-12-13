import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, toast } from '@hy2scale/ui';
import type { DockForm } from './forms';

/** A part's own Save (the console layout; the client layout saves from its dock). */
export function PartSave({ form, testId }: { form: DockForm; testId?: string }) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await form.save();
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button variant="primary" className="align-start" loading={busy} disabled={!form.dirty || form.invalid} onClick={save} data-testid={testId}>
      {t('app.save')}
    </Button>
  );
}
