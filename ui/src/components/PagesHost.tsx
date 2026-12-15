import { useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, FormGroup, FormStack, Input, Modal, IconRotateCw, IconX, IconChevronLeft, IconChevronRight } from '@hy2scale/ui';
import { shell } from '@/api/client';
import clsx from 'clsx';
import { PageError, pagePath, usePages } from '@/store/pages';
import { useNavCycle } from '@/store/navCycle';
import { usePageActions } from '@/store/barActions';
import { AreaList } from '@/shell/area';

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
          </div>
          <iframe key={`${p.id}:${p.reload}`} src={p.url} title={p.site}
            // a site framed through the node: its own origin, no say over the app's window
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads" />
        </div>
      ) : (
        <iframe key={`${p.id}:${p.reload}`} src={p.url} title={p.path}
          className={clsx('page-frame', p.id === current && 'on')}
          // the panel is its own origin; it may not steer the app's window
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads"
          data-testid={`page-frame-${p.path}`} />
      ))}
    </div>
  );
}

/** The shown page's actions in the title bar: load again, close. */
function PageActions({ id }: { id: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const reload = usePages((s) => s.reload);
  const close = usePages((s) => s.close);
  usePageActions('pages', [
    { key: 'reload', icon: <IconRotateCw size={16} />, label: t('pages.reload'), onClick: () => reload(id), testId: 'page-reload' },
    {
      key: 'close', icon: <IconX size={16} />, label: t('pages.close'), testId: 'page-close',
      onClick: async () => {
        await close(id);
        const next = usePages.getState().current;
        navigate(next ? pagePath(next) : '/network');
      },
    },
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
  const close = usePages((s) => s.close);
  return (
    <AreaList page title={t('nav.pages')} count={pages.length} groups={[{
      key: 'pages',
      items: pages.map((p) => ({
        key: p.id, label: pageLabel(p), active: p.id === current, testId: `page-item-${p.path}`,
        onClick: () => navigate(pagePath(p.id)),
        end: (
          <button type="button" className="wb-icon" aria-label={t('pages.close')} title={t('pages.close')}
            onClick={async () => {
              await close(p.id);
              const next = usePages.getState().current;
              navigate(next ? pagePath(next) : '/network');
            }}><IconX size={14} /></button>
        ),
      })),
    }]} />
  );
}

/** A page's name: a panel by its node path, a site by its host and the node. */
export function pageLabel(p: { kind?: string; path: string; site?: string }): string {
  if (p.kind !== 'web' || !p.site) return p.path;
  try { return `${new URL(p.site).host} · ${p.path}`; } catch { return `${p.site} · ${p.path}`; }
}

// what covers the pages area from the app's own page: a native view hides
// under it (it would be drawn over the page's dialogs and menus)
const COVERS = '.hy-modal, .palette-veil, .wb-action-menu, [role="dialog"]';

/**
 * A site in a native web view: the address bar here, the view itself the
 * app's, placed over the area below the bar (its margins in the window)
 * and shown only while it is the page shown with nothing over it.
 */
function NativeSite({ page, active }: { page: { id: string; path: string; site?: string; now?: { url: string; title: string } }; active: boolean }) {
  const { t } = useTranslation();
  const area = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState<{ url: string; title: string }>({ url: page.site ?? '', title: '' });
  const [addr, setAddr] = useState(page.site ?? '');
  const [editing, setEditing] = useState(false);
  const [covered, setCovered] = useState(false);
  const sent = useRef('');

  // a press on the app's own page takes the keyboard back from the view
  // (on Windows the view is another process's window and keeps it)
  // only once the page has lost the keyboard (the window's blur), and the
  // element pressed gets it again afterwards
  useEffect(() => {
    if (!active) return;
    let lost = !document.hasFocus();
    const blur = () => { lost = true; };
    const focus = () => { lost = false; };
    const take = (e: PointerEvent) => {
      if (!lost) return;
      if (area.current && e.target instanceof Node && area.current.contains(e.target)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      shell.act('focus-app').then(() => {
        lost = false;
        const el = target?.closest<HTMLElement>('input, textarea, select, button, [tabindex]');
        if (el && document.activeElement !== el) el.focus();
      }).catch(() => undefined);
    };
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    document.addEventListener('pointerdown', take, true);
    return () => {
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
      document.removeEventListener('pointerdown', take, true);
    };
  }, [active]);

  // the app's dialogs and menus over the area
  useEffect(() => {
    const check = () => setCovered(!!document.querySelector(COVERS));
    check();
    const mo = new MutationObserver(check);
    mo.observe(document.body, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, []);

  // where the view goes, and whether it shows
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const send = () => {
      const r = el.getBoundingClientRect();
      const visible = active && !covered && r.width > 0 && r.height > 0;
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
  }, [page.id, active, covered]);
  // hidden when the page goes
  useEffect(() => () => { shell.act('web-view-place', { id: page.id, insets: { l: 0, t: 0, r: 0, b: 0 }, visible: false }).catch(() => undefined); }, [page.id]);

  // its address and title, while shown
  useEffect(() => {
    if (!active) return;
    const poll = () => shell.act<{ url: string; title: string }>('web-view-state', { id: page.id })
      .then((st) => { setNow(st); if (!editing) setAddr(st.url); }).catch(() => undefined);
    poll();
    const timer = window.setInterval(poll, 1000);
    return () => window.clearInterval(timer);
  }, [page.id, active, editing]);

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
          onBlur={() => { setEditing(false); setAddr(now.url); }}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); go(); (e.target as HTMLInputElement).blur(); } }} />
        <span className="web-via">{t('fwd.via')} {page.path}</span>
      </div>
      <div className="web-native" ref={area} />
    </div>
  );
}
