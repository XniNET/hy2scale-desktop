import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, FormGroup, FormStack, HoverTip, Input, Modal, IconInfo, IconRotateCw, IconX, IconChevronLeft, IconChevronRight } from '@hy2scale/ui';
import { shell } from '@/api/client';
import clsx from 'clsx';
import { PageError, pagePath, usePages } from '@/store/pages';
import { useNavCycle } from '@/store/navCycle';
import { usePageActions } from '@/store/barActions';
import { AreaList } from '@/shell/area';
import { useTheme, type Theme } from '@/theme';

/**
 * The open pages, framed under the title bar. Every frame stays loaded
 * while another page or area is shown (its sign-in, scroll and state
 * are kept); only the current one is visible.
 */
export default function PagesHost({ shown }: { shown: boolean }) {
  const { t } = useTranslation();
  const pages = usePages((s) => s.pages);
  const current = usePages((s) => s.current);
  const navigate = useNavigate();
  // the title bar's button lists the open pages while one is shown
  useNavCycle('pages', pages.map((p) => ({ key: p.id, label: pageLabel(p) })), current, (id) => navigate(pagePath(id)), true);
  return (
    <div className="pages-host" style={shown ? undefined : { display: 'none' }} data-testid="pages-host">
      {shown && current && <PageActions id={current} />}
      {shown && <PageList />}
      <PanelLogin />
      {pages.map((p) => p.kind === 'web' && p.native ? (
        <NativeSite key={p.id} page={p} active={shown && p.id === current} />
      ) : p.kind === 'web' ? (
        <div key={p.id} className={clsx('page-frame web', p.id === current && 'on')} data-testid={`page-web-${p.path}`}>
          <div className="web-bar">
            <button type="button" className="wb-icon" aria-label={t('pages.reload')} title={t('pages.reload')}
              onClick={() => usePages.getState().reload(p.id)}><IconRotateCw size={14} /></button>
            <span className="web-addr mono" title={p.site}>{p.site}</span>
            <span className="web-via">{t('fwd.via')} {p.path}</span>
            <HoverTip label={t('web.frameNote')} side="bottom">
              <span className="web-note" data-testid="web-frame-note"><IconInfo size={14} /></span>
            </HoverTip>
          </div>
          <iframe key={`${p.id}:${p.reload}`} src={p.url} title={p.site}
            // a site framed through the node: its own origin, no say over the app's window
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
        </div>
      ) : (
        <PanelFrame key={`${p.id}:${p.reload}`} url={p.url} path={p.path} on={p.id === current} />
      ))}
    </div>
  );
}

/** The shown page's action in the title bar: load again (its close is on
 * the pages tab, useClosePage). */
/** Closes a page and shows the next one, or the nodes once none is left. */
export function useClosePage() {
  const navigate = useNavigate();
  const close = usePages((s) => s.close);
  return async (id: string) => {
    const was = usePages.getState().current;
    await close(id);
    if (was !== id) return;
    const next = usePages.getState().current;
    navigate(next ? pagePath(next) : '/network');
  };
}

function PageActions({ id }: { id: string }) {
  const { t } = useTranslation();
  const reload = usePages((s) => s.reload);
  usePageActions('pages', [
    { key: 'reload', icon: <IconRotateCw size={16} />, label: t('pages.reload'), onClick: () => reload(id), testId: 'page-reload' },
  ]);
  return null;
}

/** The route of a page: makes it the current one (an unknown one goes back to the network). */
export function PageRoute() {
  const { id } = useParams();
  const known = usePages((s) => s.pages.some((p) => p.id === id));
  const restored = usePages((s) => s.restored);
  const select = usePages((s) => s.select);
  useEffect(() => { if (known && id) select(id); }, [known, id, select]);
  return known || !restored ? null : <Navigate to="/network" replace />;
}

/** Signs in to a node that does not trust this device, before its panel opens. */
function PanelLogin() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pending = usePages((s) => s.pending);
  const login = usePages((s) => s.login);
  const cancel = usePages((s) => s.cancelLogin);
  const [user, setUser] = useState('admin');
  const [pass, setPass] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { setPass(''); setError(''); }, [pending?.id]);
  const submit = async () => {
    setBusy(true);
    setError('');
    try {
      const p = await login(user, pass);
      navigate(pagePath(p.id));
    } catch (e) {
      setError(e instanceof PageError && e.status === 401 ? t('pages.badCredentials') : String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={!!pending} onClose={() => { if (!busy) cancel(); }} title={t('pages.signInTo', { node: pending?.path ?? '' })}
      footer={<>
        <span className="spacer" />
        <Button variant="primary" onClick={submit} disabled={busy || !user || !pass} data-testid="panel-login-submit">{t('pages.signIn')}</Button>
        <Button onClick={() => cancel()} disabled={busy}>{t('app.cancel')}</Button>
      </>}>
      <form onSubmit={(e) => { e.preventDefault(); if (user && pass) submit(); }}>
        <FormStack>
          <FormGroup label={t('pages.username')}>
            <Input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="off" data-testid="panel-login-user" />
          </FormGroup>
          <FormGroup label={t('pages.password')}>
            <Input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoFocus data-testid="panel-login-pass" />
          </FormGroup>
          {error && <div className="text-bad" data-testid="panel-login-error">{error}</div>}
          <button type="submit" hidden />
        </FormStack>
      </form>
    </Modal>
  );
}

/** The console layout's directory: the open pages, each with its close button. */
function PageList() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pages = usePages((s) => s.pages);
  const current = usePages((s) => s.current);
  const close = useClosePage();
  return (
    <AreaList page title={t('nav.pages')} count={pages.length} groups={[{
      key: 'pages',
      items: pages.map((p) => ({
        key: p.id, label: pageLabel(p), active: p.id === current, testId: `page-item-${p.path}`,
        onClick: () => navigate(pagePath(p.id)),
        end: (
          <button type="button" className="wb-icon" aria-label={t('pages.close')} title={t('pages.close')}
            onClick={() => close(p.id)}><IconX size={14} /></button>
        ),
      })),
    }]} />
  );
}

/** A page's name: a panel by its node path, a site by its host and the node. */
export function pageLabel(p: { kind?: string; path: string; site?: string; now?: { url: string } }): string {
  // a site is named by where it is now, once its view has said
  const site = p.now?.url || p.site;
  if (p.kind !== 'web' || !site) return p.path;
  try { return `${new URL(site).host} · ${p.path}`; } catch { return `${site} · ${p.path}`; }
}

// what covers the pages area from the app's own page: a native view hides
// under it (it would be drawn over the page's dialogs and menus), a
// picture of it in its place
const COVERS = '.hy-modal, .palette-veil, .wb-action-menu, [role="dialog"]';

/**
 * A site in a native web view: the address bar here, the view itself the
 * app's, placed over the area below the bar (its margins in the window)
 * and shown only while it is the page shown with nothing over it.
 */
/** The address with the app's theme for the panel to start in (see
 * themeScript in internal/uiserver/panels.go). */
function withTheme(url: string, theme: Theme): string {
  return url + (url.includes('#') ? '&' : '#') + 'h2d-theme=' + theme;
}

/**
 * A node's panel: started in the app's theme, told when it changes (the
 * panel's "system" theme follows the app). The address is fixed when the
 * frame is made, so a change of theme does not reload it.
 */
function PanelFrame({ url, path, on }: { url: string; path: string; on: boolean }) {
  const { theme } = useTheme();
  const [src] = useState(() => withTheme(url, theme));
  const frame = useRef<HTMLIFrameElement>(null);
  const tell = () => {
    try { frame.current?.contentWindow?.postMessage({ h2dTheme: theme }, new URL(url).origin); } catch { /* not loaded */ }
  };
  useEffect(tell, [theme, url]);
  return (
    <iframe ref={frame} src={src} title={path} onLoad={tell}
      className={clsx('page-frame', on && 'on')}
      // the panel is its own origin; it may not steer the app's window
      sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
      data-testid={`page-frame-${path}`} />
  );
}

function NativeSite({ page, active }: { page: { id: string; path: string; site?: string; now?: { url: string; title: string } }; active: boolean }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<{ url: string; title: string }>({ url: page.site ?? '', title: '' });
  const storeNow = usePages((s) => s.setNow);
  // the site's prefers-color-scheme is the app's theme
  const { theme } = useTheme();
  useEffect(() => { shell.act('web-view-nav', { id: page.id, op: 'theme', url: theme }).catch(() => undefined); }, [page.id, theme]);
  const [addr, setAddr] = useState(page.site ?? '');
  const [editing, setEditing] = useState(false);
  const [covered, setCovered] = useState(false);
  // hidden under the app's dialogs, with its picture shown instead
  const [hidden, setHidden] = useState(false);
  const [snap, setSnap] = useState<{ x: number; y: number; w: number; h: number; img: string } | null>(null);
  const sent = useRef('');

  // the app's dialogs and menus over the area
  useEffect(() => {
    const check = () => setCovered(!!document.querySelector(COVERS));
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

  // covered: pictured first, then hidden (the picture taken while it
  // shows); uncovered: shown again, the picture gone once it is drawn
  useEffect(() => {
    if (!covered) {
      setHidden(false);
      const timer = window.setTimeout(() => setSnap(null), 250);
      return () => window.clearTimeout(timer);
    }
    if (!active) { setHidden(true); return; }
    let done = false;
    const hide = () => { if (!done) { done = true; setHidden(true); } };
    // a picture slower than this is not waited for
    const timer = window.setTimeout(hide, 400);
    shell.act<{ x: number; y: number; w: number; h: number; img: string }>('web-view-snap', { id: page.id })
      .then((s) => { if (!done) setSnap(s); }).catch(() => undefined).finally(hide);
    return () => { done = true; window.clearTimeout(timer); };
  }, [covered, active, page.id]);

  // where the view goes, and whether it shows
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const send = () => {
      const r = el.getBoundingClientRect();
      const visible = active && !hidden && r.width > 0 && r.height > 0;
      const insets = { l: r.left, t: r.top, r: window.innerWidth - r.right, b: window.innerHeight - r.bottom };
      const msg = JSON.stringify({ insets, visible });
      if (msg === sent.current) return;
      sent.current = msg;
      shell.act('web-view-place', { id: page.id, insets, visible }).catch(() => undefined);
    };
    send();
    const ro = new ResizeObserver(send);
    ro.observe(el);
    window.addEventListener('resize', send);
    return () => { ro.disconnect(); window.removeEventListener('resize', send); };
  }, [page.id, active, hidden]);
  // hidden when the page goes
  useEffect(() => () => { shell.act('web-view-place', { id: page.id, insets: { l: 0, t: 0, r: 0, b: 0 }, visible: false }).catch(() => undefined); }, [page.id]);

  // its address and title, while shown
  useEffect(() => {
    if (!active) return;
    const poll = () => shell.act<{ url: string; title: string }>('web-view-state', { id: page.id })
      .then((st) => { setNow(st); storeNow(page.id, st); if (!editing) setAddr(st.url); }).catch(() => undefined);
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => window.clearInterval(timer);
  }, [page.id, active, editing, storeNow]);

  const nav = (op: string, url?: string) => shell.act('web-view-nav', { id: page.id, op, url }).catch(() => undefined);
  const go = () => {
    let u = addr.trim();
    if (!u) return;
    if (!/^[a-z]+:\/\//i.test(u)) u = `https://${u}`;
    setEditing(false);
    nav('go', u);
  };
  return (
    <div className={clsx('page-frame web', active && 'on')} data-testid={`page-native-${page.path}`}>
      <div className="web-bar">
        <button type="button" className="wb-icon" aria-label={t('web.back')} title={t('web.back')} onClick={() => nav('back')}><IconChevronLeft size={15} /></button>
        <button type="button" className="wb-icon" aria-label={t('web.forward')} title={t('web.forward')} onClick={() => nav('forward')}><IconChevronRight size={15} /></button>
        <button type="button" className="wb-icon" aria-label={t('pages.reload')} title={t('pages.reload')} onClick={() => nav('reload')}><IconRotateCw size={14} /></button>
        <input className="web-addr mono" value={addr} title={now.title || now.url} data-testid="web-addr"
          onChange={(e) => { setEditing(true); setAddr(e.target.value); }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); go(); (e.target as HTMLInputElement).blur(); }
            if (e.key === 'Escape') { setEditing(false); setAddr(now.url); (e.target as HTMLInputElement).blur(); }
          }} />
        <span className="web-via">{t('fwd.via')} {page.path}</span>
      </div>
      <div className="web-native" ref={area}>
        {snap && <img className="web-snap" src={snap.img} alt="" draggable={false} data-testid="web-snap"
          style={{ left: snap.x, top: snap.y, width: snap.w, height: snap.h }} />}
      </div>
    </div>
  );
}
