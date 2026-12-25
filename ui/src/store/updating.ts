import { create } from 'zustand';

/** An update is being put in place: the service may be the new version
 * already while this app is still the old one, about to close. */
export const useUpdating = create<{ version: string | null; setVersion: (v: string | null) => void }>((set) => ({
  version: null,
  setVersion: (version) => set({ version }),
}));
