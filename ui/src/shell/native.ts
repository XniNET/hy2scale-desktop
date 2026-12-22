// The window's own controls when the page draws the title bar: dragging
// and double-clicking the bar go to the native window through the web
// view's message channel (the same messages Wails' runtime sends); the
// Windows caption buttons are app actions.
import { shellAction } from '@/api';

type Poster = (msg: string) => void;

function poster(): Poster | null {
  const w = window as unknown as {
    chrome?: { webview?: { postMessage?: (m: string) => void } };
    webkit?: { messageHandlers?: { external?: { postMessage?: (m: string) => void } } };
  };
  const cw = w.chrome?.webview;
  if (cw?.postMessage) return (m) => cw.postMessage!(m);
  const ext = w.webkit?.messageHandlers?.external;
  if (ext?.postMessage) return (m) => ext.postMessage!(m);
  return null;
}

/** True inside the desktop app's window (not a browser tab). */
export const inAppWindow = () => poster() !== null;

/** The search shortcut as the keyboard shows it (⌘K on a Mac). */
export const searchKeys = (): string => {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent;
  return /mac|iphone|ipad/i.test(p) ? '⌘K' : 'Ctrl K';
};

// Interactive elements inside a drag region keep their clicks.
const INTERACTIVE = 'button, a, input, select, textarea, [role="button"], [data-nodrag]';

/** Makes elements marked data-drag move the window. Call once. */
export function installWindowDrag() {
  const post = poster();
  if (!post) return;
  // the macOS window's web view (WKWebView): styles that differ there
  if ((window as unknown as { webkit?: unknown }).webkit) document.documentElement.dataset.shell = 'mac';
  document.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const t = e.target as HTMLElement;
    if (!t.closest('[data-drag]') || t.closest(INTERACTIVE)) return;
    if (e.detail === 2) post('wails:drag:doubleclick');
    else post('wails:drag');
  });
  // A frameless window on Windows has no resize border of its own: the
  // edges of the page start a native resize.
  const w = window as unknown as { chrome?: { webview?: unknown } };
  if (w.chrome?.webview) installEdgeResize(post);
}

const EDGE = 5;

function edgeAt(x: number, y: number): string {
  const W = window.innerWidth, H = window.innerHeight;
  const n = y < EDGE, s = y > H - EDGE, wv = x < EDGE, ev = x > W - EDGE;
  if (n && wv) return 'nw-resize';
  if (n && ev) return 'ne-resize';
  if (s && wv) return 'sw-resize';
  if (s && ev) return 'se-resize';
  if (n) return 'n-resize';
  if (s) return 's-resize';
  if (wv) return 'w-resize';
  if (ev) return 'e-resize';
  return '';
}

function installEdgeResize(post: Poster) {
  let shown = '';
  window.addEventListener('mousemove', (e) => {
    const edge = edgeAt(e.clientX, e.clientY);
    if (edge === shown) return;
    shown = edge;
    // shown over whatever cursor the element under it has (the node canvas)
    document.documentElement.style.cursor = edge;
    document.documentElement.toggleAttribute('data-edge', !!edge);
  });
  // The native resize takes the mouse from here on: a press on an edge is
  // no press on the page (the node canvas would move with the window).
  // Not prevented, or no mousedown follows.
  window.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && edgeAt(e.clientX, e.clientY)) e.stopImmediatePropagation();
  }, true);
  window.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const edge = edgeAt(e.clientX, e.clientY);
    if (!edge) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    post(`wails:resize:${edge}`);
  }, true);
}

export const windowMinimise = () => shellAction('window-minimise').catch(() => {});
export const windowMaximise = () => shellAction('window-maximise').catch(() => {});
export const windowClose = () => shellAction('hide').catch(() => {});
