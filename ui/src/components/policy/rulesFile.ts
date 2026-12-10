// Rules as a file: condition sets, policy sets and the direct entry in one
// YAML document, the format hy2scale nodes export (version 1). Sets
// reference each other by name, so a file moves between nodes and
// clients. Loaded on demand (with the YAML parser).
import { parse, stringify } from 'yaml';
import type { Action, Cond, End, PolicyConfig, PolicySet, Rule } from '@/api/policy';
import { emptyPolicy, newId, newSetId } from './shared';

export interface FileSet { name: string; rules: Rule[]; default?: End }
export interface RulesFile { version: 1; direct?: string; conditions: FileSet[]; policies: FileSet[] }

type Names = { cond: (v: string) => string | undefined; policy: (v: string) => string | undefined };

function mapCond(c: Cond, n: Names, miss: string[]): Cond {
  switch (c.type) {
    case 'ref': { const r = n.cond(c.ref); if (r === undefined) miss.push(c.ref); return { type: 'ref', ref: r ?? c.ref }; }
    case 'not': return { type: 'not', item: mapCond(c.item, n, miss) };
    case 'all':
    case 'any': return { type: c.type, items: c.items.map((x) => mapCond(x, n, miss)) };
    case 'match': return c;
  }
}
function mapEnd<T extends Action | undefined>(a: T, n: Names, miss: string[]): T {
  if (a?.type === 'call') {
    const p = n.policy(a.policy);
    if (p === undefined) miss.push(a.policy);
    return { type: 'call', policy: p ?? a.policy } as T;
  }
  if (a?.type === 'flow') return { ...a, rules: mapRules(a.rules, n, miss), ...(a.default ? { default: mapEnd(a.default, n, miss) } : {}) };
  return a;
}
function mapRules(rules: Rule[], n: Names, miss: string[]): Rule[] {
  return rules.map((r) => {
    const out: Rule = { id: r.id, enabled: r.enabled, then: mapEnd(r.then, n, miss) };
    if (r.name) out.name = r.name;
    if (r.when) out.when = mapCond(r.when, n, miss);
    return out;
  });
}
// `enabled` only when false, as in the set dialog's config tab
const lean = (rules: Rule[]): unknown[] => rules.map(({ id, name, enabled, when, then }) => ({
  id, ...(name ? { name } : {}), ...(enabled ? {} : { enabled: false }), ...(when ? { when } : {}),
  then: then.type === 'flow' ? { ...then, rules: lean(then.rules) } : then,
}));

/** The rules as file text. */
export function exportRules(cfg: PolicyConfig | null | undefined): string {
  const p = cfg ?? emptyPolicy();
  const cond = new Map(p.conditions.map((s) => [s.id, s.name]));
  const pol = new Map(p.policies.map((s) => [s.id, s.name]));
  const n: Names = { cond: (v) => cond.get(v) ?? v, policy: (v) => pol.get(v) ?? v };
  const sets = (list: PolicySet[]) => list.map((s) => ({
    name: s.name,
    rules: lean(mapRules(s.rules, n, [])),
    ...(s.default ? { default: mapEnd(s.default, n, []) } : {}),
  }));
  const doc: Record<string, unknown> = { version: 1 };
  if (p.direct && pol.has(p.direct)) doc.direct = pol.get(p.direct);
  doc.conditions = sets(p.conditions);
  doc.policies = sets(p.policies);
  return stringify(doc, { lineWidth: 0 });
}

const asRules = (v: unknown): Rule[] => (Array.isArray(v) ? v : []).map((r: Record<string, any>) => ({
  ...r, id: r?.id ? String(r.id) : newId(), enabled: r?.enabled !== false,
  ...(r?.then?.type === 'flow' ? { then: { ...r.then, rules: asRules(r.then.rules) } } : {}),
} as Rule));

/** Parses file text; throws with a message on a malformed file. */
export function parseRules(text: string): RulesFile {
  const doc = parse(text) as Record<string, unknown> | null;
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) throw new Error('not a rules file');
  const sets = (v: unknown, key: string): FileSet[] => {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) throw new Error(`${key}: expected a list`);
    return v.map((s: Record<string, any>, i) => {
      const name = typeof s?.name === 'string' ? s.name.trim() : '';
      if (!name) throw new Error(`${key}[${i}]: name required`);
      return { name, rules: asRules(s.rules), ...(s.default ? { default: s.default as End } : {}) };
    });
  };
  const conditions = sets(doc.conditions, 'conditions');
  const policies = sets(doc.policies, 'policies');
  if (!conditions.length && !policies.length) throw new Error('no sets');
  return { version: 1, direct: typeof doc.direct === 'string' ? doc.direct : undefined, conditions, policies };
}

export interface ImportResult {
  next: PolicyConfig;
  added: number;
  skipped: number;
  /** per set: name and what was wrong */
  errors: { name: string; missing: string[] }[];
}

/**
 * Merges a file into the rules: new names are added, existing ones
 * skipped (or replaced with overwrite). A set naming an unknown set (or
 * one that failed itself) is left out and reported. The direct entry is
 * taken when none is set yet, or with overwrite.
 */
export function mergeRules(cur: PolicyConfig | null | undefined, data: RulesFile, overwrite: boolean): ImportResult {
  const base: PolicyConfig = cur ? JSON.parse(JSON.stringify(cur)) : emptyPolicy();
  base.conditions ??= [];
  base.policies ??= [];
  const ids = {
    condition: new Map(base.conditions.map((s) => [s.name, s.id])),
    policy: new Map(base.policies.map((s) => [s.name, s.id])),
  };
  type Job = { kind: 'condition' | 'policy'; set: FileSet; id: string; made: boolean };
  let jobs: Job[] = [];
  let skipped = 0;
  for (const [kind, list] of [['condition', data.conditions], ['policy', data.policies]] as const) {
    for (const s of list) {
      const have = ids[kind].get(s.name);
      if (have && !overwrite) { skipped++; continue; }
      const id = have ?? newSetId(kind);
      ids[kind].set(s.name, id);
      jobs.push({ kind, set: s, id, made: !have });
    }
  }
  // Leave out sets whose references do not resolve, until none is left.
  const errors: ImportResult['errors'] = [];
  for (;;) {
    const n: Names = { cond: (v) => ids.condition.get(v), policy: (v) => ids.policy.get(v) };
    const bad = jobs.map((j) => {
      const missing: string[] = [];
      mapRules(j.set.rules, n, missing);
      if (j.set.default) mapEnd(j.set.default, n, missing);
      return { j, missing: [...new Set(missing)] };
    }).filter((x) => x.missing.length);
    if (!bad.length) break;
    for (const { j, missing } of bad) {
      errors.push({ name: j.set.name, missing });
      if (j.made) ids[j.kind].delete(j.set.name);
    }
    jobs = jobs.filter((j) => !bad.some((b) => b.j === j));
  }
  const n: Names = { cond: (v) => ids.condition.get(v), policy: (v) => ids.policy.get(v) };
  for (const j of jobs) {
    const set: PolicySet = { id: j.id, name: j.set.name, rules: mapRules(j.set.rules, n, []), ...(j.set.default ? { default: mapEnd(j.set.default, n, []) } : {}) };
    const list = j.kind === 'condition' ? base.conditions : base.policies;
    const at = list.findIndex((s) => s.id === j.id);
    if (at >= 0) list[at] = set; else list.push(set);
  }
  if (data.direct && (overwrite || !base.direct)) {
    const id = ids.policy.get(data.direct);
    if (id && base.policies.some((s) => s.id === id)) base.direct = id;
  }
  return { next: base, added: jobs.length, skipped, errors };
}
