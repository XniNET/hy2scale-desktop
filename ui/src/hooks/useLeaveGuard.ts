import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef } from 'react';
import { UNSAFE_NavigationContext as NavigationContext } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useConfirm } from '@hy2scale/ui';

// The editors on the pages themselves that hold unsaved edits (a dialog
// covers the controls that would leave it).
const held = new Set<string>();

/** Marks the page as holding unsaved edits while `dirty`. */
export function useUnsaved(dirty: boolean) {
  const id = useId();
  useLayoutEffect(() => {
    if (!dirty) return;
    held.add(id);
    return () => { held.delete(id); };
  }, [id, dirty]);
}

/** Asks before unsaved edits are dropped; true when there are none or they may go. */
export function useMayLeave(): () => Promise<boolean> {
  const { t } = useTranslation();
  const confirm = useConfirm();
  return useCallback(async () => held.size === 0 || confirm({
    title: t('app.discard'), message: t('app.discardConfirm'), danger: true,
    confirmText: t('app.discard'), cancelText: t('app.cancel'),
  }), [confirm, t]);
}

/** Going to another page asks first; mounted once, inside the router. */
export function LeaveGuard() {
  const { navigator } = useContext(NavigationContext);
  const mayLeave = useMayLeave();
  const ask = useRef(mayLeave);
  ask.current = mayLeave;
  useEffect(() => {
    const { push, replace } = navigator;
    const guarded = (go: typeof push): typeof push => (to, state, opts) => {
      const path = typeof to === 'string' ? to.split(/[?#]/)[0] : to.pathname;
      if (held.size === 0 || !path || path === window.location.pathname) { go.call(navigator, to, state, opts); return; }
      void ask.current().then((ok) => { if (ok) go.call(navigator, to, state, opts); });
    };
    navigator.push = guarded(push);
    navigator.replace = guarded(replace);
    return () => { navigator.push = push; navigator.replace = replace; };
  }, [navigator]);
  return null;
}
