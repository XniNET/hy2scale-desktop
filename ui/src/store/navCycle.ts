import { useEffect, useRef } from 'react';
import { create } from 'zustand';

/**
 * What a page's own title-bar button steps through while the page is shown:
 * its sub-pages, rooms or settings parts. A click moves to the next one
 * (after the last, the first); with `menu` the button also carries an
 * up/down mark and hovering it lists the items.
 */
export interface NavCycle {
  items: { key: string; label: string }[];
  current: string | null;
  select: (key: string) => void;
  menu?: boolean;
}

interface State {
  cycles: Record<string, NavCycle | undefined>;
  set: (page: string, c: NavCycle | undefined) => void;
}

export const useNavCycles = create<State>((set, get) => ({
  cycles: {},
  set: (page, c) => set({ cycles: { ...get().cycles, [page]: c } }),
}));

/** The next item after the current one, wrapping round. */
export function nextKey(c: NavCycle): string | undefined {
  if (c.items.length === 0) return undefined;
  const i = c.items.findIndex((x) => x.key === c.current);
  return c.items[(i + 1) % c.items.length].key;
}

/** Offers the page's items to its title-bar button while the page is shown. */
export function useNavCycle(page: string, items: { key: string; label: string }[] | null, current: string | null, select: (key: string) => void, menu = false) {
  const latest = useRef(select);
  latest.current = select;
  const sig = items ? items.map((x) => `${x.key}=${x.label}`).join('|') + '#' + current : '';
  useEffect(() => {
    useNavCycles.getState().set(page, items && items.length > 1
      ? { items, current, menu, select: (key) => latest.current(key) }
      : undefined);
  }, [page, sig, menu]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => useNavCycles.getState().set(page, undefined), [page]);
}
