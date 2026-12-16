import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react';
import { create } from 'zustand';

/**
 * A page's actions in the title bar's right part: things done to the page
 * as a whole (invite, add a gateway, switch the view, pause). Actions on
 * selected items stay on the page.
 */
export interface BarAction {
  key: string;
  icon: ReactNode;
  label: string;
  onClick?: (e: MouseEvent<HTMLElement>) => void;
  /** a hover menu with further choices */
  menu?: (close: () => void) => ReactNode;
  /** shown pressed (a running pause, the current view) */
  active?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** always shown, at the right end (a view switch): never folded into "more" */
  pin?: boolean;
  testId?: string;
}

interface Registered extends BarAction { id: string }

interface State {
  owner: string | null;
  actions: Registered[];
  /** the page's directory panel (console layout) lists the actions as its first section: the bar does not */
  panel: boolean;
  set: (owner: string, actions: Registered[]) => void;
  clear: (owner: string) => void;
}

export const useBarActions = create<State>((set, get) => ({
  owner: null,
  actions: [],
  panel: false,
  set: (owner, actions) => set({ owner, actions }),
  clear: (owner) => { if (get().owner === owner) set({ owner: null, actions: [] }); },
}));

let seq = 0;

/**
 * Puts the page's actions in the title bar while the page is shown. The
 * bar is told again only when an action appears, goes or changes its
 * look; the handlers are always the page's latest.
 */
export function usePageActions(page: string, actions: (BarAction | false | null | undefined)[]) {
  const list = actions.filter(Boolean) as BarAction[];
  const latest = useRef(new Map<string, BarAction>());
  latest.current = new Map(list.map((a) => [a.key, a]));
  const owner = useRef(`${page}#${++seq}`);
  const sig = list.map((a) => [a.key, a.label, a.active, a.danger, a.disabled, a.pin, !!a.menu].join('|')).join(';');
  useEffect(() => {
    const id = owner.current;
    useBarActions.getState().set(id, list.map((a) => ({
      ...a,
      id: `${id}:${a.key}`,
      label: a.label.replace(/^\+\s*/, ''),
      onClick: (e) => latest.current.get(a.key)?.onClick?.(e),
      menu: a.menu ? (close) => latest.current.get(a.key)?.menu?.(close) : undefined,
    })));
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => useBarActions.getState().clear(owner.current), []);
}
