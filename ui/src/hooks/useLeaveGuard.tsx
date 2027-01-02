import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { UNSAFE_NavigationContext as NavigationContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, Modal } from '@hy2scale/ui';

/** What can be done with a form's edits. */
export interface Edits {
  /** true: saved; false: it was refused and says why. None: it cannot be saved as it is. */
  save?: () => Promise<boolean>;
  revert: () => unknown;
}

// The editors on the pages themselves that hold unsaved edits (a dialog
// covers the controls that would leave it).
const held = new Map<string, { current: Edits }>();
// the dialog's question, while the frame is there
let ask: (() => Promise<boolean>) | null = null;

/** Marks the page as holding unsaved edits while `dirty`. */
export function useUnsaved(dirty: boolean, edits: Edits) {
  const id = useId();
  const now = useRef(edits);
  now.current = edits;
  useLayoutEffect(() => {
    if (!dirty) return;
    held.set(id, now);
    return () => { held.delete(id); };
  }, [id, dirty]);
}

const leave = async () => held.size === 0 || !ask || ask();
/** Before unsaved edits are left: they are saved or reverted first, as chosen; false: stay. */
export const useMayLeave = () => leave;

const historyIdx = () => (window.history.state as { idx?: number } | null)?.idx ?? 0;

/**
 * Going to another page asks first, back and forward (a mouse's buttons)
 * included. Mounted once, inside the router. Closing the window does not
 * ask: the page stays as it is behind it.
 */
export function LeaveGuard() {
  const { t } = useTranslation();
  const { navigator } = useContext(NavigationContext);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [savable, setSavable] = useState(true);
  const answer = useRef<((go: boolean) => void) | null>(null);
  const finish = useCallback((go: boolean) => {
    if (go) held.clear(); // asked about once
    answer.current?.(go);
    answer.current = null;
    setSaving(false);
    setOpen(false);
  }, []);
  useEffect(() => {
    ask = () => new Promise((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setSavable([...held.values()].every((e) => e.current.save));
      setOpen(true);
    });
    return () => { ask = null; };
  }, []);
  const save = async () => {
    setSaving(true);
    for (const e of [...held.values()]) {
      if (!await e.current.save?.()) { finish(false); return; }
    }
    finish(true);
  };
  const revert = () => {
    for (const e of [...held.values()]) e.current.revert();
    finish(true);
  };

  useLayoutEffect(() => {
    let idx = historyIdx();
    const { push, replace } = navigator;
    const guarded = (go: typeof push): typeof push => (to, state, opts) => {
      const path = typeof to === 'string' ? to.split(/[?#]/)[0] : to.pathname;
      const run = () => { go.call(navigator, to, state, opts); idx = historyIdx(); };
      if (!held.size || !path || path === window.location.pathname) { run(); return; }
      void leave().then((ok) => { if (ok) run(); });
    };
    navigator.push = guarded(push);
    navigator.replace = guarded(replace);

    // Back and forward have happened by the time they are told: return to
    // the page, ask, and only then go. This listener is ahead of the router's.
    let skip = 0;
    const onPop = (e: PopStateEvent) => {
      const by = historyIdx() - idx;
      if (skip) { // our own return to the page
        skip--;
        e.stopImmediatePropagation();
        return;
      }
      if (!held.size || !by) { idx = historyIdx(); return; }
      e.stopImmediatePropagation();
      skip++;
      window.history.go(-by);
      void leave().then((ok) => { if (ok) window.history.go(by); });
    };
    window.addEventListener('popstate', onPop, true);
    return () => {
      navigator.push = push;
      navigator.replace = replace;
      window.removeEventListener('popstate', onPop, true);
    };
  }, [navigator]);
  return (
    <Modal open={open} onClose={() => { if (!saving) finish(false); }} title={t('app.unsaved')}
      footer={(
        <>
          <Button onClick={() => finish(false)} disabled={saving} data-testid="leave-stay">{t('app.cancel')}</Button>
          <span className="spacer" />
          <Button variant="danger" onClick={revert} disabled={saving} data-testid="leave-revert">{t('app.revert')}</Button>
          {savable && <Button variant="primary" onClick={save} loading={saving} data-testid="leave-save">{t('app.save')}</Button>}
        </>
      )}>
      <div className="hy-confirm-body" data-testid="leave-dialog">{t('app.unsavedAsk')}</div>
    </Modal>
  );
}
