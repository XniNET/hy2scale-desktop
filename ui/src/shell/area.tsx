// The console layout (F) has two navigation columns: the icon rail picks
// the area, the area panel lists the area's objects (gateways, sets,
// apps, sources ...). A page puts its panel in <AreaPanel>; in the tabs
// layout (D) nothing is shown and the page keeps its inline controls
// (useLayout tells which).
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import clsx from 'clsx';
import { HoverCard, IconChevronRight } from '@hy2scale/ui';
import { useCrumbs } from '@/store/crumbs';
import { useBarActions } from '@/store/barActions';

export type Layout = 'tabs' | 'console';

interface LayoutCtx { layout: Layout; panel: HTMLElement | null }
export const LayoutContext = createContext<LayoutCtx>({ layout: 'tabs', panel: null });

export const useLayout = () => useContext(LayoutContext).layout;

export function AreaPanel({ children }: { children: ReactNode }) {
  const { layout, panel } = useContext(LayoutContext);
  if (layout !== 'console' || !panel) return null;
  return createPortal(children, panel);
}

export interface AreaItem {
  key: string;
  label: ReactNode;
  /** status dot, icon or avatar before the label */
  lead?: ReactNode;
  /** right-hand detail (count, latency ...) */
  meta?: ReactNode;
  /** a control at the end (a switch); its clicks do not select the item */
  end?: ReactNode;
  active?: boolean;
  /** tree depth (node paths, members under their network) */
  depth?: number;
  muted?: boolean;
  /** gets the item's element (a dialog can open from it) */
  onClick?: (el: HTMLElement) => void;
  /** double click (or Enter): open the item's details */
  onOpen?: (el: HTMLElement) => void;
  testId?: string;
}

export interface AreaGroup { key: string; label?: string; tools?: ReactNode; items: AreaItem[] }

/** The usual panel: a head (title, count, actions) and grouped items. */
export function AreaList({ title, count, tools, groups, empty, page }: {
  title: string; count?: number; tools?: ReactNode; groups: AreaGroup[]; empty?: ReactNode;
  /** the page's own directory: its title and the item shown go to the content bar's path instead of a head here */
  page?: boolean;
}) {
  const none = groups.every((g) => g.items.length === 0);
  const { layout } = useContext(LayoutContext);
  const shown = groups.flatMap((g) => g.items).find((it) => it.active)?.label;
  const current = typeof shown === 'string' ? shown : undefined;
  const crumb = page && layout === 'console';
  useEffect(() => {
    if (!crumb) return;
    useCrumbs.getState().set({ count, current });
  }, [crumb, count, current]);
  useEffect(() => (crumb ? () => useCrumbs.getState().set(null) : undefined), [crumb]);
  // the page's actions (the title bar's in the tabs layout) as the first
  // section: a button each, further choices on hover
  const actions = useBarActions((x) => x.actions);
  useEffect(() => {
    if (!crumb) return;
    useBarActions.setState({ panel: true });
    return () => useBarActions.setState({ panel: false });
  }, [crumb]);
  return (
    <AreaPanel>
      {crumb && actions.length > 0 && (
        <div className="area-panel-group area-actions" data-testid="panel-actions">
          {actions.flatMap((a) => {
            const row = (
              <button type="button" key={a.id} disabled={a.disabled} data-testid={a.testId}
                className={clsx('area-panel-item area-action', a.active && 'active', a.danger && 'danger')}
                onClick={(e) => a.onClick?.(e)}>
                {a.icon}<span className="area-panel-name">{a.items?.length ? a.panelLabel ?? a.label : a.label}</span>
                {a.menu && <IconChevronRight size={13} className="area-action-more" />}
              </button>
            );
            const own = a.menu
              ? <HoverCard key={a.id} side="right" className="wb-action-menu" content={(close) => a.menu!(close)}>{row}</HoverCard>
              : row;
            return [own, ...(a.items ?? []).map((i) => (
              <button type="button" key={`${a.id}:${i.key}`} data-testid={i.testId} className="area-panel-item area-action"
                onClick={(e) => i.onClick(e)}>{i.icon}<span className="area-panel-name">{i.label}</span></button>
            ))];
          })}
        </div>
      )}
      {(!page || tools) && (
        <div className="area-panel-head">
          {!page && <span>{title}</span>}
          {!page && count !== undefined && <span className="area-panel-count">{count}</span>}
          <span className="spacer" />
          {tools}
        </div>
      )}
      <div className="area-panel-list">
        {none && empty && <div className="area-panel-empty">{empty}</div>}
        {groups.map((g) => (g.items.length > 0 || g.tools) && (
          <div key={g.key} className="area-panel-group">
            {g.label && <div className="area-panel-label"><span>{g.label}</span>{g.tools && <span className="area-panel-tools">{g.tools}</span>}</div>}
            {g.items.map((it) => (
              <div key={it.key} role="button" tabIndex={0} data-testid={it.testId}
                className={clsx('area-panel-item', it.active && 'active', it.muted && 'muted', !it.onClick && 'static')}
                style={it.depth ? { paddingLeft: 10 + it.depth * 14 } : undefined}
                onClick={(e) => it.onClick?.(e.currentTarget)}
                onDoubleClick={(e) => it.onOpen?.(e.currentTarget)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && it.onOpen) { e.preventDefault(); it.onOpen(e.currentTarget); }
                  else if ((e.key === 'Enter' || e.key === ' ') && it.onClick) { e.preventDefault(); it.onClick(e.currentTarget); }
                }}>
                {it.lead}
                <span className="area-panel-name">{it.label}</span>
                {it.meta !== undefined && <span className="meta">{it.meta}</span>}
                {it.end && <span className="area-panel-end" onClick={(e) => e.stopPropagation()}>{it.end}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </AreaPanel>
  );
}

/** A status dot for panel items. */
export const Dot = ({ tone }: { tone: 'green' | 'red' | 'orange' | 'blue' | 'gray' }) => <span className={clsx('area-dot', tone)} />;
