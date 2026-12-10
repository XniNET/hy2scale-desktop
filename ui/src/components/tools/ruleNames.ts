import type { PolicyConfig, Rule } from '@/api';

function findRule(rules: Rule[], id: string): Rule | undefined {
  for (const r of rules) {
    if (r.id === id) return r;
    if (r.then?.type === 'flow') {
      const hit = findRule(r.then.rules, id);
      if (hit) return hit;
    }
  }
  return undefined;
}

/** A policy set's name by id ('' when unknown). */
export function policyName(policy: PolicyConfig | null | undefined, id?: string): string {
  if (!id) return '';
  return policy?.policies?.find((p) => p.id === id)?.name || '';
}

/** A rule's name by policy set and rule id ('' when unnamed or unknown). */
export function ruleName(policy: PolicyConfig | null | undefined, setId?: string, ruleId?: string): string {
  if (!setId || !ruleId) return '';
  const set = policy?.policies?.find((p) => p.id === setId);
  return (set && findRule(set.rules, ruleId)?.name) || '';
}
