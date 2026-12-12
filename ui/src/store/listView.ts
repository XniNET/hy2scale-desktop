import { createElement } from 'react';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { IconLayoutGrid, IconList, readStored, writeStored } from '@hy2scale/ui';
import { useLayout } from '@/shell/area';
import type { BarAction } from './barActions';

/**
 * A page's list as a table or as cards. The top-bar layout shows cards
 * unless the page was switched to a table (the choice is kept per page);
 * the sidebar layout always shows tables.
 */
type Mode = 'table' | 'cards';
const KEY = (page: string) => `hy-list:${page}`;

const useModes = create<{ modes: Record<string, Mode>; set: (page: string, m: Mode) => void }>((set, get) => ({
  modes: {},
  set: (page, m) => { writeStored(KEY(page), m); set({ modes: { ...get().modes, [page]: m } }); },
}));

/** The list's mode and the title-bar action that switches it (false in the sidebar layout). */
export function useListView(page: string): [Mode, BarAction | false] {
  const { t } = useTranslation();
  const console_ = useLayout() === 'console';
  const stored = useModes((s) => s.modes[page]);
  const set = useModes((s) => s.set);
  const mode: Mode = console_ ? 'table' : stored ?? (readStored(KEY(page)) === 'table' ? 'table' : 'cards');
  if (console_) return [mode, false];
  return [mode, {
    key: 'list-view',
    icon: createElement(mode === 'cards' ? IconList : IconLayoutGrid, { size: 16 }),
    label: t(mode === 'cards' ? 'app.viewTable' : 'app.viewCards'),
    onClick: () => set(page, mode === 'cards' ? 'table' : 'cards'),
    testId: 'list-view',
    pin: true,
  }];
}
