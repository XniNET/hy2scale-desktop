import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormGroup, Input, Modal, useToast } from '@hy2scale/ui';
import type { RuleGroup } from '@/api/policy';
import { ApiError } from '@/api';
import { useDialogInit } from '@/hooks/useFormInit';
import { isSaveCancelled, useConfig, useSaveConfig } from '@/hooks/useConfig';
import { groupsOf, newGroupId } from './groups';
import { emptyPolicy } from './shared';

/** Name a new rule group, or rename one. */
export default function GroupModal({ open, onClose, animateFrom, editing, onDone }: {
  open: boolean; onClose: () => void; animateFrom?: { x: number; y: number };
  editing: RuleGroup | null; onDone?: (id: string) => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const { data } = useConfig();
  const save = useSaveConfig({ checkCapture: true });
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  useDialogInit(open, editing?.id ?? 'new', () => { setName(editing?.name ?? ''); setError(''); });

  const submit = async () => {
    const nm = name.trim();
    if (!nm) { setError(t('policy.nameRequired')); return; }
    if (groupsOf(data?.config).some((g) => g.name.trim() === nm && g.id !== editing?.id)) { setError(t('policy.nameTaken')); return; }
    setSaving(true);
    const id = editing?.id ?? newGroupId();
    try {
      await save((c) => {
        c.policy ??= emptyPolicy();
        const groups = (c.policy.groups ??= []);
        const g = groups.find((x) => x.id === id);
        if (g) g.name = nm;
        else groups.push({ id, name: nm, direct: '', conditions: [], policies: [] });
      });
      toast.success(t('policy.saved'));
      onDone?.(id);
      onClose();
    } catch (e) {
      if (!isSaveCancelled(e) && !(e instanceof ApiError && e.status === 409)) toast.error(String((e as Error)?.message || e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom}
      title={t(editing ? 'policy.group.rename' : 'policy.group.new')}
      footer={<><span className="spacer" /><Button onClick={onClose}>{t('app.cancel')}</Button>
        <Button variant="primary" onClick={submit} loading={saving} data-testid="group-save">{t('app.save')}</Button></>}>
      <FormGroup label={t('policy.name')} error={error || undefined}>
        <Input value={name} autoFocus onChange={(e) => { setName(e.target.value); setError(''); }}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); }} data-testid="group-name" />
      </FormGroup>
    </Modal>
  );
}
