import { useState, useRef, useCallback, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Input, FormGroup, SortableList } from '@hy2scale/ui';

interface TargetItem {
  id: number;
  value: string;
}

interface TargetListProps {
  type: 'ip' | 'domain';
  value: string[];
  onChange: (targets: string[]) => void;
  label?: string;
}

let nextId = 1;

const DOMAIN_RE = /^(\*\.)?[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)*\.[a-zA-Z]{2,}$/;
const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isIPv4(s: string): boolean {
  return V4.test(s);
}

function isIPv6(s: string): boolean {
  if (!s.includes(':') || s.includes('%') || /[^0-9a-fA-F:.]/.test(s)) return false;
  try {
    // The URL parser implements the full IPv6 grammar (::, embedded v4).
    new URL(`http://[${s}]/`);
    return true;
  } catch {
    return false;
  }
}

/** An address, a CIDR or an IPv4 range ("a-b"); empty passes. */
export function validateIP(val: string): boolean {
  const s = val.trim();
  if (!s) return true;
  const cidr = /^([^/]+)\/(\d{1,3})$/.exec(s);
  if (cidr) {
    const bits = Number(cidr[2]);
    if (isIPv4(cidr[1])) return bits >= 1 && bits <= 32;
    return isIPv6(cidr[1]) && bits >= 1 && bits <= 128;
  }
  const range = /^([^-]+)-([^-]+)$/.exec(s);
  if (range) return isIPv4(range[1].trim()) && isIPv4(range[2].trim());
  return isIPv4(s) || isIPv6(s);
}

function validateDomain(val: string): boolean {
  if (!val) return true;
  return DOMAIN_RE.test(val);
}

/** Ordered IP or domain list with per-row validation (red border). */
export function TargetList({ type, value, onChange, label }: TargetListProps) {
  const { t } = useTranslation();
  const validate = type === 'ip' ? validateIP : validateDomain;

  const [items, setItems] = useState<TargetItem[]>(() =>
    (value.length > 0 ? value : ['']).map((v) => ({ id: nextId++, value: v }))
  );
  // What was last emitted, so the post-commit effect does not echo the
  // initial value back to the parent.
  const lastEmitted = useRef<string>(JSON.stringify(value.length > 0 ? value : ['']));

  // A different value from the parent (another record opened): take it.
  useEffect(() => {
    const incoming = value.length > 0 ? value : [''];
    const j = JSON.stringify(incoming);
    if (j !== lastEmitted.current) {
      lastEmitted.current = j;
      setItems(incoming.map((v) => ({ id: nextId++, value: v })));
    }
  }, [value]);

  // Emit AFTER commit, never inside a setItems updater (an updater calling
  // the parent's setState races with live re-renders and drops focus).
  useEffect(() => {
    const vals = items.map((it) => it.value);
    const j = JSON.stringify(vals);
    if (j !== lastEmitted.current) {
      lastEmitted.current = j;
      onChange(vals);
    }
  }, [items, onChange]);

  const updateItem = useCallback((id: number, val: string) => {
    setItems((prev) => prev.map((it) => it.id === id ? { ...it, value: val } : it));
  }, []);

  const addItem = useCallback(() => {
    setItems((prev) => [...prev, { id: nextId++, value: '' }]);
  }, []);

  const removeItem = useCallback((id: number) => {
    setItems((prev) => {
      const next = prev.filter((it) => it.id !== id);
      if (next.length === 0) next.push({ id: nextId++, value: '' });
      return next;
    });
  }, []);

  const placeholder = type === 'ip' ? t('target.ipHint') : t('target.domainHint');
  const addLabel = type === 'ip' ? t('target.addIP') : t('target.addDomain');

  return (
    <FormGroup label={label || (type === 'ip' ? t('target.ips') : t('target.domains'))} required>
      <SortableList
        items={items}
        onReorder={setItems}
        removeLabel={t('app.delete')}
        onRemove={(item) => removeItem(item.id)}
        addLabel={addLabel}
        onAdd={addItem}
        renderItem={(item) => (
          <Input
            value={item.value}
            onChange={(e) => updateItem(item.id, e.target.value)}
            placeholder={placeholder}
            error={!validate(item.value)}
            className="mono"
          />
        )}
      />
    </FormGroup>
  );
}
