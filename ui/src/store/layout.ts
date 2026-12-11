import { create } from 'zustand';
import { readStored, writeStored } from '@hy2scale/ui';
import type { Layout } from '@/shell/area';

// The main window's layout, chosen in Settings: tabs in the title bar, or
// hy2scale's sidebar with an area panel.
const KEY = 'hy-layout';

interface LayoutState { layout: Layout; setLayout: (l: Layout) => void }

export const useLayoutStore = create<LayoutState>((set) => ({
  layout: readStored(KEY) === 'console' ? 'console' : 'tabs',
  setLayout: (layout) => { writeStored(KEY, layout); set({ layout }); },
}));
