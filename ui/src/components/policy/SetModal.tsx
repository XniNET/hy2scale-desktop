import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, EditableTitle, Modal, SegmentedControl, useConfirm, useToast } from '@hy2scale/ui';
import { ApiError } from '@/api';
import type { End, PolicyConfig, Rule } from '@/api/policy';
import { useDialogInit } from '@/hooks/useFormInit';
import { useSaveConfig, isSaveCancelled } from '@/hooks/useConfig';
import { useExitTopology } from '@/components/exit';
import FlowEditor from './FlowEditor';
import { foldAll, foldsAt, newSetId, setRefs, walkRules, type AnySet, type Folds, type SetKind } from './shared';
import { keepPrimary, scopeTarget, type Scope } from './groups';
import { ContentActions } from '@/shell/ContentActions';
import { useUnsaved } from '@/hooks/useLeaveGuard';
import { refsList } from './RefsLine';

// Config mode loads on demand: CodeMirror and the YAML parser stay out of
// the main bundle; the visual view (React Flow) likewise. Both load when the
// editor opens, so a tab switch shows them at once, without a shorter
// placeholder that makes the dialog dip.
const loadConfigEditor = () => import('./ConfigEditor');
const ConfigEditor = lazy(loadConfigEditor);
const loadConfig = () => import('./setConfig');
const loadVisual = () => import('./visual/VisualEditor');
const VisualEditor = lazy(loadVisual);

type Tab = 'flow' | 'visual' | 'config';
interface Diag { from: number; to: number; message: string }

// The flow's open entries, kept when the same set is loaded again (edits
// reverted, a new set saved). By rule id, so another set's do not match.
let kept: Folds = {};

/** Every exit path the rules use (offered first when choosing one). */
export function usedExitPaths(cfg: PolicyConfig | null | undefined): string[] {
  const out = new Set<string>();
  const end = (e?: { type: string; paths?: string[] }) => { if (e?.type === 'exit') e.paths?.forEach((p) => p && out.add(p)); };
  for (const s of cfg?.policies || []) {
    walkRules(s.rules, (r) => { end(r.then); if (r.then.type === 'flow') end(r.then.default); });
    end(s.default);
  }
  return [...out];
}

/**
 * The daemon's message for an invalid set ("config: policy:
 * policies[2].rules[0].then.paths[0]: empty path") → the path inside the
 * set at `index` and the message; null when it is about something else.
 */
function setError(msg: string, kind: SetKind, index: number): { path: string; msg: string } | null {
  const m = /^config: (?:policy|rule group "[^"]*"): (conditions|policies)\[(\d+)\]\.(\S+): ([\s\S]*)$/.exec(msg);
  if (!m || m[1] !== (kind === 'policy' ? 'policies' : 'conditions') || Number(m[2]) !== index) return null;
  return { path: m[3], msg: m[4] };
}

interface EditorProps {
  /** (re)loads the set when it opens or another set is given */
  open: boolean;
  kind: SetKind; editing: AnySet | null; policy?: PolicyConfig | null; geo: boolean;
  /** the rule group the set is in ('' / absent = the default group) */
  scope?: Scope;
  /** after a save (with the set's id) or a delete (null) */
  onDone: (id: string | null) => void;
  /** the visual view fills the window's height (the page) */
  fill?: boolean;
}

/**
 * One condition set or policy set: its name, and its rules as a flow
 * (form), a graph (visual) or in config mode (YAML). Leaving config mode and saving
 * from it both require the text to parse. Saving writes the whole
 * configuration; an invalid set stays open with the error shown. Used by
 * the dialog (tabs layout) and the rules page itself (console layout).
 */
function useSetEditor({ open, kind, editing, policy, geo, scope = '', onDone, fill }: EditorProps) {
  useEffect(() => { if (open) { loadVisual(); loadConfigEditor(); } }, [open]);
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const save = useSaveConfig({ checkCapture: true });
  const topo = useExitTopology();
  const [name, setName] = useState('');
  const [rules, setRules] = useState<Rule[]>([]);
  const [def, setDef] = useState<End | undefined>(undefined);
  const [folds, setFolds] = useState<Folds>({});
  const fold = (patch: Folds) => setFolds((f) => ({ ...f, ...patch }));
  const [saving, setSaving] = useState(false);
  const [error, setErrorState] = useState<{ msg: string; path?: string } | null>(null);
  const [tab, setTab] = useState<Tab>('flow');
  const [text, setText] = useState('');
  const [diags, setDiags] = useState<Diag[]>([]);
  const [textBase, setTextBase] = useState(''); // the config text as config mode was entered

  const [loaded, setLoaded] = useState(0); // bumped to drop edits
  useDialogInit(open, `${kind}:${editing?.id ?? ''}:${loaded}`, () => {
    setName(editing?.name ?? '');
    setRules(editing ? editing.rules.map((r) => ({ ...r })) : []);
    setDef(editing?.default);
    setFolds({ ...foldAll(editing?.rules ?? []), ...kept });
    kept = {};
    setErrorState(null);
    setTab('flow');
    setDiags([]);
  });

  // Save and Revert wait for an edit: the name, the rules or the default
  // differ from the set's, or the config text was changed
  const dirty = name !== (editing?.name ?? '')
    || JSON.stringify(rules) !== JSON.stringify(editing?.rules ?? [])
    || JSON.stringify(def ?? null) !== JSON.stringify(editing?.default ?? null)
    || (tab === 'config' && text !== textBase);

  const isPolicy = kind === 'policy';
  const conditions = useMemo(() => (policy?.conditions || [])
    .filter((c) => !(kind === 'condition' && c.id === editing?.id)).map((c) => ({ id: c.id, name: c.name })), [policy, kind, editing]);
  const callable = useMemo(() => (policy?.policies || [])
    .filter((p) => !(isPolicy && p.id === editing?.id)).map((p) => ({ id: p.id, name: p.name })), [policy, isPolicy, editing]);
  const names = useMemo(() => new Map([...(policy?.conditions || []), ...(policy?.policies || [])].map((s) => [s.id, s.name])), [policy]);
  const recent = useMemo(() => usedExitPaths(policy), [policy]);
  const refs = editing ? setRefs(policy, editing.id) : [];
  const flowCtx = useMemo(() => ({ kind, cond: { conditions, geo }, policies: callable, recent, names: { cond: names, policies: names } }), [kind, conditions, geo, callable, recent, names]);

  /** The config text as a flow; null (with the error shown) when it does not parse. */
  const parseText = async () => {
    const r = (await loadConfig()).parseConfig(text);
    if ('error' in r) {
      setErrorState({ msg: t('policy.yamlSyntax', { line: r.error.line, msg: r.error.msg }) });
      setDiags([{ from: r.error.from, to: r.error.to, message: r.error.msg }]);
      return null;
    }
    return r.body;
  };

  const switchTab = async (k: string) => {
    if (k === tab) return;
    if (k === 'config') {
      const yaml = (await loadConfig()).toYaml({ rules, default: def }, names);
      setText(yaml);
      setTextBase(yaml);
      setDiags([]);
      setErrorState(null);
      setTab('config');
      return;
    }
    // flow and visual edit the same state; leaving config parses its text
    // (unless it is as it was when config mode was entered)
    if (tab === 'config' && text !== textBase) {
      const body = await parseText();
      if (!body) return;
      setRules(body.rules);
      setDef(body.default);
    }
    setErrorState(null);
    setTab(k as Tab);
  };

  /** True once saved; otherwise the reason is shown. */
  const submit = async (): Promise<boolean> => {
    const nm = name.trim();
    if (!nm) { setErrorState({ msg: t('policy.nameRequired') }); return false; }
    const same = (isPolicy ? policy?.policies : policy?.conditions) || [];
    if (same.some((s) => s.name.trim() === nm && s.id !== editing?.id)) { setErrorState({ msg: t('policy.nameTaken') }); return false; }
    let body: { rules: Rule[]; default?: End } = { rules, default: def };
    if (tab === 'config') {
      const parsed = await parseText();
      if (!parsed) return false;
      body = parsed;
    }
    setSaving(true);
    setErrorState(null);
    let index = -1;
    let savedId = '';
    try {
      await save((c) => {
        const p = scopeTarget(c, scope);
        p.conditions ??= [];
        p.policies ??= [];
        const list = isPolicy ? p.policies : p.conditions;
        const firstPolicy = isPolicy && !p.policies.length && !p.direct;
        const set: AnySet = { id: editing?.id ?? newSetId(kind), name: nm, rules: body.rules, ...(body.default ? { default: body.default } : {}) };
        savedId = set.id;
        index = editing ? list.findIndex((s) => s.id === editing.id) : -1;
        if (index >= 0) list[index] = set;
        else { list.push(set); index = list.length - 1; }
        // the first policy set is where flows start
        if (!editing && firstPolicy) p.direct = set.id;
      });
      toast.success(t('policy.saved'));
      if (!editing) kept = folds;
      onDone(savedId);
      return true;
    } catch (e: unknown) {
      if (isSaveCancelled(e) || (e instanceof ApiError && e.status === 409)) return false; // declined, or reloaded (the caller was told)
      const raw = String((e as Error)?.message || e);
      const at = setError(raw, kind, index);
      const msg = at?.msg ?? raw;
      toast.error(msg);
      // In config mode, a validation error is marked on its line.
      const loc = tab === 'config' && at ? (await loadConfig()).locate(text, at.path) : null;
      if (loc) {
        setDiags([{ from: loc.from, to: loc.to, message: msg }]);
        setErrorState({ msg: t('policy.yamlSyntax', { line: loc.line, msg }) });
      } else {
        setErrorState({ msg, path: at?.path });
        if (at) fold(foldsAt(body.rules, at.path));
      }
      return false;
    } finally {
      setSaving(false);
    }
  };

  const remove = async (ev: React.MouseEvent) => {
    if (!editing) return;
    // (being the primary set does not hold a delete: the next set takes over)
    const holding = refs.filter((r) => r.kind !== 'direct');
    if (holding.length) { toast.error(t('policy.inUse', { refs: refsList(holding, t) })); return; }
    if (!await confirm({
      title: t('app.delete'), message: t('policy.deleteConfirm', { name: editing.name }), danger: true, confirmText: t('app.delete'),
      animateFrom: { x: ev.clientX, y: ev.clientY },
    })) return;
    try {
      await save((c) => {
        if (!scope && !c.policy) return;
        const p = scopeTarget(c, scope);
        if (isPolicy) p.policies = (p.policies || []).filter((s) => s.id !== editing.id);
        else p.conditions = (p.conditions || []).filter((s) => s.id !== editing.id);
        keepPrimary(p);
      });
      toast.success(t('policy.deleted'));
      onDone(null);
    } catch (e: unknown) {
      if (!(e instanceof ApiError && e.status === 409)) toast.error(String((e as Error)?.message || e));
    }
  };

  const title = (
    <EditableTitle value={name} onChange={setName} editLabel={t('app.rename')} autoEdit={!editing}
      kicker={t(editing ? (isPolicy ? 'policy.editPolicyShort' : 'policy.editConditionShort') : (isPolicy ? 'policy.newPolicy' : 'policy.newCondition'))}
      placeholder={t('policy.name')} testId="set-name-title" />
  );

  const body = (
    <div className="pset" data-testid="set-modal">

      <div className="pset-tabs" data-testid="set-tabs">
        <SegmentedControl value={tab} onChange={switchTab}
          items={[
            { key: 'flow', label: t('policy.tabFlow') },
            { key: 'visual', label: t('policy.tabVisual') },
            { key: 'config', label: t('policy.tabConfig') },
          ]} />
      </div>
      {tab === 'flow' ? (
        <FlowEditor rules={rules} onRules={setRules} def={def} onDef={setDef} ctx={flowCtx} folds={folds} onFolds={fold} />
      ) : tab === 'visual' ? (
        <Suspense fallback={<div className="pvis-loading" />}>
          <VisualEditor rules={rules} onRules={setRules} def={def} onDef={setDef} ctx={flowCtx}
            name={name} names={names} fill={fill} />
        </Suspense>
      ) : (
        <Suspense fallback={<div className="config-editor" />}>
          <ConfigEditor value={text} onChange={(v) => { setText(v); setErrorState(null); }} extra={diags}
            data={{ kind, conditions, policies: callable, exitPaths: Array.from(new Set([...recent, ...topo.paths])) }} />
        </Suspense>
      )}
      {error && (
        <div className="pset-error" data-testid="set-error">
          {error.msg}{error.path && <span className="mono"> · {error.path}</span>}
        </div>
      )}
    </div>
  );
  const del = editing ? <Button variant="danger" onClick={remove} data-testid="set-delete">{t('app.delete')}</Button> : null;
  const saveBtn = <Button variant="primary" onClick={submit} loading={saving} disabled={!dirty} data-testid="set-save">{t('app.save')}</Button>;
  const revert = () => { kept = folds; setLoaded((n) => n + 1); };
  return { title, body, del, saveBtn, submit, revert, dirty };
}

/** The set in a dialog (tabs layout). */
export default function SetModal({ open, onClose, animateFrom, ...rest }: Omit<EditorProps, 'onDone'> & {
  onClose: () => void; animateFrom?: { x: number; y: number };
}) {
  const { t } = useTranslation();
  const ed = useSetEditor({ ...rest, open, onDone: onClose });
  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide title={ed.title}
      footer={<>{ed.del}<span className="spacer" /><Button onClick={onClose}>{t('app.cancel')}</Button>{ed.saveBtn}</>}>
      {ed.body}
    </Modal>
  );
}

/** The set on the page itself (console layout): Revert drops the edits. */
export function SetPane({ head, ...rest }: Omit<EditorProps, 'open'> & { head?: ReactNode }) {
  const { t } = useTranslation();
  const ed = useSetEditor({ ...rest, open: true, fill: true });
  useUnsaved(ed.dirty, { save: ed.submit, revert: ed.revert });
  // the set's own actions sit in the content's bar
  return (
    <>
      <Card title={ed.title}>{ed.body}</Card>
      <ContentActions>{head}{ed.del}<Button size="sm" onClick={ed.revert} disabled={!ed.dirty} data-testid="set-revert">{t('app.revert')}</Button>{ed.saveBtn}</ContentActions>
    </>
  );
}
