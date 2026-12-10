import { create } from 'zustand';
import { readStored, writeStored } from '@hy2scale/ui';

/**
 * Pages that have both a list and a topology view. The top bar title of such
 * a page is the switch; the topology view takes the whole content area.
 */
export type PageView = 'list' | 'topo';
export const TOPO_PAGES = ['nodes'] as const;
export type TopoPage = (typeof TOPO_PAGES)[number];

const KEY = (page: string) => `hy-view:${page}`;

function initial(page: TopoPage): PageView {
  const v = readStored(KEY(page));
  if (v === 'list' || v === 'topo') return v;
  return 'topo';
}

interface PageViewState {
  views: Record<TopoPage, PageView>;
  setView: (page: TopoPage, v: PageView) => void;
  toggle: (page: TopoPage) => void;
}

export const usePageViewStore = create<PageViewState>((set, get) => ({
  views: { nodes: initial('nodes') },
  setView: (page, v) => {
    writeStored(KEY(page), v);
    set({ views: { ...get().views, [page]: v } });
  },
  toggle: (page) => get().setView(page, get().views[page] === 'topo' ? 'list' : 'topo'),
}));

export function isTopoPage(page: string): page is TopoPage {
  return (TOPO_PAGES as readonly string[]).includes(page);
}

/** [current view, setter] for one page. */
export function usePageView(page: TopoPage): [PageView, (v: PageView) => void] {
  const v = usePageViewStore((s) => s.views[page]);
  const setView = usePageViewStore((s) => s.setView);
  return [v, (nv: PageView) => setView(page, nv)];
}
