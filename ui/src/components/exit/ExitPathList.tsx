import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Autocomplete, FormGroup, Select, SortableList } from '@hy2scale/ui';
import type { ExitIface, QualityTuning } from '@/api';
import { ifaceTreeOptions, type IfaceNode } from './ifaceOptions';
import { QualityTuningFields } from './QualityTuningFields';
import { useExitTopology, type ExitTopology, type PathStatus } from './topology';
import { isMemberPath, useMemberPathChecks, useMemberPaths } from '@/hooks/useMemberPaths';

export interface ExitPathValue {
  paths: string[];
  mode: '' | 'quality' | 'aggregate';
  /** quality mode's own settings (absent = automatic) */
  quality?: QualityTuning;
  /** the exit node's interface; not offered here, kept as it was */
  iface?: string;
  /** a bare node name also takes its routes through one other node (absent = only a lone one) */
  expand?: boolean;
}

interface ExitPathListProps {
  value: ExitPathValue;
  onChange: (val: ExitPathValue) => void;
  label?: string;
  /** Row placeholder. */
  placeholder?: string;
  /** Paths offered first (e.g. ones already used). */
  recent?: string[];
  /** Offer quality mode's own settings (default true). */
  tuning?: boolean;
}

interface PathItem {
  id: number;
  value: string;
}

let nextId = 1;
function toItems(paths: string[]): PathItem[] {
  return paths.map((v) => ({ id: nextId++, value: v }));
}

/** Why a path may not be usable: an i18n key and the node it names. */
export interface PathIssue { key: string; node: string }

/**
 * The issue of `path` from its status (a loop, nesting off on the previous
 * hop, disabled, unreachable). `direct`: a bare node name stands for the
 * gateway itself only (All routes off).
 */
export function pathIssue(st: PathStatus | undefined, path: string, topo: ExitTopology, direct: boolean): PathIssue | null {
  if (!st) return null;
  const segs = path.split('/').filter(Boolean);
  if (!st.ok) {
    const node = st.reason === 'nested' ? segs[st.hop - 1] : segs[st.hop];
    return { key: `exit.issue.${st.reason || 'offline'}`, node: node ?? path };
  }
  if (direct && segs.length === 1 && !topo.gateways.has(segs[0])) return { key: 'exit.issue.notDirect', node: segs[0] };
  return null;
}

/** Some filled path is a bare node name (no "/"). */
function hasBare(paths: string[]): boolean {
  return paths.some((p) => p.trim() && !p.includes('/'));
}

/** Every filled path ends at the same node: its name ('' = not so). */
export function commonExit(paths: string[]): string {
  const ends = new Set(paths.filter(Boolean).map((p) => p.split('/').filter(Boolean).pop() || ''));
  return ends.size === 1 ? [...ends][0] : '';
}

export function ExitPathList({ value, onChange, label, placeholder, recent, tuning = true }: ExitPathListProps) {
  const { t } = useTranslation();
  // Several lists can share a form (policy rules): one radio group each.
  const radioName = `exitMode-${useId()}`;
  const topo = useExitTopology();
  // client-network members are exits too ("@nas"), the usable ones first
  const members = useMemberPaths();
  const exitPaths = useMemo(() => {
    const own = [...members].sort((a, b) => Number(b.usable) - Number(a.usable)).map((m) => m.path);
    return Array.from(new Set([...(recent || []), ...topo.paths, ...own]));
  }, [recent, topo.paths, members]);

  // Items are the per-row form state. The dialog stays mounted between
  // records, so the sync-from-value effect below re-seeds them whenever the
  // parent hands a value other than the one last emitted.
  const [items, setItems] = useState<PathItem[]>(() => toItems(value.paths.length > 0 ? value.paths : ['']));
  // addPath/removePath drive mode transitions alongside items: the wanted
  // mode is stashed here and applied by the post-commit effect.
  const pendingModeOverrideRef = useRef<ExitPathValue['mode'] | null>(null);
  const lastEmittedRef = useRef<string>(JSON.stringify({
    paths: value.paths.length > 0 ? value.paths : [''],
    mode: value.mode,
  }));
  // Items being applied from a new parent value. Until they are committed
  // the emit effect must not run on the old items (a new value usually
  // changes `mode` in the same commit).
  const syncingRef = useRef<PathItem[] | null>(null);
  // How an unset `expand` reads (only a lone bare node expands), fixed from
  // the value the list was opened with so that adding a path does not flip it.
  const loneRef = useRef(value.paths.filter(Boolean).length <= 1);

  const mode = value.mode;

  useEffect(() => {
    const incomingPaths = value.paths.length > 0 ? value.paths : [''];
    const incomingSig = JSON.stringify({ paths: incomingPaths, mode: value.mode });
    if (incomingSig !== lastEmittedRef.current) {
      lastEmittedRef.current = incomingSig;
      loneRef.current = incomingPaths.filter(Boolean).length <= 1;
      const next = toItems(incomingPaths);
      syncingRef.current = next;
      setItems(next);
    }
  }, [value]);

  // Emit AFTER commit, never inside a setItems updater: calling the parent's
  // setState from an updater races with live re-renders and drops focus.
  useEffect(() => {
    if (syncingRef.current) {
      if (items !== syncingRef.current) return; // parent value not applied yet
      syncingRef.current = null;
      return; // items now mirror the parent's value: nothing to emit
    }
    const paths = items.map((it) => it.value);
    const override = pendingModeOverrideRef.current;
    pendingModeOverrideRef.current = null;
    let m: ExitPathValue['mode'] = override !== null ? override : mode;
    const filled = paths.filter(Boolean);
    if (m && filled.length === 0) m = '';
    if (m === 'aggregate' && filled.length > 1) {
      const targets = new Set(filled.map((p) => p.split('/').pop()));
      if (targets.size > 1) m = 'quality';
    }
    const sig = JSON.stringify({ paths, mode: m });
    if (sig !== lastEmittedRef.current) {
      lastEmittedRef.current = sig;
      onChange({ paths, mode: m, quality: value.quality, iface: commonExit(paths) ? value.iface : undefined, expand: value.expand ?? (m && hasBare(paths) ? loneRef.current : undefined) });
    }
  }, [items, mode, onChange, value.quality, value.iface, value.expand]);

  const updateItem = useCallback((id: number, val: string) => {
    setItems((prev) => prev.map((it) => it.id === id ? { ...it, value: val } : it));
  }, []);

  const addPath = useCallback(() => {
    setItems((prev) => {
      pendingModeOverrideRef.current = prev.length === 0 ? '' : (mode || 'quality');
      return [...prev, { id: nextId++, value: '' }];
    });
  }, [mode]);

  // one path that still offers several routes: a hop over several
  // connections, or a bare node name with more routes to it
  const offersMany = useCallback((path: string) => {
    if (topo.multiConn(path)) return true;
    const p = path.trim();
    return !!p && !p.includes('/') && topo.routesTo(p).length > 1;
  }, [topo]);

  const removePath = useCallback((id: number) => {
    setItems((prev) => {
      const next = prev.filter((it) => it.id !== id);
      const rest = next.filter((it) => it.value);
      const keep = rest.length > 1 || (rest.length === 1 && offersMany(rest[0].value));
      pendingModeOverrideRef.current = keep ? mode : '';
      return next;
    });
  }, [mode, offersMany]);

  const setMode = useCallback((m: '' | 'quality' | 'aggregate') => {
    const paths = items.map((it) => it.value);
    onChange({ paths, mode: m, quality: value.quality, iface: value.iface, expand: value.expand ?? (m && hasBare(paths) ? loneRef.current : undefined) });
  }, [items, onChange, value.quality, value.iface, value.expand]);

  const filledItems = items.filter((it) => it.value);
  // a member path leaves through that member: no node interface, and it
  // stands alone (no second path, no quality or aggregate)
  const viaMember = filledItems.some((it) => isMemberPath(it.value));
  const memberAlone = viaMember && (filledItems.length > 1 || !!mode);
  const checks = useMemberPathChecks(items.map((it) => it.value));
  const exitName = viaMember ? '' : commonExit(items.map((it) => it.value));
  // every path ends at one node: the interface of that node it leaves
  // through (what that node offers; an older node offers no choice)
  const exitIfaces = exitName ? topo.ifacesAt(filledItems[0].value) : undefined;
  const ifaceOpts = useMemo(() => {
    const list = exitIfaces || [];
    const node = (f: ExitIface): IfaceNode => ({
      name: f.name, addrs: f.addrs || [],
      children: list.filter((c) => c.parent === f.name).map(node),
    });
    const roots = list.filter((f) => !f.parent || !list.some((p) => p.name === f.parent));
    const opts = ifaceTreeOptions(roots.map(node), t('exit.ifaceAuto'), value.iface || '');
    const down = new Set(list.filter((f) => !f.up).map((f) => f.name));
    return opts.map((o) => (down.has(o.value) ? { ...o, detail: t('exit.ifaceDown') } : o));
  }, [exitIfaces, value.iface, t]);
  const hasMultiple = filledItems.length > 1;
  // one path whose route has several connections somewhere still offers
  // quality / aggregate
  const singleMultiConn = filledItems.length === 1 && offersMany(filledItems[0].value);
  const singleOnly = !hasMultiple && !singleMultiConn;

  // Every path ends at one node and the tree knows more routes to it
  // (itself as a gateway, or through one gateway): offer the missing ones.
  const completion = (() => {
    if (!exitName) return null;
    const have = new Set(filledItems.map((it) => it.value.trim().split('/').filter(Boolean).join('/')));
    const missing = topo.routesTo(exitName).filter((p) => !have.has(p));
    return missing.length ? missing : null;
  })();
  const completePaths = () => {
    if (!completion) return;
    const kept = items.filter((it) => it.value.trim());
    pendingModeOverrideRef.current = kept.length + completion.length > 1 ? (mode || 'quality') : mode;
    setItems([...kept, ...toItems(completion)]);
  };
  // a bare node name in quality / aggregate: whether it takes its routes
  // through one other node too
  const showExpand = tuning && !!mode && hasBare(filledItems.map((it) => it.value));
  const expand = value.expand ?? loneRef.current;
  const setExpand = (on: boolean) =>
    onChange({ paths: items.map((it) => it.value), mode, quality: value.quality, iface: value.iface, expand: on });
  const bareDirect = !!mode && tuning && !expand;

  // Aggregate requires all paths to reach the same final exit node
  let aggregateDisabled = singleOnly;
  if (hasMultiple && !aggregateDisabled) {
    const targets = new Set(filledItems.map((it) => it.value.split('/').pop()));
    if (targets.size > 1) aggregateDisabled = true;
  }

  return (
    <FormGroup label={label ?? t('exit.via')}>
      <div className="exit-mode-options">
        <label className="exit-mode-opt">
          <input type="radio" name={radioName} checked={mode === '' || !mode} onChange={() => setMode('')} disabled={hasMultiple} />
          {t('exit.modeNone')}
        </label>
        <label className="exit-mode-opt">
          <input type="radio" name={radioName} checked={mode === 'quality'} onChange={() => setMode('quality')} disabled={singleOnly} />
          {t('exit.modeStability')}
        </label>
        <label className="exit-mode-opt">
          <input type="radio" name={radioName} checked={mode === 'aggregate'} onChange={() => setMode('aggregate')} disabled={aggregateDisabled} />
          {t('exit.modeSpeed')}
        </label>
        {(completion || showExpand) && (
          <span className="exit-mode-tools">
            {showExpand && (
              <label className="exit-expand" title={t('exit.expandHint')}>
                <input type="checkbox" checked={expand} onChange={(e) => setExpand(e.target.checked)} data-testid="exit-expand" />
                {t('exit.expand')}
              </label>
            )}
            {completion && (
              <button type="button" className="exit-mode-fill" onClick={completePaths} data-testid="exit-complete-paths"
                title={t('exit.completePathsHint', { count: completion.length })}>
                {t('exit.completePaths')}
              </button>
            )}
          </span>
        )}
      </div>

      {/* The radios' name is unique per list: a shared name would make the
          browser keep only one of them checked across all lists in a form. */}
      <SortableList
        items={items}
        onReorder={setItems}
        removeLabel={t('app.delete')}
        onRemove={(item) => removePath(item.id)}
        addLabel={t('exit.addPath')}
        onAdd={addPath}
        renderItem={(item) => {
          const p = item.value.trim();
          let note = '';
          if (p && isMemberPath(p)) {
            const st = checks.get(p);
            if (memberAlone) note = t('exit.issue.memberAlone');
            else if (st && !st.usable) note = t(`exit.member.${st.code || 'other'}`);
          } else if (p) {
            const issue = pathIssue(topo.status(p), p, topo, bareDirect);
            if (issue) note = t(issue.key, { node: issue.node });
          }
          const issue = !!note;
          return (
            <div className={issue ? 'exit-path-row warn' : 'exit-path-row'} title={note || undefined} data-testid={issue ? 'exit-path-warn' : undefined}>
              <Autocomplete
                options={exitPaths}
                value={item.value}
                onChange={(val) => updateItem(item.id, val)}
                placeholder={placeholder ?? t('exit.pathHint')}
              />
            </div>
          );
        }}
      />
      {tuning && exitName && (
        <div className="exit-iface" data-testid="exit-iface">
          <span className="exit-iface-label">{t('exit.iface')}</span>
          <Select value={value.iface || ''} disabled={!exitIfaces?.length && !value.iface}
            options={ifaceOpts}
            onChange={(e) => onChange({ paths: items.map((it) => it.value), mode, quality: value.quality, iface: e.target.value || undefined, expand: value.expand })} />
          {!exitIfaces && <span className="exit-iface-note">{t('exit.ifaceOld')}</span>}
          {exitIfaces && !exitIfaces.length && <span className="exit-iface-note">{t('exit.ifaceNone')}</span>}
        </div>
      )}
      {tuning && (mode === 'quality' || mode === 'aggregate') && (
        <QualityTuningFields value={value.quality} mode={mode}
          onChange={(q) => onChange({ paths: items.map((it) => it.value), mode, quality: q, iface: value.iface, expand: value.expand })} />
      )}
    </FormGroup>
  );
}

/** The settings kept for a mode: quality and aggregate only; interactive_share and far_after_s only for aggregate. */
export function tuningFor(mode: ExitPathValue['mode'], q?: QualityTuning): QualityTuning | undefined {
  if (!q || (mode !== 'quality' && mode !== 'aggregate')) return undefined;
  if (mode === 'aggregate' || (q.interactive_share === undefined && q.far_after_s === undefined)) return q;
  const { interactive_share: _share, far_after_s: _far, ...rest } = q;
  return Object.keys(rest).length ? rest : undefined;
}
