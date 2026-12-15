import { create } from 'zustand';
import { getShellInfo } from '@/api';
import { shell } from '@/api/client';

// whether sites open in native web views (the app's shell), asked once
let nativeWeb: Promise<boolean> | null = null;
export const webNative = () => (nativeWeb ??= getShellInfo().then((i) => !!i.webview).catch(() => false));

/**
 * Pages open in the app beside its own areas: a node's own web panel
 * (hy2scale's), each served by the app on a loopback port of its own
 * (internal/uiserver/panels.go) and framed under the title bar.
 */
export interface OpenPage {
  id: string;
  /** a node's own panel, or a site opened through a node */
  kind?: 'panel' | 'web';
  /** the node path, "G1" or "G1/X" (a site: the node it leaves through) */
  path: string;
  /** a site: the address asked for */
  site?: string;
  /** a site in a native web view (else framed) */
  native?: boolean;
  /** a native site's address and title now */
  now?: { url: string; title: string };
  /** the address the frame loads (the panel's own origin) */
  url: string;
  /** bumped to load the page again */
  reload: number;
}

/** A panel waiting for its node's credentials (no relay trust for this device). */
export interface PendingLogin { id: string; path: string }

/** A refusal with the server's status (401: wrong credentials). */
export class PageError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

interface State {
  pages: OpenPage[];
  current: string | null;
  pending: PendingLogin | null;
  /** the panels the app still served at start are back */
  restored: boolean;
  /** opens path's panel; null while it waits for credentials (pending) */
  open: (path: string) => Promise<OpenPage | null>;
  login: (username: string, password: string) => Promise<OpenPage>;
  cancelLogin: () => Promise<void>;
  close: (id: string) => Promise<void>;
  select: (id: string | null) => void;
  reload: (id: string) => void;
  /** where a native site is now (its tab follows it) */
  setNow: (id: string, now: { url: string; title: string }) => void;
  /** opens a site through the node at path (framed where there is no native web view) */
  openWeb: (path: string, site: string) => Promise<OpenPage>;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
    throw new PageError(msg, r.status);
  }
  return r.status === 204 ? (undefined as T) : r.json();
}

export const usePages = create<State>((set, get) => ({
  pages: [],
  current: null,
  pending: null,
  restored: false,
  open: async (path) => {
    // one panel per node: opening it again shows the one open (a site
    // opened through the node is a page of its own)
    const have = get().pages.find((p) => p.path === path && p.kind !== 'web');
    if (have) {
      set({ current: have.id });
      return have;
    }
    const p = await post<{ id: string; url: string; login?: boolean }>('/panels/open', { path });
    if (p.login) {
      set({ pending: { id: p.id, path } });
      return null;
    }
    const page: OpenPage = { id: p.id, path, url: p.url, reload: 0 };
    set({ pages: [...get().pages, page], current: page.id });
    return page;
  },
  login: async (username, password) => {
    const pend = get().pending;
    if (!pend) throw new PageError('no sign-in pending', 400);
    const r = await post<{ url: string }>('/panels/login', { id: pend.id, username, password });
    const page: OpenPage = { id: pend.id, path: pend.path, url: r.url, reload: 0 };
    set({ pages: [...get().pages, page], current: page.id, pending: null });
    return page;
  },
  cancelLogin: async () => {
    const pend = get().pending;
    set({ pending: null });
    if (pend) await post('/panels/close', { id: pend.id }).catch(() => undefined);
  },
  close: async (id) => {
    const { pages, current } = get();
    const i = pages.findIndex((p) => p.id === id);
    if (i < 0) return;
    const page = pages[i];
    const rest = pages.filter((p) => p.id !== id);
    set({ pages: rest, current: current === id ? (rest[Math.min(i, rest.length - 1)]?.id ?? null) : current });
    if (page.native) await shell.act('web-view-close', { id }).catch(() => undefined);
    await post(page.kind === 'web' ? '/webpages/close' : '/panels/close', { id }).catch(() => undefined);
  },
  openWeb: async (path, site) => {
    const native = await webNative();
    const p = await post<{ id: string; url: string; proxy: string; frame?: string }>('/webpages/open', { path, url: site, frame: !native });
    if (native) {
      try {
        await shell.act('web-view-open', { id: p.id, proxy: p.proxy, url: p.url });
      } catch (e) {
        await post('/webpages/close', { id: p.id }).catch(() => undefined);
        throw e;
      }
    }
    const page: OpenPage = { id: p.id, kind: 'web', path, site: p.url, url: p.frame ?? '', reload: 0, native };
    set({ pages: [...get().pages, page], current: page.id });
    return page;
  },
  select: (id) => set({ current: id }),
  reload: (id) => set({ pages: get().pages.map((p) => (p.id === id ? { ...p, reload: p.reload + 1 } : p)) }),
  setNow: (id, now) => {
    const page = get().pages.find((p) => p.id === id);
    if (!page || (page.now?.url === now.url && page.now?.title === now.title)) return;
    set({ pages: get().pages.map((p) => (p.id === id ? { ...p, now } : p)) });
  },
}));

// A page that reloads (the window rebuilt) opens again the panels it had:
// the app still serves them, and each admits this page by its cookie.
fetch('/panels').then((r) => (r.ok ? r.json() : [])).then((list: { id: string; path: string; home: string }[]) => {
  const have = new Set(usePages.getState().pages.map((p) => p.id));
  const back = (list || []).filter((p) => !have.has(p.id)).map((p) => ({ id: p.id, path: p.path, url: p.home, reload: 0 }));
  if (back.length) usePages.setState((s) => ({ pages: [...s.pages, ...back], current: s.current ?? back[0].id }));
}).catch(() => undefined)
  // and the sites it framed through a node
  .then(() => fetch('/webpages')).then((r) => (r && r.ok ? r.json() : [])).then((list: { id: string; path: string; url: string; home?: string }[]) => {
    const have = new Set(usePages.getState().pages.map((p) => p.id));
    // a framed site comes back on its frame; a native one's view lives on in the app
    const back = (list || []).filter((p) => !have.has(p.id))
      .map((p) => ({ id: p.id, kind: 'web' as const, path: p.path, site: p.url, url: p.home ?? '', reload: 0, native: !p.home }));
    if (back.length) usePages.setState((s) => ({ pages: [...s.pages, ...back], current: s.current ?? back[0].id }));
  }).catch(() => undefined).finally(() => usePages.setState({ restored: true }));

/** The address of the pages area for a page. */
export const pagePath = (id: string) => `/page/${id}`;
