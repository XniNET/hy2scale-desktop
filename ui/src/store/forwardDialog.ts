import { create } from 'zustand';

/** The forwards dialog, opened for a node path (null: closed). */
export const useForwardDialog = create<{ path: string | null; show: (path: string | null) => void }>((set) => ({
  path: null,
  show: (path) => set({ path }),
}));
