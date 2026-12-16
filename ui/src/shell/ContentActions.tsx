import { type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { create } from 'zustand';
import { useLayout } from './area';

/**
 * The content's own actions (save what is shown, put it back, delete it):
 * in the console layout they sit at the right of the content's bar. The
 * bar gives the place; a page renders its buttons into it, live (their
 * loading and disabled states stay the page's).
 */
export const useContentBar = create<{ el: HTMLElement | null; set: (el: HTMLElement | null) => void }>((set) => ({
  el: null,
  set: (el) => set({ el }),
}));

/** The console bar's place for them. */
export function ContentActionsSlot() {
  const set = useContentBar((x) => x.set);
  return <div className="wb-content-actions" data-nodrag ref={set} data-testid="content-actions" />;
}

/** Renders the content's actions in the bar (console layout); nothing elsewhere. */
export function ContentActions({ children }: { children: ReactNode }) {
  const el = useContentBar((x) => x.el);
  if (useLayout() !== 'console' || !el) return null;
  return createPortal(children, el);
}
