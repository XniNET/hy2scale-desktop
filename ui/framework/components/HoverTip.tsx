import {
  cloneElement, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState,
  type CSSProperties, type MutableRefObject, type ReactElement, type ReactNode, type Ref,
} from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';

/*
 * Hover overlays anchored to a control: HoverTip (a short label for an icon
 * button) and HoverCard (an interactive menu). Both open after a delay and
 * grow out of the side of the control they belong to. Once one is open, a
 * neighbour opens at once and without the entrance (the row is "warm"),
 * so scanning a row of icons does not wait at every one.
 */

export type HoverSide = 'bottom' | 'top' | 'right' | 'left';

const OPEN_DELAY = 450;
// the label and the panel shown now (one of each at a time): a new one
// shuts the one of its kind at once (a label inside a panel leaves it be)
const shown: { label: (() => void) | null; panel: (() => void) | null } = { label: null, panel: null };
const WARM_FOR = 500;
let lastClosed = 0;
const warm = () => performance.now() - lastClosed < WARM_FOR;

interface Placed { style: CSSProperties; origin: string }

/** Centres the panel on the trigger's side, flips and clamps it into view. */
function place(trigger: DOMRect, w: number, h: number, side: HoverSide, gap: number): Placed {
  const vw = window.innerWidth, vh = window.innerHeight, pad = 8;
  let s = side;
  const below = vh - pad - (trigger.bottom + gap), above = trigger.top - gap - pad;
  // flip only to a side where it fits; when neither does, stay and be kept in view below
  if (s === 'bottom' && h > below && h <= above) s = 'top';
  else if (s === 'top' && h > above && h <= below) s = 'bottom';
  else if (s === 'right' && trigger.right + gap + w > vw - pad) s = 'left';
  else if (s === 'left' && trigger.left - gap - w < pad) s = 'right';
  const clamp = (v: number, max: number) => Math.min(Math.max(v, pad), Math.max(pad, max - pad));
  let x: number, y: number;
  if (s === 'bottom' || s === 'top') {
    x = clamp(trigger.left + trigger.width / 2 - w / 2, vw - w);
    y = s === 'bottom' ? trigger.bottom + gap : trigger.top - gap - h;
    y = Math.max(pad, Math.min(y, vh - pad - h));
  } else {
    y = clamp(trigger.top + trigger.height / 2 - h / 2, vh - h);
    x = s === 'right' ? trigger.right + gap : trigger.left - gap - w;
  }
  const cx = trigger.left + trigger.width / 2 - x, cy = trigger.top + trigger.height / 2 - y;
  const origin = s === 'bottom' ? `${cx}px 0px` : s === 'top' ? `${cx}px ${h}px` : s === 'right' ? `0px ${cy}px` : `${w}px ${cy}px`;
  return { style: { left: Math.round(x), top: Math.round(y) }, origin };
}

function setRef<T>(ref: Ref<T> | undefined, value: T) {
  if (typeof ref === 'function') ref(value);
  else if (ref) (ref as MutableRefObject<T>).current = value;
}

/** Open/close timing shared by both overlays. */
function useHoverOpen(delay: number, closeDelay: number, disabled?: boolean, quick = true) {
  const [open, setOpen] = useState(false);
  const [instant, setInstant] = useState(false);
  const timer = useRef<number>();
  // hovering has opened the panel since the pointer came: clicks may then
  // open and shut it (before that a click is the control's own)
  const armed = useRef(false);
  const enter = useCallback(() => {
    if (disabled) return;
    window.clearTimeout(timer.current);
    if (open) return;
    // a label right after another opens at once; a panel always waits
    if (quick && warm()) { setInstant(true); setOpen(true); armed.current = true; return; }
    setInstant(false);
    timer.current = window.setTimeout(() => { setOpen(true); armed.current = true; }, delay);
  }, [delay, disabled, open, quick]);
  const leave = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!open) { armed.current = false; return; }
    timer.current = window.setTimeout(() => { setOpen(false); armed.current = false; lastClosed = performance.now(); }, closeDelay);
  }, [closeDelay, open]);
  const close = useCallback(() => { window.clearTimeout(timer.current); if (open) lastClosed = performance.now(); setOpen(false); }, [open]);
  const show = useCallback(() => { window.clearTimeout(timer.current); setInstant(false); setOpen(true); }, []);
  // one panel at a time: opening shuts the one shown, without its delay
  useEffect(() => {
    if (!open) return;
    const kind = quick ? 'label' : 'panel';
    const shut = () => { window.clearTimeout(timer.current); armed.current = false; setOpen(false); };
    if (shown[kind] && shown[kind] !== shut) shown[kind]!();
    shown[kind] = shut;
    return () => { if (shown[kind] === shut) shown[kind] = null; };
  }, [open, quick]);
  // a dialog opening covers the controls: drop what is shown or pending
  useEffect(() => {
    const drop = () => { window.clearTimeout(timer.current); armed.current = false; setOpen(false); };
    window.addEventListener('hy-overlay-open', drop);
    return () => window.removeEventListener('hy-overlay-open', drop);
  }, []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
  return { open, instant, enter, leave, close, show, armed };
}

interface PanelProps {
  anchor: HTMLElement | null;
  side: HoverSide;
  gap: number;
  instant: boolean;
  className: string;
  role?: string;
  onEnter?: () => void;
  onLeave?: () => void;
  /** also gets the panel's element (a click-away check) */
  hold?: MutableRefObject<HTMLDivElement | null>;
  children: ReactNode;
}

function Panel({ anchor, side, gap, instant, className, role, onEnter, onLeave, hold, children }: PanelProps) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (hold) hold.current = ref.current; });
  const [placed, setPlaced] = useState<Placed | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!anchor || !el) return;
    const update = () => setPlaced(place(anchor.getBoundingClientRect(), el.offsetWidth, el.offsetHeight, side, gap));
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    window.addEventListener('resize', update);
    return () => { ro?.disconnect(); window.removeEventListener('resize', update); };
  }, [anchor, side, gap]);
  const from = instant ? { opacity: 1, scale: 1 } : { opacity: 0, scale: 0.85 };
  return (
    <motion.div ref={ref} role={role} className={className}
      style={{ position: 'fixed', ...(placed?.style ?? { left: -9999, top: -9999 }), transformOrigin: placed?.origin, visibility: placed ? 'visible' : 'hidden' }}
      initial={from} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.1 } }}
      transition={{ scale: { duration: 0.22, ease: [0.16, 1, 0.3, 1] }, opacity: { duration: 0.14 } }}
      onMouseEnter={onEnter} onMouseLeave={onLeave}>
      {children}
    </motion.div>
  );
}

type Child = ReactElement<Record<string, unknown>> & { ref?: Ref<HTMLElement> };

/** Wires the overlay's handlers and ref into a single child element. */
function useTrigger(child: Child, on: { enter: () => void; leave: () => void; press?: () => void; click?: () => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const props = child.props;
  const call = (name: string, e: unknown) => { const f = props[name]; if (typeof f === 'function') f(e); };
  const element = cloneElement(child, {
    ref: (el: HTMLElement | null) => { setAnchor(el); setRef(child.ref, el); },
    onMouseEnter: (e: unknown) => { call('onMouseEnter', e); on.enter(); },
    onMouseLeave: (e: unknown) => { call('onMouseLeave', e); on.leave(); },
    onFocus: (e: unknown) => { call('onFocus', e); if ((e as { target: Element }).target.matches?.(':focus-visible')) on.enter(); },
    onBlur: (e: unknown) => { call('onBlur', e); on.leave(); },
    onMouseDown: (e: unknown) => { call('onMouseDown', e); on.press?.(); },
    onClick: (e: unknown) => { call('onClick', e); on.click?.(); },
  });
  return { element, anchor };
}

export interface HoverTipProps {
  /** The label; nothing shows when empty. */
  label: ReactNode;
  /** A single element (a button) that takes a ref. */
  children: ReactElement;
  side?: HoverSide;
  delay?: number;
  disabled?: boolean;
  /**
   * An interactive panel shown instead of the label (as HoverCard does).
   * Switching between label and panel keeps the control itself: a button
   * that sometimes has a menu is not rebuilt when it gains or loses it.
   */
  card?: (close: () => void) => ReactNode;
  cardClassName?: string;
}

/** A short label shown after hovering (or keyboard focus) on a control, or a panel with `card`. */
export function HoverTip({ label, children, side = 'bottom', delay = OPEN_DELAY, disabled, card, cardClassName }: HoverTipProps) {
  const h = useHoverOpen(delay, card ? 180 : 0, disabled || (!label && !card), !card);
  const { element, anchor } = useTrigger(children as Child, card
    ? { enter: h.enter, leave: h.leave, click: h.close }
    : { enter: h.enter, leave: h.leave, press: h.close });
  useEffect(() => {
    if (!h.open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') h.close(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [h.open, h.close]);
  return (
    <>
      {isValidElement(children) ? element : children}
      {createPortal(
        <AnimatePresence>
          {h.open && card && (
            <Panel anchor={anchor} side={side} gap={8} instant={h.instant} className={['hy-hovercard', cardClassName].filter(Boolean).join(' ')}
              onEnter={h.enter} onLeave={h.leave}>{card(h.close)}</Panel>
          )}
          {h.open && !card && label && (
            <Panel anchor={anchor} side={side} gap={6} instant={h.instant} className="hy-hovertip" role="tooltip">{label}</Panel>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

export interface HoverCardProps {
  /** The panel; it may hold controls. Gets close() to shut after a choice. */
  content: ReactNode | ((close: () => void) => ReactNode);
  children: ReactElement;
  side?: HoverSide;
  delay?: number;
  disabled?: boolean;
  className?: string;
  /** once hovering has brought the panel up, a click on the control shuts
   *  it when open and opens it when shut; before that a click is only the
   *  control's own (otherwise a click only shuts the panel) */
  clickToggles?: boolean;
  /** a click on the control leaves the panel as it is (a control that
   *  steps through the choices the panel lists) */
  clickKeeps?: boolean;
}

/** An interactive panel opened by hovering a control; it stays open while the pointer is on either. */
export function HoverCard({ content, children, side = 'bottom', delay = OPEN_DELAY, disabled, className, clickToggles, clickKeeps }: HoverCardProps) {
  const h = useHoverOpen(delay, 180, disabled, false);
  // a click on the control itself does its own thing: the panel goes
  const { element, anchor } = useTrigger(children as Child, {
    enter: h.enter, leave: h.leave,
    // with clickToggles a click opens or shuts the panel once hovering has
    // brought it up; before that the click is only the control's own
    click: clickKeeps ? undefined : clickToggles ? () => { if (h.open) h.close(); else if (h.armed.current) h.show(); } : h.close,
  });
  useEffect(() => {
    if (!h.open) return;
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') h.close(); };
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [h.open, h.close]);
  return (
    <>
      {element}
      {createPortal(
        <AnimatePresence>
          {h.open && (
            <Panel anchor={anchor} side={side} gap={8} instant={h.instant} className={['hy-hovercard', className].filter(Boolean).join(' ')}
              onEnter={h.enter} onLeave={h.leave}>
              {typeof content === 'function' ? content(h.close) : content}
            </Panel>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}

export interface ClickCardProps {
  /** The panel; gets close() to shut after a choice. */
  content: (close: () => void) => ReactNode;
  children: ReactElement;
  /** The control's hover label while the panel is shut. */
  label?: ReactNode;
  side?: HoverSide;
  className?: string;
}

/**
 * A panel opened by clicking a control (a "more" menu); a click outside,
 * Escape or a second click closes it. Hovering the control shows its label.
 */
export function ClickCard({ content, children, label, side = 'bottom', className }: ClickCardProps) {
  const [open, setOpen] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const child = children as Child;
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const close = useCallback(() => setOpen(false), []);
  useEffect(() => {
    window.addEventListener('hy-overlay-open', close);
    return () => window.removeEventListener('hy-overlay-open', close);
  }, [close]);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      const target = e.target as Node;
      if (anchor?.contains(target) || panel.current?.contains(target)) return;
      setOpen(false);
    };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', down, true);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', down, true); window.removeEventListener('keydown', esc); };
  }, [open, anchor]);
  const trigger = cloneElement(child, {
    ref: (el: HTMLElement | null) => { setAnchor(el); setRef(child.ref, el); },
    'aria-expanded': open,
    onClick: (e: unknown) => { const f = child.props.onClick; if (typeof f === 'function') f(e); setOpen((v) => !v); },
  });
  return (
    <>
      <HoverTip label={label} disabled={open}>{trigger}</HoverTip>
      {createPortal(
        <AnimatePresence>
          {open && (
            <Panel anchor={anchor} side={side} gap={8} instant={false} hold={panel} className={['hy-hovercard', className].filter(Boolean).join(' ')}>
              {content(close)}
            </Panel>
          )}
        </AnimatePresence>,
        document.body,
      )}
    </>
  );
}
