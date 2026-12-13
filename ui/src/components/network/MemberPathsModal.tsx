import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import {
  Button, FormGroup, HoverTip, IconPower, IconStar, IconX, Input, Modal, SortableList, useToast,
} from '@hy2scale/ui';
import {
  checkMemberPathOf, getMemberPathsOf, setMemberPathsOf,
  type ClientMember, type ClientNetwork, type MemberPathMode,
} from '@/api';

/** One row of the editor: a built-in path (fixed) or a custom one (typed). */
interface Row {
  id: number;
  /** built-in path id; null for a custom path */
  pid: string | null;
  path: string;
}

let nextKey = 1;
/** Reasons a custom path cannot be saved with (the rest are passing states). */
const BLOCKING = new Set(['invalid', 'exit_mismatch']);

/** Preferred rows first, each group in its own order: the order paths are chosen in. */
function preferredFirst(rows: Row[], preferred: Set<number>): Row[] {
  return [...rows.filter((r) => preferred.has(r.id)), ...rows.filter((r) => !preferred.has(r.id))];
}

/**
 * This device's paths to one member: the built-in single-hop paths (kept,
 * switched on or off), custom multi-hop ones ending at that member, their
 * order, which are preferred, and the mode. Only this device's own choice.
 */
export function MemberPathsModal({ n, m, onClose }: { n: ClientNetwork; m: ClientMember | null; onClose: () => void }) {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const open = !!m;
  const key = ['member-paths-of', n.id, m?.device ?? ''];
  const { data: view } = useQuery({
    queryKey: key, enabled: open, refetchInterval: open ? 3000 : false,
    queryFn: () => getMemberPathsOf(n.id, m!.device),
  });

  const [mode, setMode] = useState<MemberPathMode>('quality');
  const [rows, setRows] = useState<Row[]>([]);
  const [preferred, setPreferred] = useState<Set<number>>(new Set());
  const [disabled, setDisabled] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  // seed the editor once per opening, from the first answer
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!open) { seeded.current = null; return; }
    if (!view || seeded.current === m!.device) return;
    seeded.current = m!.device;
    const next = view.paths.map((p) => ({ id: nextKey++, pid: p.builtin ? p.id : null, path: p.builtin ? p.path : p.path }));
    setRows(next);
    setMode(view.config.mode || 'quality');
    setPreferred(new Set(next.filter((_, i) => view.paths[i].preferred).map((r) => r.id)));
    setDisabled(new Set(next.filter((_, i) => view.paths[i].builtin && view.paths[i].disabled).map((r) => r.id)));
  }, [open, view, m]);

  const customs = rows.filter((r) => !r.pid && r.path.trim()).map((r) => r.path.trim());
  const checks = useQueries({
    queries: customs.map((p) => ({
      queryKey: ['member-path-check-of', n.id, m?.device ?? '', p], enabled: open, staleTime: 5000,
      queryFn: () => checkMemberPathOf(n.id, m!.device, p),
    })),
  });
  const checkOf = (p: string) => checks[customs.indexOf(p)]?.data;
  const blocked = customs.some((p) => BLOCKING.has(checkOf(p)?.reason || ''));

  const many = rows.length > 1;
  const togglePreferred = (r: Row) => {
    const next = new Set(preferred);
    if (next.has(r.id)) next.delete(r.id); else next.add(r.id);
    setPreferred(next);
    setRows((prev) => preferredFirst(prev, next));
  };
  const toggleDisabled = (r: Row) => {
    const next = new Set(disabled);
    if (next.has(r.id)) next.delete(r.id);
    else {
      next.add(r.id);
      const pref = new Set(preferred); pref.delete(r.id); setPreferred(pref);
      setRows((prev) => preferredFirst(prev, pref));
    }
    setDisabled(next);
  };
  const removeRow = (r: Row) => {
    setRows((prev) => prev.filter((x) => x.id !== r.id));
    const pref = new Set(preferred); pref.delete(r.id); setPreferred(pref);
  };
  const addRow = () => setRows((prev) => [...prev, { id: nextKey++, pid: null, path: '' }]);
  const editRow = (k: number, path: string) => setRows((prev) => prev.map((r) => (r.id === k ? { ...r, path } : r)));

  const save = async () => {
    if (!m || busy || blocked) return;
    const kept = rows.filter((r) => r.pid || r.path.trim());
    const idOf = (r: Row) => r.pid ?? `custom:${r.path.trim()}`;
    setBusy(true);
    try {
      await setMemberPathsOf(n.id, m.device, {
        mode,
        order: kept.map(idOf),
        preferred: kept.filter((r) => preferred.has(r.id)).map(idOf),
        disabled: kept.filter((r) => r.pid && disabled.has(r.id)).map(idOf),
        custom: kept.filter((r) => !r.pid).map((r) => r.path.trim()),
      });
      qc.invalidateQueries({ queryKey: ['member-paths-of', n.id] });
      qc.invalidateQueries({ queryKey: ['networks'] });
      onClose();
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  const name = m?.name || m?.device.slice(0, 12) || '';
  // only what stops a save is said here; the live state is in the member's details
  const problem = (r: Row) => {
    if (r.pid || !r.path.trim()) return '';
    const c = checkOf(r.path.trim());
    return c && BLOCKING.has(c.reason) ? t(`net.pathReason.${c.reason}`, { defaultValue: c.detail || c.reason }) : '';
  };

  return (
    <Modal open={open} onClose={onClose} wide title={t('net.pathsOf', { name: m?.name ? `@${m.name}` : name })}
      footer={<>
        <Button onClick={onClose}>{t('app.cancel')}</Button>
        <Button variant="primary" onClick={save} disabled={busy || blocked || !view} data-testid="member-paths-save">{t('app.save')}</Button>
      </>}>
      <FormGroup label={t('net.paths')}>
        <div className="exit-mode-options">
          {(['quality', 'aggregate'] as const).map((x) => (
            <label key={x} className="exit-mode-opt">
              <input type="radio" name="member-path-mode" checked={mode === x} onChange={() => setMode(x)} />
              {t(x === 'quality' ? 'exit.modeStability' : 'exit.modeSpeed')}
            </label>
          ))}
        </div>
        <SortableList
          items={rows}
          onReorder={(next) => setRows(preferredFirst(next, preferred))}
          removeLabel={t('app.delete')}
          addLabel={t('net.pathAdd')}
          onAdd={addRow}
          rowClassName={(r) => (r.pid && disabled.has(r.id) ? 'mpath-off' : undefined)}
          renderEnd={(r) => (r.pid ? (
            <HoverTip label={t(disabled.has(r.id) ? 'net.pathEnable' : 'net.pathDisable')}>
              <button type="button" className={clsx('mpath-end', disabled.has(r.id) && 'off')} onClick={() => toggleDisabled(r)}
                aria-label={t(disabled.has(r.id) ? 'net.pathEnable' : 'net.pathDisable')} data-testid="member-path-power">
                <IconPower size={15} />
              </button>
            </HoverTip>
          ) : (
            <HoverTip label={t('app.delete')}>
              <button type="button" className="hy-sortable-del" onClick={() => removeRow(r)} aria-label={t('app.delete')}>
                <IconX size={16} />
              </button>
            </HoverTip>
          ))}
          renderItem={(r) => {
            const off = !!r.pid && disabled.has(r.id);
            const text = problem(r);
            return (
              <div className={clsx('exit-path-row mpath-row', text && 'warn')} title={text || undefined}
                data-testid={text ? 'exit-path-warn' : undefined}>
                {many && (
                  <HoverTip label={t('net.pathPrefer')}>
                    <button type="button" className={clsx('mpath-star', preferred.has(r.id) && 'on')} disabled={off}
                      onClick={() => togglePreferred(r)} aria-pressed={preferred.has(r.id)} aria-label={t('net.pathPrefer')}
                      data-testid="member-path-prefer">
                      <IconStar size={14} />
                    </button>
                  </HoverTip>
                )}
                {r.pid ? <span className="mpath-fixed mono">{r.path}</span> : (
                  <Input value={r.path} onChange={(e) => editRow(r.id, e.target.value)} className="mpath-input mono"
                    placeholder={t('net.pathHint', { name: m?.name || name })} />
                )}
              </div>
            );
          }}
        />
      </FormGroup>
    </Modal>
  );
}
