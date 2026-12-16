import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, FormGrid, FormGroup, Input, Modal, Select, Tabs, useToast } from '@hy2scale/ui';
import { TestPanel } from './DirectTest';
import { ApiError } from '@/api';
import type { PolicyConfig } from '@/api/policy';
import { useDialogInit } from '@/hooks/useFormInit';
import { useSaveConfig, isSaveCancelled } from '@/hooks/useConfig';
import { scopeTarget, type Scope } from './groups';
import { emptyPolicy } from './shared';

const DEFAULT_DEPTH = 16;

/**
 * "Direct entry": the policy set every captured flow starts at (none =
 * the default route for all), and how deep set calls may go.
 */
function useDirectEditor(open: boolean, policy: PolicyConfig | null | undefined, scope: Scope, onDone: () => void) {
  const { t } = useTranslation();
  const toast = useToast();
  const save = useSaveConfig({ checkCapture: true });
  const [direct, setDirect] = useState('');
  const [depth, setDepth] = useState(String(DEFAULT_DEPTH));
  const [saving, setSaving] = useState(false);

  const [loaded, setLoaded] = useState(0);
  useDialogInit(open, `direct:${loaded}:${policy ? 1 : 0}`, () => { // again once the config is there
    setDirect(policy?.direct || '');
    setDepth(String(policy?.max_depth || DEFAULT_DEPTH));
  });

  // nothing to save or put back until something differs from the config
  const dirty = direct !== (policy?.direct || '') || depth !== String(policy?.max_depth || DEFAULT_DEPTH);
  const depthN = Number(depth);
  const depthBad = depth.trim() !== '' && (!Number.isInteger(depthN) || depthN < 2 || depthN > 64);

  const submit = async () => {
    if (depthBad) return;
    setSaving(true);
    try {
      await save((c) => {
        if (!policy) return; // no rules: nothing to point at
        // the primary set of the group in use; the depth holds for every group
        scopeTarget(c, scope).direct = direct;
        const root = c.policy ?? (c.policy = emptyPolicy());
        root.max_depth = Number(depth) || DEFAULT_DEPTH;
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
  const saveBtn = <Button variant="primary" onClick={submit} loading={saving} disabled={!policy || !dirty} data-testid="direct-save">{t('app.save')}</Button>;
  return { body, saveBtn, dirty, revert: () => setLoaded((n) => n + 1) };
}

/** The direct entry and a dry run from it, as two tabs of one dialog. */
export default function DirectModal({ open, onClose, animateFrom, policy, scope = '', initialTab = 'entry' }: {
  open: boolean; onClose: () => void; animateFrom?: { x: number; y: number }; policy?: PolicyConfig | null;
  /** the rule group in use ('' = default) */
  scope?: Scope;
  initialTab?: 'entry' | 'test';
}) {
  const { t } = useTranslation();
  const ed = useDirectEditor(open, policy, scope, onClose);
  const [tab, setTab] = useState<'entry' | 'test'>(initialTab);
  useDialogInit(open, `direct-tab:${initialTab}`, () => setTab(initialTab));
  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide title={t('policy.directEntry')}
      footer={tab === 'entry'
        ? <><span className="spacer" /><Button onClick={onClose}>{t('app.cancel')}</Button>{ed.saveBtn}</>
        : <><span className="spacer" /><Button onClick={onClose}>{t('app.close')}</Button></>}>
      <div className="pset-tabs">
        <Tabs variant="underline" activeKey={tab} onChange={(k) => setTab(k === 'test' ? 'test' : 'entry')}
          items={[{ key: 'entry', label: t('policy.directEntry') }, { key: 'test', label: t('policy.test') }]} />
      </div>
      {tab === 'entry' ? ed.body : <TestPanel policy={policy} />}
    </Modal>
  );
}

/** Direct entry on the page itself (console layout). */
export function DirectPane({ policy, scope = '', head }: { policy?: PolicyConfig | null; scope?: Scope; head?: React.ReactNode }) {
  const { t } = useTranslation();
  const ed = useDirectEditor(true, policy, scope, () => {});
  return (
    <>
      <Card title={t('policy.directEntry')} actions={<div className="button-row">{head}<Button onClick={ed.revert} disabled={!ed.dirty} data-testid="direct-revert">{t('policy.revert')}</Button>{ed.saveBtn}</div>}>
        {ed.body}
      </Card>
      <Card title={t('policy.test')}><TestPanel policy={policy} /></Card>
    </>
  );
}
