import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { toast } from '@hy2scale/ui';
import { connect, disconnect, getConfig, type CaptureMode, type ConfigDoc, type PolicyConfig } from '@/api';
import { queryClient } from '@/queryClient';
import { useLive } from '@/store/live';
import { configKey, useConfig, useSaveConfig } from '@/hooks/useConfig';
import { useExitTopology } from '@/components/exit/topology';
import { useNetworks } from '@/hooks/useNetworks';
import { memberExits } from '@/components/network/members';
import { currentGroup, groupsOf, scopePolicy, useRulesCheck } from '@/components/policy/groups';

export type Mode = 'off' | 'rule' | 'global';
// the rule mode's ways: members only, what the rules may match, everything
export const SCOPES = ['members', 'dynamic', 'all'] as const;
export const LANS = ['direct', 'exit'] as const;
type Scope = (typeof SCOPES)[number];
type Lan = (typeof LANS)[number];

/**
 * Whether the rules can send a flow anywhere but the default route (the
 * engine's RulesActive): the direct entry names a policy set with an
 * enabled rule or an end of its own. Without rules the rule mode carries
 * the member networks only, and is shown as such.
 */
export function rulesActive(p?: PolicyConfig | null): boolean {
  const set = p?.direct ? p.policies.find((s) => s.id === p.direct) : undefined;
  if (!set) return false;
  return (!!set.default && set.default.type !== 'default') || set.rules.some((r) => r.enabled);
}

/** The name a mode shows: the rule mode by its way (members only, dynamic
 * rules, full rules), each name saying what it is on its own; without rules
 * it has no way to choose and is the members mode. */
export function modeKey(m: Mode, rules: boolean, scope: string): string {
  if (m !== 'rule') return `mode.${m}`;
  return rules ? `mode.scope.${scope}` : 'mode.members';
}

/** One of the rule mode's ways as a choice: the dynamic one greyed out, its
 * reason told, when the rules make it take over everything. */
export function scopeItem(t: (k: string, o?: Record<string, unknown>) => string, c: { modes: boolean; rules: boolean; dynamicFull: boolean; dynamicWhy: string[] }, s: Scope) {
  // a rule group without rules: members only
  if (!c.rules && s !== 'members') return { key: s, label: t(`mode.scope.${s}`), tip: t('mode.groupNoRules'), disabled: true };
  const off = s === 'dynamic' && c.dynamicFull;
  return {
    key: s, label: t(`mode.scope.${s}`),
    tip: off ? t('mode.scope.dynamicFull', { rules: c.dynamicWhy.join('、') }) : t(`mode.scope.${s}Hint`),
    disabled: off || (!c.modes && s === 'all'),
  };
}

/** Where the user wants the capture to be. */
interface Target { mode: Mode; scope: Scope; lan: Lan; exit: string[]; group: string }

/*
 * The switches answer at once: a press sets the target, which the controls
 * show straight away, and one worker brings the service there, a step at a
 * time (a short pause between steps). Presses made while it works only
 * move the target: the worker always ends at the last one, never at a
 * state a quick press passed through. The target stays shown until the
 * service reports it (or a few seconds pass).
 */
const COOLDOWN = 250;
const HOLD = 4000;
const TRUST = 3000;

const useIntent = create<{ target: Target | null; seq: number; settled: number }>(() => ({ target: null, seq: 0, settled: 0 }));

// what the worker needs from the components: the latest config saver
let saver: ReturnType<typeof useSaveConfig> | null = null;
// the capture settings as the service has them now (a cached copy can be
// stale: the tray is a window of its own and the other window may have
// changed them since)
const freshCap = async (): Promise<CaptureMode | undefined> =>
  (await queryClient.fetchQuery<ConfigDoc>({ queryKey: configKey, queryFn: getConfig, staleTime: 0 })).config.capture;
// the worker's own knowledge of on/off right after it acted (the status
// that follows arrives a moment later)
let known: { running: boolean; at: number } | null = null;
let working = false;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function isRunning(): boolean {
  if (known && Date.now() - known.at < TRUST) return known.running;
  const s = useLive.getState().status?.state.state;
  return s === 'on' || s === 'connecting';
}

async function apply(t: Target) {
  if (t.mode === 'off') {
    if (isRunning()) { await disconnect(); known = { running: false, at: Date.now() }; }
    return;
  }
  const cap = saver ? await freshCap() : undefined;
  if (cap !== undefined && saver) {
    const patch: Partial<CaptureMode> = {};
    if ((cap.mode === 'global' ? 'global' : 'rule') !== t.mode) patch.mode = t.mode;
    if ((cap.scope || 'dynamic') !== t.scope) patch.scope = t.scope;
    if ((cap.lan || 'direct') !== t.lan) patch.lan = t.lan;
    if (t.mode === 'global' && t.exit.length && t.exit.join() !== (cap.exit || []).join()) patch.exit = t.exit;
    if (t.mode === 'rule' && (cap.group || '') !== t.group) patch.group = t.group || undefined;
    if (Object.keys(patch).length) await saver((c) => { c.capture = { ...(c.capture || {}), ...patch }; });
  }
  if (!isRunning()) {
    const s = await connect();
    if (s.state === 'error' && s.error) throw new Error(s.error);
    known = { running: true, at: Date.now() };
  }
}

async function work() {
  if (working) return;
  working = true;
  let done = -1;
  try {
    for (;;) {
      const { target, seq } = useIntent.getState();
      if (!target || seq === done) break;
      if (done !== -1) await sleep(COOLDOWN);
      const latest = useIntent.getState();
      if (!latest.target) break;
      try {
        await apply(latest.target);
      } catch (e) {
        toast.error(String((e as Error).message || e));
        useIntent.setState({ target: null, settled: 0 });
        break;
      }
      done = latest.seq;
    }
  } finally {
    working = false;
    if (useIntent.getState().target) useIntent.setState({ settled: Date.now() });
  }
}

function want(t: Target) {
  useIntent.setState((s) => ({ target: t, seq: s.seq + 1, settled: 0 }));
  void work();
}

/**
 * The capture mode as the title bar, the overview and the tray show it:
 * off (not connected), rule (dynamic or all traffic) or global (one exit;
 * LAN direct or not), and the actions that change it.
 */
export function useCaptureMode() {
  const st = useLive((s) => s.status);
  const { data: doc } = useConfig();
  const save = useSaveConfig({ retryConflict: true, latest: true });
  const topo = useExitTopology();
  const { data: nets } = useNetworks();
  const intent = useIntent();
  const [, tick] = useState(0);
  // exits: node paths, then members that allow it (@name)
  const paths = [...topo.paths, ...memberExits(nets)];

  const cap: CaptureMode | undefined = doc?.config.capture;
  saver = save;
  const modes = cap !== undefined; // the service knows capture modes
  // the exit mode needs somewhere to go: a node path or a member exit
  const exitable = modes && paths.length > 0;
  const running = st?.state.state === 'on' || st?.state.state === 'connecting';
  const actual: Target = {
    mode: !running ? 'off' : cap?.mode === 'global' ? 'global' : 'rule',
    scope: (cap?.scope || 'dynamic') as Scope,
    lan: (cap?.lan || 'direct') as Lan,
    exit: cap?.exit?.length ? cap.exit : paths.slice(0, 1),
    group: currentGroup(doc?.config),
  };
  const t = intent.target;
  const reached = !!t && t.mode === actual.mode
    && (t.mode === 'off' || (t.scope === actual.scope && t.lan === actual.lan && (t.mode !== 'global' || t.exit.join() === actual.exit.join()) && (t.mode !== 'rule' || t.group === actual.group)));
  // the target is shown until the service reports it, or for a while after the worker is done
  const expired = !!intent.settled && Date.now() - intent.settled > HOLD;
  useEffect(() => {
    if (!t || working) return;
    if (reached || expired) { useIntent.setState({ target: null, settled: 0 }); return; }
    if (intent.settled) { const id = setTimeout(() => tick((v) => v + 1), HOLD); return () => clearTimeout(id); }
  }, [t, reached, expired, intent.settled]);
  const shown = t ?? actual;
  // groups whose primary set cannot be used (they reject every flow)
  const check = useRulesCheck();
  // the rules of the group shown (the one chosen, before the service has it)
  const groupPolicy = scopePolicy(doc?.config, shown.group);
  const rules = rulesActive(groupPolicy);
  // rules that decide without the address (a country, say) make the dynamic
  // way take over everything: it is shown as the full way, and greyed out
  const dynBy = st?.capture.dynamic_full_by ?? [];
  const dynamicFull = rules && dynBy.length > 0;
  const ruleName = (pid?: string, rid?: string) => {
    const set = groupPolicy?.policies.find((s) => s.id === pid);
    const find = (rs: typeof set extends undefined ? never : NonNullable<typeof set>['rules']): string | undefined => {
      for (const r of rs ?? []) {
        if (r.id === rid) return r.name || r.id;
      }
      return undefined;
    };
    return (set && rid && find(set.rules)) || set?.name || rid || '';
  };
  const dynamicWhy = [...new Set(dynBy.map((c) => ruleName(c.policy, c.rule)).filter(Boolean))];
  const effScope: Scope = shown.scope === 'dynamic' && dynamicFull ? 'all' : shown.scope;
  const ways = SCOPES.filter((s) => !(dynamicFull && s === 'dynamic'));

  const press = (m: Mode) => {
    if (m === 'off') return want({ ...shown, mode: 'off' });
    if (m === shown.mode) {
      // pressing the selected one steps through its ways (without rules
      // the rule mode has none: it carries the members only)
      if (!modes || (m === 'rule' && !rules)) return;
      const nextScope = ways[(ways.indexOf(effScope) + 1) % ways.length];
      return want(m === 'rule' ? { ...shown, scope: nextScope } : { ...shown, lan: shown.lan === 'direct' ? 'exit' : 'direct' });
    }
    if (m === 'global' && !exitable) return;
    want({ ...shown, mode: m, exit: shown.exit.length ? shown.exit : paths.slice(0, 1) });
  };
  /** Sets the given choices and connects. */
  const choose = (next: Partial<CaptureMode>) => want({
    mode: (next.mode === 'global' ? 'global' : next.mode === 'rule' ? 'rule' : shown.mode === 'off' ? (cap?.mode === 'global' ? 'global' : 'rule') : shown.mode),
    scope: (next.scope as Scope) ?? shown.scope,
    lan: (next.lan as Lan) ?? shown.lan,
    exit: next.exit?.length ? next.exit : shown.exit,
    group: next.group !== undefined ? next.group : shown.group,
  });
  const setOnLoss = (block: boolean) => save((c) => { c.tun = { ...c.tun, on_loss: block ? 'block' : 'open' }; })
    .catch((e) => toast.error(String((e as Error).message || e)));

  return {
    // scope: the way as it works (the dynamic way taking over everything is the full one)
    mode: shown.mode, scope: effScope, lan: shown.lan, exit: shown.exit, modes, rules, exitable, running, paths,
    /** the rule group in use ('' = default) and the groups to choose from */
    group: shown.group, groups: groupsOf(doc?.config),
    /** the group shown cannot take traffic: in the rule mode every flow is rejected */
    unusable: !!check[shown.group]?.unusable,
    /** whether a group ('' = default) cannot take traffic */
    groupUnusable: (id: string) => !!check[id]?.unusable,
    /** the dynamic way takes over everything (rules by country and the like), and the rules that make it */
    dynamicFull, dynamicWhy,
    /** the rule mode shows as the members mode: no rules, or the members way */
    members: !rules || shown.scope === 'members',
    /** kept for the controls' look; presses are never refused */
    busy: false,
    onLoss: (doc?.config.tun.on_loss || 'block') as 'block' | 'open',
    press, choose, setOnLoss,
    /** On or off; on comes back in the configured mode. */
    toggle: () => (shown.mode === 'off' ? press(cap?.mode === 'global' && exitable ? 'global' : 'rule') : press('off')),
  };
}
