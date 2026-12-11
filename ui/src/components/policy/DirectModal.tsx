import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, FormGrid, FormGroup, Input, Modal, Select, useToast } from '@hy2scale/ui';
import { ApiError } from '@/api';
import type { PolicyConfig } from '@/api/policy';
import { useDialogInit } from '@/hooks/useFormInit';
import { useSaveConfig, isSaveCancelled } from '@/hooks/useConfig';

const DEFAULT_DEPTH = 16;

/**
 * "Direct entry": the policy set every captured flow starts at (none =
 * the default route for all), and how deep set calls may go.
 */
function useDirectEditor(open: boolean, policy: PolicyConfig | null | undefined, onDone: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const save = useSaveConfig({ checkCapture: true });
  const [direct, setDirect] = useState('');
  const [depth, setDepth] = useState(String(DEFAULT_DEPTH));
  const [saving, setSaving] = useState(false);

  const [loaded, setLoaded] = useState(0);
  useDialogInit(open, `direct:${loaded}`, () => {
    setDirect(policy?.direct || '');
    setDepth(String(policy?.max_depth || DEFAULT_DEPTH));
  });

  const depthN = Number(depth);
  const depthBad = depth.trim() !== '' && (!Number.isInteger(depthN) || depthN < 2 || depthN > 64);

  const submit = async () => {
    if (depthBad) return;
    setSaving(true);
    try {
      await save((c) => {
        if (!c.policy) return; // no rules: nothing to point at
        c.policy.direct = direct;
        c.policy.max_depth = Number(depth) || DEFAULT_DEPTH;
      });
      toast.success(t('policy.saved'));
      onDone();
    } catch (e: unknown) {
      if (!isSaveCancelled(e) && !(e instanceof ApiError && e.status === 409)) toast.error(String((e as Error)?.message || e));
    } finally {
      setSaving(false);
    }
  };

  const body = (
    <div className="direct" data-testid="direct-modal">
      <FormGrid>
        <FormGroup label={t('policy.directEntry')} hint={t('policy.directEntryHint')}>
          <Select value={direct} onChange={(e) => setDirect(e.target.value)}
            options={[{ value: '', label: t('policy.directNone') },
              ...(policy?.policies || []).map((p) => ({ value: p.id, label: p.name }))]} />
        </FormGroup>
        <FormGroup label={t('policy.maxDepth')}>
          <Input type="number" min={2} max={64} value={depth} placeholder={String(DEFAULT_DEPTH)} error={depthBad}
            onChange={(e) => setDepth(e.target.value)} />
        </FormGroup>
      </FormGrid>
    </div>
  );
  const saveBtn = <Button variant="primary" onClick={submit} loading={saving} disabled={!policy} data-testid="direct-save">{t('app.save')}</Button>;
  return { body, saveBtn, revert: () => setLoaded((n) => n + 1) };
}

export default function DirectModal({ open, onClose, animateFrom, policy }: {
  open: boolean; onClose: () => void; animateFrom?: { x: number; y: number }; policy?: PolicyConfig | null;
}) {
  const { t } = useTranslation();
  const ed = useDirectEditor(open, policy, onClose);
  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} title={t('policy.directEntry')}
      footer={<><span className="spacer" /><Button onClick={onClose}>{t('app.cancel')}</Button>{ed.saveBtn}</>}>
      {ed.body}
    </Modal>
  );
}

/** Direct entry on the page itself (console layout). */
export function DirectPane({ policy, head }: { policy?: PolicyConfig | null; head?: React.ReactNode }) {
  const { t } = useTranslation();
  const ed = useDirectEditor(true, policy, () => {});
  return (
    <Card title={t('policy.directEntry')} actions={<div className="button-row">{head}<Button onClick={ed.revert}>{t('policy.revert')}</Button>{ed.saveBtn}</div>}>
      {ed.body}
    </Card>
  );
}
