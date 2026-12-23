import { lazy, Suspense, useRef, useState, type ReactNode, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Button, Modal, Toggle, Hint, IconDownload, IconUpload, useToast, useModalState, type IconComponent,
} from '@hy2scale/ui';
import { ApiError } from '@/api';
import type { PolicyConfig } from '@/api/policy';
import { useSaveConfig, isSaveCancelled } from '@/hooks/useConfig';
import { downloadBlob, pickFile } from '@/utils/download';
import { copyToClipboard } from '@/utils/clipboard';

const ConfigEditor = lazy(() => import('./ConfigEditor'));
const loadFile = () => import('./rulesFile');

interface Action { key: string; label: string; icon: IconComponent; onClick: (e: MouseEvent<HTMLButtonElement>) => void; testId: string }

/**
 * Export / import of every set as one YAML file (sets referenced by name,
 * the format hy2scale nodes use). Both show the text in the YAML editor;
 * the file can be saved, opened or dropped. Actions for the new-set
 * button's menu, plus the two dialogs.
 */
export function useRulesImportExport(policy: PolicyConfig | null | undefined): { actions: Action[]; modal: ReactNode } {
  const { t } = useTranslation();
  const toast = useToast();
  const save = useSaveConfig({ checkCapture: true });
  const fileRef = useRef<HTMLInputElement>(null);
  const chooseFile = async () => {
    try {
      const f = await pickFile([{ name: 'YAML', pattern: '*.yaml;*.yml' }], fileRef.current);
      if (f) await loadText(f);
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };
  const imp = useModalState();
  const exp = useModalState();
  const [exportText, setExportText] = useState('');
  const [text, setText] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; errors: string[] } | null>(null);
  const [error, setError] = useState('');

  const openExport = async (e: React.MouseEvent) => {
    try {
      setExportText((await loadFile()).exportRules(policy));
      exp.show(undefined, e);
    } catch (ex: unknown) {
      toast.error(String((ex as Error)?.message || ex));
    }
  };
  const download = () => {
    void downloadBlob(new Blob([exportText], { type: 'application/yaml' }), 'rules.yaml', [{ name: 'YAML', pattern: '*.yaml;*.yml' }])
      .catch((e) => toast.error(String((e as Error).message || e)));
    toast.success(t('policy.io.exported'));
  };
  const copy = async () => {
    if (await copyToClipboard(exportText)) toast.success(t('app.copied'));
  };

  const openImport = (e: React.MouseEvent) => {
    setText('');
    setResult(null);
    setError('');
    imp.show(undefined, e);
  };
  const loadText = async (file: File) => {
    setText(await file.text());
    setResult(null);
    setError('');
  };

  const doImport = async () => {
    setBusy(true);
    setResult(null);
    setError('');
    try {
      const { parseRules, mergeRules } = await loadFile();
      let data;
      try {
        data = parseRules(text);
      } catch (ex: unknown) {
        setError(`${t('policy.io.failed')}: ${String((ex as Error)?.message || ex)}`);
        return;
      }
      const r = mergeRules(policy, data, overwrite);
      const changed = r.added > 0 || (r.next.direct || '') !== (policy?.direct || '');
      if (changed) await save((c) => { c.policy = r.next; });
      setResult({
        text: t('policy.io.result', { added: r.added, skipped: r.skipped, errors: r.errors.length }),
        errors: r.errors.map((x) => `${x.name}: ${t('policy.io.missing', { names: x.missing.join(', ') })}`),
      });
      if (changed) toast.success(t('policy.saved'));
    } catch (ex: unknown) {
      if (!isSaveCancelled(ex) && !(ex instanceof ApiError && ex.status === 409)) {
        const msg = String((ex as Error)?.message || ex);
        setError(`${t('policy.io.failed')}: ${msg}`);
        toast.error(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const actions: Action[] = [
    { key: 'import', label: t('policy.io.import'), icon: IconUpload, onClick: openImport, testId: 'import-rules' },
    { key: 'export', label: t('policy.io.export'), icon: IconDownload, onClick: openExport, testId: 'export-rules' },
  ];
  const modal = (
    <>
      <Modal open={exp.open} onClose={exp.close} animateFrom={exp.origin} wide title={t('policy.io.exportTitle')}
        footer={(
          <>
            <Button onClick={copy}>{t('policy.io.copy')}</Button>
            <span className="spacer" />
            <Button onClick={exp.close}>{t('app.close')}</Button>
            <Button variant="primary" icon={<IconDownload size={14} />} onClick={download} data-testid="rules-export-download">{t('policy.io.download')}</Button>
          </>
        )}>
        <Suspense fallback={<div className="config-editor" />}>
          <ConfigEditor value={exportText} readOnly testId="rules-export-text" />
        </Suspense>
      </Modal>
      <Modal open={imp.open} onClose={imp.close} animateFrom={imp.origin} wide title={t('policy.io.importTitle')}
        footer={(
          <>
            <span className="spacer" />
            <Button onClick={imp.close}>{t('app.close')}</Button>
            <Button variant="primary" onClick={doImport} loading={busy} disabled={!text.trim()} data-testid="rules-import-run">{t('policy.io.import')}</Button>
          </>
        )}>
        <div className="pio" data-testid="rules-import">
          <div className="drop-target pio-drop" role="button" tabIndex={0} data-testid="rules-import-drop"
            onClick={() => void chooseFile()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); void chooseFile(); } }}
            onDrop={(e) => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) void loadText(f); }}
            onDragOver={(e) => e.preventDefault()}>
            <IconUpload size={14} /> {t('policy.io.dropHint')}
          </div>
          <input ref={fileRef} type="file" accept=".yaml,.yml" hidden data-testid="rules-import-file"
            onChange={(e) => { const f = e.target.files?.[0]; if (f) void loadText(f); e.target.value = ''; }} />
          <Suspense fallback={<div className="config-editor" />}>
            <ConfigEditor value={text} onChange={(v) => { setText(v); setResult(null); setError(''); }} testId="rules-import-text" />
          </Suspense>
          <div className="pio-opts">
            <Toggle size="sm" label={t('policy.io.overwrite')} checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} data-testid="rules-import-overwrite" />
            <Hint className="hint-small">{t('policy.io.overwriteHint')}</Hint>
          </div>
          {error && <div className="pset-error">{error}</div>}
          {result && (
            <div className="import-result" data-testid="rules-import-result">
              {result.text}
              {result.errors.map((x, i) => <div key={i} className="import-error">{x}</div>)}
            </div>
          )}
        </div>
      </Modal>
    </>
  );
  return { actions, modal };
}
