import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Button, HoverTip, IconButton, Input, MultiSelect, Select, SegmentedControl, IconX } from '@hy2scale/ui';
import type { Cond, CondField } from '@/api/policy';
import { FIELDS, fieldInfo, parseAppValues, parseValues } from './shared';
import { PlacePicker } from './PlacePicker';
import { subscribeFlows, useLive } from '@/store/live';

const MAX_DEPTH = 4;

export interface CondContext {
  /** Condition sets that may be referenced (the edited one excluded). */
  conditions: { id: string; name: string }[];
  /** A GeoIP database is configured (country / ASN fields work). */
  geo: boolean;
}

/**
 * Editor of a rule's condition. Groups (all / any) nest; any node can be
 * negated; leaves are a field and its values, or a condition set.
 */
export default function CondEditor({ value, onChange, ctx }: { value?: Cond; onChange: (c: Cond | undefined) => void; ctx: CondContext }) {
  const { t } = useTranslation();
  // The root is always edited as a group; one "all" with no items = always.
  const root: Cond = value && (value.type === 'all' || value.type === 'any') ? value : { type: 'all', items: value ? [value] : [] };
  const set = (c: Cond) => {
    if ((c.type === 'all' || c.type === 'any') && c.items.length === 0) onChange(undefined);
    else if (c.type === 'all' && c.items.length === 1) onChange(c.items[0]);
    else onChange(c);
  };
  return (
    <div className="cond" data-testid="cond-editor">
      <Node value={root} onChange={set} depth={1} ctx={ctx} root />
      {(root.type === 'all' || root.type === 'any') && root.items.length === 0 && <span className="cond-always">{t('policy.always')}</span>}
    </div>
  );
}

function Node({ value, onChange, onRemove, depth, ctx, root }: {
  value: Cond; onChange: (c: Cond) => void; onRemove?: () => void; depth: number; ctx: CondContext; root?: boolean;
}) {
  const { t } = useTranslation();
  const negated = value.type === 'not';
  const inner = value.type === 'not' ? value.item : value;
  const setInner = (c: Cond) => onChange(negated ? { type: 'not', item: c } : c);
  const toggleNot = () => onChange(negated ? inner : { type: 'not', item: inner });

  const notBtn = (
    <button type="button" className={clsx('cond-not', negated && 'on')} onClick={toggleNot} title={t('policy.negate')} data-testid="cond-not">
      {t('policy.not')}
    </button>
  );
  const remove = onRemove && <IconButton icon={IconX} label={t('app.delete')} variant="subtle" onClick={onRemove} />;

  if (inner.type === 'all' || inner.type === 'any') {
    const items = inner.items;
    const setItems = (next: Cond[]) => setInner({ type: inner.type, items: next });
    const add = (c: Cond) => setItems([...items, c]);
    return (
      <div className={clsx('cond-group', root && 'root', negated && 'negated')} data-testid="cond-group">
        <div className="cond-group-head">
          {!root && notBtn}
          {items.length > 1 && (
            <SegmentedControl<'all' | 'any'> size="sm"
              items={[{ key: 'all', label: t('policy.all') }, { key: 'any', label: t('policy.any') }]}
              value={inner.type}
              onChange={(k) => setInner({ type: k, items })}
            />
          )}
          <span className="spacer" />
          {remove}
        </div>
        {items.map((c, i) => (
          <Node key={i} value={c} depth={depth + 1} ctx={ctx}
            onChange={(n) => setItems(items.map((x, j) => (j === i ? n : x)))}
            onRemove={() => setItems(items.filter((_, j) => j !== i))} />
        ))}
        <div className="cond-add">
          <Button size="sm" variant="ghost" onClick={() => add({ type: 'match', field: 'dst_ip', values: [] })} data-testid="cond-add-field">
            + {t('policy.addField')}
          </Button>
          {ctx.conditions.length > 0 && (
            <Button size="sm" variant="ghost" onClick={() => add({ type: 'ref', ref: ctx.conditions[0].id })} data-testid="cond-add-ref">
              + {t('policy.addRef')}
            </Button>
          )}
          {depth < MAX_DEPTH && (
            <Button size="sm" variant="ghost" onClick={() => add({ type: inner.type === 'all' ? 'any' : 'all', items: [] })} data-testid="cond-add-group">
              + {t('policy.addGroup')}
            </Button>
          )}
        </div>
      </div>
    );
  }

  if (inner.type === 'ref') {
    const known = ctx.conditions.some((c) => c.id === inner.ref);
    return (
      <div className={clsx('cond-leaf', negated && 'negated')} data-testid="cond-ref">
        {notBtn}
        <span className="cond-label">{t('policy.condSet')}</span>
        <div className="cond-value">
          <Select value={inner.ref} onChange={(e) => setInner({ type: 'ref', ref: e.target.value })}
            options={[
              ...ctx.conditions.map((c) => ({ value: c.id, label: c.name })),
              ...(known ? [] : [{ value: inner.ref, label: inner.ref, disabled: true }]),
            ]} />
        </div>
        {remove}
      </div>
    );
  }

  if (inner.type !== 'match') return null;
  const info = fieldInfo(inner.field);
  // a node's own field (imported): shown as it is, not editable here
  if (info.server) {
    return (
      <div className={clsx('cond-leaf', negated && 'negated')} data-testid="cond-leaf">
        {notBtn}
        <div className="cond-field">
          <Select value={inner.field} disabled options={[{ value: inner.field, label: t(`policy.field.${inner.field}`, { defaultValue: inner.field }) }]} />
        </div>
        <div className="cond-value">
          <Input value={inner.values.map((v) => (inner.field === 'src_kind' ? t(`policy.kind.${v}`, { defaultValue: v }) : v)).join(', ')} disabled />
          <div className="cond-hint">{t('policy.notHere')}</div>
        </div>
        {remove}
      </div>
    );
  }
  const textInput = (

            <HoverTip side="bottom" label={info.syntax && (
              <span className="cond-syntax" data-testid="cond-syntax">
                {info.syntax.map((x) => <span key={x.ex} className="cond-syntax-row"><code>{x.ex}</code><span>{t(x.key)}</span></span>)}
                <span className="cond-syntax-foot">{t('policy.syntax.many')}</span>
              </span>
            )}>
              <span className="cond-values-wrap">
                <ValuesInput values={inner.values} placeholder={info.placeholder} onChange={(v) => setInner({ ...inner, values: v })}
                  parse={info.input === 'app' ? parseAppValues : parseValues} />
              </span>
            </HoverTip>
  );
  return (
    <div className={clsx('cond-leaf', negated && 'negated')} data-testid="cond-leaf">
      {notBtn}
      <div className="cond-field">
        <Select value={inner.field} onChange={(e) => setInner({ type: 'match', field: e.target.value as CondField, values: [] })}
          options={FIELDS.map((f) => ({
            value: f.field,
            label: t(`policy.field.${f.field}`),
            disabled: f.geo && !ctx.geo && f.field !== inner.field,
            detail: f.geo && !ctx.geo ? t('policy.needGeoip') : undefined,
          }))} />
      </div>
      <div className="cond-value">
        {info.input === 'place'
          ? <PlacePicker values={inner.values} onChange={(v) => setInner({ ...inner, values: v })} fallback={textInput} />
          : info.input === 'text'
          ? textInput
          : info.input === 'app'
          ? <div className="cond-app">{textInput}<SeenApps values={inner.values} onAdd={(v) => setInner({ ...inner, values: [...inner.values, v] })} /></div>
          : (
            <MultiSelect testId="cond-multi"
              options={(info.choices || []).map((c) => ({ value: c, label: c.toUpperCase() }))}
              value={inner.values}
              onChange={(v) => setInner({ ...inner, values: v })}
              placeholder={t('policy.pickValues')}
            />
          )}
        {info.geo && !ctx.geo && <div className="cond-hint">{t('policy.needGeoip')}</div>}
      </div>
      {remove}
    </div>
  );
}

/** Free-text values; the typed text is kept while editing. */
function ValuesInput({ values, placeholder, onChange, parse = parseValues }: {
  values: string[]; placeholder?: string; onChange: (v: string[]) => void; parse?: (s: string) => string[];
}) {
  const [text, setText] = useState(values.join(', '));
  useEffect(() => {
    if (parse(text).join(',') !== values.join(',')) setText(values.join(', '));
  }, [values.join(',')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Input value={text} placeholder={placeholder} data-testid="cond-values"
      onChange={(e) => { setText(e.target.value); onChange(parse(e.target.value)); }} />
  );
}

/** The programs seen in this device's connections, to add one as a value. */
function SeenApps({ values, onAdd }: { values: string[]; onAdd: (v: string) => void }) {
  const { t } = useTranslation();
  useEffect(() => subscribeFlows(), []);
  const data = useLive((s) => s.flows);
  const apps = useMemo(() => {
    // one entry per program name (any case), as the connections show it
    const seen = new Map<string, string>();
    for (const f of [...(data?.live ?? []), ...(data?.recent ?? [])]) {
      const name = f.process?.replace(/\.exe$/i, '');
      if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
    }
    const have = new Set(values.map((v) => v.toLowerCase()));
    return [...seen.entries()].filter(([key]) => !have.has(key)).map(([, name]) => name)
      .sort((a, b) => a.localeCompare(b));
  }, [data, values]);
  if (!apps.length) return null;
  return (
    <Select className="cond-app-pick" value="" placeholder={t('policy.app.pick')} searchable testId="cond-app-pick"
      onChange={(e) => e.target.value && onAdd(e.target.value)}
      options={apps.map((name) => ({ value: name, label: name }))} />
  );
}
