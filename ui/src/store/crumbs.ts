import { create } from 'zustand';

/**
 * Console layout: the page's own directory (its list in the second column)
 * names the item shown, for the path in the content bar.
 */
interface Crumbs {
  count?: number;
  current?: string;
  set: (c: { count?: number; current?: string } | null) => void;
}

export const useCrumbs = create<Crumbs>((set) => ({
  set: (c) => set({ count: c?.count, current: c?.current }),
}));
