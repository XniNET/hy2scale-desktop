// The console layout (F) gives each area a panel beside the page: the
// objects of the area (gateways, sets, sources ...). A page puts its panel
// content in <AreaPanel>; in the tabs layout (D) the panel is not shown and
// the page keeps its own inline controls (useLayout tells which).
import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

export type Layout = 'tabs' | 'console';

interface LayoutCtx { layout: Layout; panel: HTMLElement | null }
export const LayoutContext = createContext<LayoutCtx>({ layout: 'tabs', panel: null });

export const useLayout = () => useContext(LayoutContext).layout;

export function AreaPanel({ children }: { children: ReactNode }) {
  const { layout, panel } = useContext(LayoutContext);
  if (layout !== 'console' || !panel) return null;
  return createPortal(children, panel);
}
