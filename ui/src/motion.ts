// Reduced motion: the app's own setting (on: always reduced) or, off, the
// system's. Set as <html data-motion="reduce"> for the style sheets
// (styles/motion.css), read by scripts through reducedMotion(), and given
// to framer-motion by the root's MotionConfig.
import { useSyncExternalStore } from 'react';

const KEY = 'hy-motion';
const mq = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;

function readPref(): boolean {
  try { return localStorage.getItem(KEY) === 'reduce'; } catch { return false; }
}

let pref = readPref();
const listeners = new Set<() => void>();

/** Whether motion is reduced now: the app's setting, else the system's. */
export const reducedMotion = () => pref || !!mq?.matches;

function apply() {
  const root = document.documentElement;
  if (reducedMotion()) root.setAttribute('data-motion', 'reduce');
  else root.removeAttribute('data-motion');
}

function emit() {
  apply();
  listeners.forEach((l) => l());
}

apply();
mq?.addEventListener('change', emit);
// the other window (tray, main) changed it
window.addEventListener('storage', (e) => { if (e.key === KEY) { pref = readPref(); emit(); } });

export function setReduceMotion(on: boolean) {
  pref = on;
  try {
    if (on) localStorage.setItem(KEY, 'reduce');
    else localStorage.removeItem(KEY);
  } catch { /* storage blocked */ }
  emit();
}

const subscribe = (cb: () => void) => { listeners.add(cb); return () => { listeners.delete(cb); }; };

/** The app's setting (on: always reduced) and whether motion is reduced now. */
export function useMotion(): { pref: boolean; reduced: boolean } {
  const p = useSyncExternalStore(subscribe, () => pref);
  const reduced = useSyncExternalStore(subscribe, reducedMotion);
  return { pref: p, reduced };
}
