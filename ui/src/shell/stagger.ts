import { useLayoutEffect, type RefObject } from 'react';
import { reducedMotion } from '@/motion';

// The blocks a page is made of: cards and sections, room and member cards,
// the overview's first block, the settings' parts, the app list.
const BLOCKS = [
  '.hy-card', '.hy-row-card', '.mbr-room', '.ov-hero', '.pcap', '.flow-apps', '.set-toc', '.set-part-title',
  '.hy-table tbody tr', '.flow-app',
  // an empty page's guide: drawing, title, line, then each action
  '.guide-art', '.guide-title', '.guide-text', '.guide-act',
].join(',');
// cards and rows in a list come one by one even inside their section
const ITEMS = '.hy-row-card, .mbr-room, .hy-table tbody tr, .flow-app';
const STEP = 45;
const MAX_STEPS = 10;
// the items of one list follow each other faster, from where the list starts
const ITEM_STEP = 32;
const MAX_ITEMS = 14;
const LATE = 1000;

/**
 * Brings a newly shown page in block by block: each block fades in a
 * little after the one before it, in reading order, and the cards of a
 * list one by one. Blocks that appear soon after (their data came late)
 * join the queue; the topology canvas fades in whole. With `only`, just
 * those elements come in this way (a part of the page that changed).
 */
export function useStaggerIn(root: RefObject<HTMLElement>, key: string, on: boolean, only?: string) {
  useLayoutEffect(() => {
    const el = root.current;
    if (!on || !el || reducedMotion()) return;
    let n = 0;
    const seen = new WeakSet<Element>();
    const lists = new WeakMap<Element, { at: number; count: number }>();
    const mark = () => {
      // the topology is one canvas: it fades in whole, unless it is still
      // empty and shows its guide instead (the page may come a moment later)
      if (!only && el.closest('.win-content.full')) {
        if (!el.querySelector('.guide')) { el.classList.add('page-fade'); return; }
        el.classList.remove('page-fade');
      }
      for (const b of el.querySelectorAll<HTMLElement>(only ?? BLOCKS)) {
        if (seen.has(b)) continue;
        seen.add(b);
        // a block inside another block comes with it, unless it is a card in a list
        const outer = only ? null : b.parentElement?.closest(BLOCKS);
        if (outer && el.contains(outer) && !b.matches(ITEMS)) continue;
        let delay = Math.min(n, MAX_STEPS) * STEP;
        const list = !only && b.matches(ITEMS) && b.parentElement;
        if (list) {
          let l = lists.get(list);
          if (!l) { l = { at: delay, count: 0 }; lists.set(list, l); n++; }
          delay = l.at + Math.min(l.count++, MAX_ITEMS) * ITEM_STEP;
          n--; // a list takes one step of the page, however long
        }
        b.style.setProperty('--enter-delay', `${delay}ms`);
        // restart the entry if the element was already in (a part shown again)
        b.removeAttribute('data-enter');
        void b.offsetWidth;
        b.setAttribute('data-enter', '');
        n++;
      }
    };
    mark();
    const mo = new MutationObserver(mark);
    mo.observe(el, { childList: true, subtree: true });
    const stop = window.setTimeout(() => mo.disconnect(), LATE);
    return () => { mo.disconnect(); window.clearTimeout(stop); };
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps
}
