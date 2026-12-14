import { useLayoutEffect, useRef, type RefObject } from 'react';

const HIDE_DELAY = 1000;
const SCROLL_KEYS = ['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '];

/**
 * One floating vertical thumb follows the client page or its active pane.
 * The original scroll host retains keyboard navigation, inertia and sticky rows.
 */
export default function ClientScrollbar({ content, panes = '.logs-view,.flow-apps-list' }: {
  content: RefObject<HTMLDivElement>;
  /** inner scrolling panes the bar may follow (besides the root) */
  panes?: string;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const root = content.current;
    const track = trackRef.current;
    const thumb = thumbRef.current;
    if (!root || !track || !thumb) return;

    let pane: HTMLElement | null = null;
    let drag: { id: number; offset: number } | null = null;
    let timer: number;
    let inputUntil = 0;
    let inputPane: HTMLElement | null = null;

    const hide = () => {
      track.classList.remove('visible');
      observer.disconnect();
      pane = null;
    };
    const postpone = () => {
      window.clearTimeout(timer);
      if (!drag) timer = window.setTimeout(hide, HIDE_DELAY);
    };
    const position = () => {
      if (!pane) return;
      const height = pane.clientHeight;
      const max = pane.scrollHeight - height;
      if (!max || !height || !pane.isConnected) return hide();
      const rect = pane.getBoundingClientRect();
      const size = Math.min(height, Math.max(30, height * height / pane.scrollHeight));
      const y = (height - size) * Math.max(0, Math.min(1, pane.scrollTop / max));
      track.style.top = `${rect.top + pane.clientTop}px`;
      track.style.left = `${rect.left + pane.clientLeft + pane.clientWidth}px`;
      track.style.height = `${height}px`;
      thumb.style.height = `${size}px`;
      thumb.style.transform = `translateY(${y}px)`;
    };
    const observer = new ResizeObserver(position);

    // Live rows can move the outer page while the user scrolls the app
    // list. Only the pane receiving input may reveal or keep the bar.
    const markInput = (e: Event, delta = 0) => {
      const inner = e.target instanceof Element && e.target.closest<HTMLElement>(panes);
      const canScroll = inner && (delta < 0 ? inner.scrollTop > 0 :
        delta > 0 ? inner.scrollTop + inner.clientHeight < inner.scrollHeight : inner.scrollHeight > inner.clientHeight);
      inputPane = inner && canScroll ? inner : root;
      inputUntil = performance.now() + 250;
    };
    const scroll = (e: Event) => {
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      if (drag || el !== inputPane || performance.now() > inputUntil) {
        if (pane && (el === root || el === pane)) position();
        return;
      }
      if (pane !== el) {
        observer.disconnect();
        pane = el;
        observer.observe(el);
        track.classList.add('visible');
      }
      position();
      postpone();
    };

    const controller = new AbortController();
    const { signal } = controller;
    root.addEventListener('scroll', scroll, { capture: true, passive: true, signal });
    root.addEventListener('wheel', (e) => {
      if (e.deltaY && !e.ctrlKey && !e.shiftKey) markInput(e, e.deltaY);
    }, { passive: true, capture: true, signal });
    root.addEventListener('touchmove', markInput, { passive: true, capture: true, signal });
    window.addEventListener('keydown', (e) => {
      if (!e.defaultPrevented && SCROLL_KEYS.includes(e.key)) markInput(e);
    }, { signal });

    // The overlay sits outside the scroll host. Continue scrolling when
    // the pointer crosses onto it, and capture a drag beyond its edges.
    track.addEventListener('wheel', (e) => {
      if (!pane || e.ctrlKey) return;
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pane.clientHeight : 1;
      pane.scrollTop += e.deltaY * unit;
      postpone();
    }, { passive: false, signal });
    track.addEventListener('pointerdown', (e) => {
      if (!pane || e.button !== 0 || drag) return;
      e.preventDefault();
      const rect = thumb.getBoundingClientRect();
      if (e.clientY >= rect.top && e.clientY <= rect.bottom) {
        track.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, offset: e.clientY - rect.top };
      } else {
        pane.scrollTop += (e.clientY < rect.top ? -1 : 1) * pane.clientHeight;
      }
      postpone();
    }, { signal });
    track.addEventListener('pointermove', (e) => {
      if (!drag) return postpone();
      if (!pane || e.pointerId !== drag.id) return;
      const travel = track.clientHeight - thumb.offsetHeight;
      const y = e.clientY - track.getBoundingClientRect().top - drag.offset;
      if (travel > 0) pane.scrollTop = (y / travel) * (pane.scrollHeight - pane.clientHeight);
    }, { signal });
    track.addEventListener('lostpointercapture', () => {
      drag = null;
      postpone();
    }, { signal });

    return () => {
      controller.abort();
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [content, panes]);

  return <div className="client-scrollbar" aria-hidden="true" ref={trackRef}><div ref={thumbRef} /></div>;
}
