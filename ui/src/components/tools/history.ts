import { create } from 'zustand';
import type { Decision, Explain } from '@/api';

export interface RouteTry {
  host: string;
  port: number;
  net: NonNullable<Explain['net']>;
  action?: Decision['action'];
}

interface HistoryState {
  items: RouteTry[];
  push: (t: RouteTry) => void;
}

/** The last route tests of this session (not stored). */
export const useRouteHistory = create<HistoryState>((set) => ({
  items: [],
  push: (t) => set((s) => ({
    items: [t, ...s.items.filter((x) => !(x.host === t.host && x.port === t.port && x.net === t.net))].slice(0, 10),
  })),
}));
