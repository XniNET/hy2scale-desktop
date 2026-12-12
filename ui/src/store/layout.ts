import { create } from 'zustand';
import { readStored, writeStored } from '@hy2scale/ui';
import type { Layout } from '@/shell/area';

// The main window's layout, chosen in Settings: tabs in the title bar, or
// hy2scale's sidebar with an area panel.
const KEY = 'hy-layout';

interface LayoutState {
  layout: Layout;
  setLayout: (l: Layout) => void;
  /** the options menu at the right of the title bar (off by default) */
  prefsMenu: boolean;
  setPrefsMenu: (on: boolean) => void;
}

const PREFS_KEY = 'hy-prefs-menu';

export const useLayoutStore = create<LayoutState>((set) => ({
  layout: readStored(KEY) === 'console' ? 'console' : 'tabs',
  setLayout: (layout) => { writeStored(KEY, layout); set({ layout }); },
  prefsMenu: readStored(PREFS_KEY) === '1',
  setPrefsMenu: (on) => { writeStored(PREFS_KEY, on ? '1' : null); set({ prefsMenu: on }); },
}));

/** Whether the overview's own mode controls are on screen (the top bar's capsule stands in when they are not). */
export const useHeroModes = create<{ visible: boolean; set: (v: boolean) => void }>((set) => ({
  visible: true,
  set: (visible) => set({ visible }),
}));
