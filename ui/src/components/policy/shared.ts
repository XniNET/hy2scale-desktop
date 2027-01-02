import type { TFunction } from 'i18next';
import type { Action, Cond, CondField, End, PolicyConfig, PolicySet, ConditionSet, Rule, SetRef } from '@/api/policy';

/** Client-side id of a new rule. */
export const newId = () => 'r' + Math.random().toString(36).slice(2, 10);

/** Id of a new set, as the node makes them ("ps_" / "cs_" + 10 hex). */
export function newSetId(kind: SetKind): string {
  const b = new Uint8Array(5);
  crypto.getRandomValues(b);
  return (kind === 'policy' ? 'ps_' : 'cs_') + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export type ValueInput = 'text' | 'choice' | 'place' | 'app';

export interface FieldInfo {
  field: CondField;
  input: ValueInput;
  choices?: string[];
  placeholder?: string;
  /** needs a GeoIP database */
  geo?: boolean;
  /** a node's field (its sources); kept read-only on this device */
  server?: boolean;
  /** the forms a value takes, shown on hover: an example and what it means (i18n key) */
  syntax?: { ex: string; key: string }[];
}

const IP_SYNTAX = [
  { ex: '192.0.2.1', key: 'policy.syntax.ipOne' },
  { ex: '192.0.2.0/24', key: 'policy.syntax.ipCidr' },
  { ex: '192.0.2.10-192.0.2.20', key: 'policy.syntax.ipRange' },
  { ex: '2001:db8::/32', key: 'policy.syntax.ipV6' },
];
const PORT_SYNTAX = [
  { ex: '443', key: 'policy.syntax.portOne' },
  { ex: '8000-9000', key: 'policy.syntax.portRange' },
];

export const SOURCE_KINDS = ['local', 'forward', 'socks5', 'http', 'ss', 'trojan', 'hy2', 'ikev2', 'l2tp', 'openvpn', 'wireguard', 'access', 'relay'];
export const PROTOS = ['tcp', 'udp', 'icmp'];

/** Fields of a connection this device decides on, in the order the editor offers them. */
export const FIELDS: FieldInfo[] = [
  { field: 'app', input: 'app' },
  { field: 'src_ip', input: 'text', placeholder: '192.0.2.0/24', syntax: IP_SYNTAX },
  { field: 'src_port', input: 'text', placeholder: '1024-65535', syntax: PORT_SYNTAX },
  { field: 'proto', input: 'choice', choices: PROTOS },
  { field: 'dst_ip', input: 'text', placeholder: '198.51.100.0/24', syntax: IP_SYNTAX },
  { field: 'dst_port', input: 'text', placeholder: '443, 8000-9000', syntax: PORT_SYNTAX },
  { field: 'dst_domain', input: 'text', placeholder: 'example.com, =exact.com, ~keyword', syntax: [
    { ex: 'example.com', key: 'policy.syntax.domainSuffix' },
    { ex: '=example.com', key: 'policy.syntax.domainExact' },
    { ex: '*.example.com', key: 'policy.syntax.domainSub' },
    { ex: '~example', key: 'policy.syntax.domainKeyword' },
  ] },
  { field: 'dst_geo', input: 'place', placeholder: 'JP, DE', geo: true, syntax: [
    { ex: 'JP', key: 'policy.syntax.country' },
  ] },
  { field: 'dst_asn', input: 'text', placeholder: '13335', geo: true, syntax: [
    { ex: '13335', key: 'policy.syntax.asn' },
    { ex: 'AS13335', key: 'policy.syntax.asnPrefix' },
  ] },
];

/** Fields only a node has (its inbound services); shown, not offered. */
export const SERVER_FIELDS: FieldInfo[] = [
  { field: 'src_kind', input: 'choice', choices: SOURCE_KINDS, server: true },
  { field: 'user', input: 'text', server: true },
  { field: 'src_node', input: 'text', server: true },
  { field: 'in_iface', input: 'text', server: true },
  { field: 'src_mac', input: 'text', server: true },
];

export const fieldInfo = (f: CondField): FieldInfo =>
  FIELDS.find((x) => x.field === f) ?? SERVER_FIELDS.find((x) => x.field === f) ?? { field: f, input: 'text', server: true };

/** Values typed as one line: split on commas, spaces and new lines. */
export const parseValues = (s: string) => s.split(/[\s,]+/).map((v) => v.trim()).filter(Boolean);

/** One-line description of a condition, for lists and collapsed rows; groups `inside` it are in brackets. */
export function describeCond(c: Cond | undefined, t: TFunction, names: { cond: Map<string, string> }, inside = false): string {
  if (!c) return t('policy.always');
  switch (c.type) {
    case 'all':
    case 'any': {
      if (!c.items.length) return t('policy.always');
      const parts = c.items.map((x) => describeCond(x, t, names, c.items.length > 1 || inside));
      const text = parts.join(` ${t(c.type === 'all' ? 'policy.and' : 'policy.or')} `);
      return inside && parts.length > 1 ? `(${text})` : text;
    }
    case 'not': return `${t('policy.not')} ${describeCond(c.item, t, names, true)}`;
    case 'ref': return `[${names.cond.get(c.ref) || c.ref}]`;
    case 'match': {
      const vals = c.field === 'src_kind' ? c.values.map((v) => t(`policy.kind.${v}`, { defaultValue: v })) : c.values;
      const shown = vals.length > 3 ? `${vals.slice(0, 3).join(', ')} +${vals.length - 3}` : vals.join(', ');
      return `${t(`policy.field.${c.field}`)}: ${shown || '—'}`;
    }
  }
}

/** One-line description of an end or a nested flow. */
export function describeTerminal(x: Action, t: TFunction, policies: Map<string, string>): string {
  switch (x.type) {
    case 'result': return t(x.result ? 'policy.result.true' : 'policy.result.false');
    case 'flow': return t('policy.termKind.flow');
    case 'deny': return x.reject ? t('policy.term.reject') : t('policy.term.drop');
    case 'exit': return `${t('policy.term.exit')}: ${x.paths.join(' | ') || '—'}`;
    case 'iface': return `${t('policy.term.iface')}: ${x.iface}${x.src ? ` (${x.src})` : ''}`;
    case 'call': return `${t('policy.term.call')}: ${policies.get(x.policy) || x.policy}`;
    case 'default': return t('policy.term.default');
  }
}

/** The colour of an end, as a badge. */
export function endTone(x: Action): 'blue' | 'green' | 'red' | 'muted' {
  switch (x.type) {
    case 'exit':
    case 'iface': return 'blue';
    case 'default': return 'green';
    case 'deny': return 'red';
    case 'result': return x.result ? 'green' : 'red';
    default: return 'muted';
  }
}

/**
 * Which entries of a flow are open: by rule id, a flow's end by `endKey`.
 * One that is not listed: a rule is open (it was just added), an end closed.
 */
export type Folds = Record<string, boolean>;
/** The key of a flow's end; `of` is the rule holding a nested flow. */
export const endKey = (of?: string) => `end:${of ?? ''}`;

/** Every rule of a flow closed, the nested ones included. */
export function foldAll(rules: Rule[], out: Folds = {}): Folds {
  for (const r of rules) {
    out[r.id] = false;
    if (r.then.type === 'flow') foldAll(r.then.rules, out);
  }
  return out;
}

/** What to open to see an error's place ("rules[1].then.rules[0].when"). */
export function foldsAt(rules: Rule[], path: string): Folds {
  const out: Folds = {};
  let of: string | undefined;
  let rest = path;
  for (let list: Rule[] = rules; ;) {
    const m = /^rules\[(\d+)\](?:\.then\.(?=rules\[|default))?/.exec(rest);
    const r = m && list[Number(m[1])];
    if (!r) break;
    out[r.id] = true;
    of = r.id;
    rest = rest.slice(m[0].length);
    if (r.then.type !== 'flow') break;
    list = r.then.rules;
  }
  if (rest.startsWith('default')) out[endKey(of)] = true;
  return out;
}

export type SetKind = 'policy' | 'condition';

/** A set's end when its default is not set. */
export const builtinDefault = (k: SetKind): End => (k === 'policy' ? { type: 'default' } : { type: 'result', result: false });
export type AnySet = PolicySet | ConditionSet;

/** An empty policy block, as the node creates one (core policy.NewConfig). */
export const emptyPolicy = (): PolicyConfig => ({
  max_depth: 16,
  direct: '',
  system: {
    local: { enabled: false, dns: true, on_stop: 'open' },
    forward: { enabled: false, interfaces: [], sources: [], dns: true, on_stop: 'open' },
  },
  conditions: [],
  policies: [],
});

// ---- references (core policy Config.InternalRefs) ----

function condRefs(c: Cond | undefined, out: Set<string>) {
  if (!c) return;
  switch (c.type) {
    case 'all': case 'any': c.items.forEach((x) => condRefs(x, out)); break;
    case 'not': condRefs(c.item, out); break;
    case 'ref': out.add(c.ref); break;
  }
}

/** Every rule of a set, nested flows included. */
export function walkRules(rules: Rule[], fn: (r: Rule) => void) {
  for (const r of rules) {
    fn(r);
    if (r.then.type === 'flow') walkRules(r.then.rules, fn);
  }
}

/** The sets a set uses: conditions it references and policy sets it calls. */
export function setUses(s: AnySet): Set<string> {
  const out = new Set<string>();
  const end = (e: Action | undefined) => { if (e?.type === 'call') out.add(e.policy); };
  walkRules(s.rules, (r) => {
    condRefs(r.when, out);
    end(r.then);
    if (r.then.type === 'flow') end(r.then.default);
  });
  end(s.default);
  return out;
}

/** Who references set id: the direct entry, policy sets, condition sets. */
export function setRefs(cfg: PolicyConfig | null | undefined, id: string): SetRef[] {
  if (!cfg || !id) return [];
  const out: SetRef[] = [];
  if (cfg.direct === id) out.push({ kind: 'direct', id, name: '' });
  for (const cs of cfg.conditions || []) if (cs.id !== id && setUses(cs).has(id)) out.push({ kind: 'condition', id: cs.id, name: cs.name });
  for (const ps of cfg.policies || []) if (ps.id !== id && setUses(ps).has(id)) out.push({ kind: 'policy', id: ps.id, name: ps.name });
  return out;
}

/** The rule at 1-based positions ([2, 1] = rule 1 of the flow in rule 2). */
export function ruleAt(rules: Rule[], pos: number[]): Rule | undefined {
  let list = rules;
  let r: Rule | undefined;
  for (const p of pos) {
    r = list[p - 1];
    if (!r) return undefined;
    list = r.then.type === 'flow' ? r.then.rules : [];
  }
  return r;
}

/** A rule found by id anywhere in a set. */
export function ruleById(rules: Rule[], id: string): Rule | undefined {
  let found: Rule | undefined;
  walkRules(rules, (r) => { if (!found && r.id === id) found = r; });
  return found;
}

/**
 * The label of a rule position: its name, else "Rule 2.1"; a default end
 * "Otherwise" (a nested flow's: "Rule 2 · Otherwise").
 */
export function ruleLabel(t: TFunction, pos: number[], otherwise: boolean, name?: string): string {
  const n = pos.join('.');
  if (otherwise) return n ? `${t('policy.ruleN', { n })} · ${t('policy.otherwise')}` : t('policy.otherwise');
  return name || t('policy.ruleN', { n: n || '?' });
}
