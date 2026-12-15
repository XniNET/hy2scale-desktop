import { create } from 'zustand';

export type RemoteTab = 'manage' | 'access';

/** A node's remote dialog: the node path it is open for (null: closed) and its tab. */
export const useRemote = create<{
  path: string | null;
  tab: RemoteTab;
  show: (path: string | null, tab?: RemoteTab) => void;
  setTab: (tab: RemoteTab) => void;
}>((set) => ({
  path: null,
  tab: 'manage',
  show: (path, tab = 'manage') => set({ path, tab }),
  setTab: (tab) => set({ tab }),
}));
