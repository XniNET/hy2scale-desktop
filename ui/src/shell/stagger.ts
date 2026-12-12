import { useLayoutEffect, type RefObject } from 'react';

// The blocks a page is made of: cards and sections, room and member cards,
// the overview's first block, the settings' parts, the app list.
const BLOCKS = [
  '.hy-card', '.hy-row-card', '.mbr-room', '.ov-hero', '.pcap', '.flow-apps', '.set-toc', '.set-part-title',
].join(',');
// cards in a list come one by one even inside their section
const ITEMS = '.hy-row-card, .mbr-room';
const STEP = 45;
const MAX_STEPS = 10;
const LATE = 1000;

/**
 * Brings a newly shown page in block by block: each block fades in a
 * little after the one before it, in reading order, and the cards of a
 * list one by one. Blocks that appear soon after (their data came late)
 * join the queue; the topology canvas fades in whole.
 */
export function useStaggerIn(root: RefObject<HTMLElement>, key: string, on: boolean) {
  useLayoutEffect(() => {
    const el = root.current;
    if (!on || !el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let n = 0;
    const seen = new WeakSet<Element>();
    const mark = () => {
      for (const b of el.querySelectorAll<HTMLElement>(BLOCKS)) {
        if (seen.has(b)) continue;
        seen.add(b);
        // a block inside another block comes with it, unless it is a card in a list
        const outer = b.parentElement?.closest(BLOCKS);
        if (outer && el.contains(outer) && !b.matches(ITEMS)) continue;
        b.style.setProperty('--enter-delay', `${Math.min(n, MAX_STEPS) * STEP}ms`);
        b.setAttribute('data-enter', '');
        n++;
      }
    };
    // the topology is one canvas: it fades in whole
    if (el.closest('.win-content.full')) { el.classList.add('page-fade'); return; }
    mark();
    const mo = new MutationObserver(mark);
    mo.observe(el, { childList: true, subtree: true });
    const stop = window.setTimeout(() => mo.disconnect(), LATE);
    return () => { mo.disconnect(); window.clearTimeout(stop); };
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
}
