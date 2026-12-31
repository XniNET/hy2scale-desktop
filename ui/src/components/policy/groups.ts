// Rule groups: self-contained sets of rules, one level deep like folders.
// The root rules (config.policy) are the default group; a group has the
// same sets and primary set (direct), so the set editors work on either
// through a scope: '' for the default group, else the group's id.
import { useQuery } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { getRulesCheck, type Config, type SetIssue, type SetIssues } from '@/api';
import type { PolicyConfig, RuleGroup } from '@/api/policy';
import { useConfig } from '@/hooks/useConfig';
import { emptyPolicy } from './shared';

/** The sets that cannot be used, per group ('' = default), as the service checks the saved rules. */
export function useRulesCheck(): Record<string, SetIssues> {
  const { data: doc } = useConfig();
  const { data } = useQuery({ queryKey: ['rules-check', doc?.revision], queryFn: getRulesCheck, enabled: !!doc, staleTime: Infinity });
  return data ?? {};
}

/** Why a set cannot be used, in words (set names from its group's rules). */
export function issueText(t: TFunction, issue: SetIssue, p: PolicyConfig | null | undefined): string {
  const names = new Map([...(p?.policies ?? []), ...(p?.conditions ?? [])].map((s) => [s.id, s.name]));
  const chain = issue.chain.map((id) => names.get(id) ?? id).join(' › ');
  if (issue.reason === 'depth') return t('policy.unusable.depth', { max: p?.max_depth || 16, chain });
  if (issue.reason === 'cycle') return t('policy.unusable.cycle', { chain });
  return t('policy.unusable.uses', { name: names.get(issue.chain[1]) ?? issue.chain[1] });
}

/** '' = the default group (the root rules), else a rule group's id. */
export type Scope = string;

/** The id of a new group ("rg_" + 10 hex). */
export function newGroupId(): string {
  const b = new Uint8Array(5);
  crypto.getRandomValues(b);
  return 'rg_' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

const NONE: RuleGroup[] = [];

/** The rule groups besides the default one. */
export const groupsOf = (cfg: Config | undefined): RuleGroup[] => cfg?.policy?.groups ?? NONE;

/** A scope's rules as a policy block (the shared settings from the root); null when there are none. */
export function scopePolicy(cfg: Config | undefined, scope: Scope): PolicyConfig | null {
  if (!scope) return cfg?.policy ?? null;
  const g = groupsOf(cfg).find((x) => x.id === scope);
  if (!g) return null;
  const base = cfg?.policy ?? emptyPolicy();
  return { ...base, groups: undefined, direct: g.direct || '', conditions: g.conditions ?? [], policies: g.policies ?? [] };
}

/** What a save edits for a scope: the root policy block, or the group (the same fields). */
export function scopeTarget(c: Config, scope: Scope): Pick<PolicyConfig, 'direct' | 'conditions' | 'policies'> {
  if (!scope) return c.policy ?? (c.policy = emptyPolicy());
  const g = groupsOf(c).find((x) => x.id === scope);
  if (!g) throw new Error(`rule group ${scope} is gone`);
  g.conditions ??= [];
  g.policies ??= [];
  g.direct ??= '';
  return g;
}

/** The group the rule mode uses ('' = default), as configured. */
export const currentGroup = (cfg: Config | undefined): Scope => {
  const id = cfg?.capture?.group || '';
  return id && groupsOf(cfg).some((g) => g.id === id) ? id : '';
};

/** After sets of a scope are removed: a primary set that is gone passes to the first policy set left. */
export function keepPrimary(p: Pick<PolicyConfig, 'direct' | 'policies'>) {
  if (p.direct && !p.policies.some((s) => s.id === p.direct)) p.direct = p.policies[0]?.id ?? '';
}

/** The groups in the rule mode's order: the default group, then the rest. */
export function groupChoices(cfg: Config | undefined): { id: Scope; group?: RuleGroup }[] {
  return [{ id: '' }, ...groupsOf(cfg).map((g) => ({ id: g.id, group: g }))];
}
