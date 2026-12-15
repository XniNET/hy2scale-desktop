import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'framer-motion';
import { HoverTip, IconChevronLeft, IconChevronRight, Sidebar } from '@hy2scale/ui';
import { usePageViewStore } from '@/store/pageView';
import { pagePath, usePages } from '@/store/pages';
import { useColumn, useColumnHidden, useHeroModes, useLayoutStore } from '@/store/layout';
import ServiceUpdateBar from '@/components/ServiceUpdateBar';
import WindowBar, { SearchField, usePlatform } from '@/shell/WindowBar';
import ClientScrollbar from '@/shell/ClientScrollbar';
import BrandLogo from '@/components/BrandLogo';
import clsx from 'clsx';
import SearchPalette from '@/shell/SearchPalette';
import { useStaggerIn } from '@/shell/stagger';
import { ModeButton } from '@/shell/ModeCapsule';
import { LayoutContext } from '@/shell/area';
import { endNav, mainNav, navIcons, navPaths } from '@/shell/nav';
import PagesHost from '@/components/PagesHost';
import ForwardDialog from '@/components/ForwardDialog';
import OpenWebDialog from '@/components/OpenWebDialog';
import { NavIcon, useNavBadges } from '@/shell/navBadges';

export { navPaths };

// The console layout's sidebar keeps hy2scale's groups.
const baseGroups: { key: string; label?: string; items: string[] }[] = [
  { key: 'main', items: ['overview'] },
  { key: 'network', label: 'nav.groupNetwork', items: ['members', 'network', 'rules'] },
  { key: 'activity', items: ['activity'] },
];

/**
 * The window: a title bar of our own (mode, tabs or search, window
 * controls) over the page. Two layouts, chosen in Settings: tabs (D) puts
 * the areas in the title bar; console (F) has two navigation columns, the
 * icon rail for the areas and the area's panel of objects, beside the page.
 */
export default function MainLayout({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const layout = useLayoutStore((s) => s.layout);
  const { mac } = usePlatform();
  const heroModes = useHeroModes((x) => x.visible);
  const [palette, setPalette] = useState(false);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const keys = Object.keys(navPaths);
  const active = keys.find((k) => location.pathname.startsWith(navPaths[k])) || 'overview';
  // the pages area: the open nodes' panels (PagesHost)
  const onPages = active === 'pages';
  // the console layout's directory column, hidden or shown per area
  const colHidden = useColumnHidden(active);
  const setColHidden = useColumn((s) => s.setHidden);
  const pageCurrent = usePages((s) => s.current);
  const go = (k: string) => {
    if (k === 'pages') { if (pageCurrent) navigate(pagePath(pageCurrent)); return; }
    if (navPaths[k]) navigate(navPaths[k]);
  };
  // the shown page, for the keyboard handler set up once
  const activeRef = useRef(active);
  activeRef.current = active;
  // The network area has a list and a topology view; the topology fills
  // the content area.
  const views = usePageViewStore((s) => s.views);
  // the console layout lists the tree in its panel: always the canvas
  const view = active === 'network' ? (layout === 'console' ? 'topo' : views.nodes) : undefined;

  useEffect(() => {
    const onNav = (e: Event) => { const p = (e as CustomEvent<string>).detail; if (typeof p === 'string' && p.startsWith('/')) navigate(p); };
    window.addEventListener('hy-navigate', onNav);
    return () => window.removeEventListener('hy-navigate', onNav);
  }, [navigate]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette(true); return; }
      // Tab goes to the next page, Shift+Tab to the one before; not while a
      // dialog or the search is open, nor while typing or picking in a field
      if (e.key === 'Tab' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const el = document.activeElement as HTMLElement | null;
        const typing = !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
        const covered = !!document.querySelector('.hy-modal, .palette-veil, [role="dialog"]');
        if (typing || covered) return;
        e.preventDefault();
        const order = [...mainNav, ...endNav];
        const i = order.indexOf(activeRef.current);
        go(order[(i + (e.shiftKey ? order.length - 1 : 1) + order.length) % order.length]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // nodes' panels open: their area joins the rail
  const anyPage = usePages((s) => s.pages.length > 0);
  const badges = useNavBadges();
  const navGroups = anyPage ? [...baseGroups, { key: 'pages', items: ['pages'] }] : baseGroups;
  const item = (k: string) => { const Icon = navIcons[k]; return { key: k, label: t(`nav.${k}`), icon: <NavIcon icon={<Icon />} badge={badges[k]} /> }; };
  // the client layout brings a page in block by block
  const pageRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  useStaggerIn(pageRef, active, layout === 'tabs');
  // dialogs live outside the shell: the root says which layout dresses them
  useEffect(() => { document.documentElement.dataset.layout = layout; }, [layout]);
  // another page (or sub-page) starts at its top, not where the last was scrolled to
  useLayoutEffect(() => {
    const scroller = pageRef.current?.closest('.win-content');
    if (scroller) scroller.scrollTop = 0;
  }, [location.pathname]);
  const page = (
    <div className="page-enter" key={active} ref={pageRef}>
      <ServiceUpdateBar />
      {children}
    </div>
  );

  return (
    <LayoutContext.Provider value={{ layout, panel }}>
      <div className={clsx('win-shell', `layout-${layout}`, mac && 'os-mac', colHidden && 'col-hidden')}>
        {layout === 'tabs' ? (<>
          <WindowBar layout={layout} active={active} onNavigate={go} onSearch={() => setPalette(true)} />
          <div ref={contentRef} className={view === 'topo' ? 'win-content full' : 'win-content'} style={onPages ? { display: 'none' } : undefined}>{page}</div>
          <PagesHost shown={onPages} />
          {view !== 'topo' && !onPages && <ClientScrollbar key={location.pathname} content={contentRef} />}
        </>
        ) : (
          // the console layout: the rail (logo on top), the page's directory
          // with the search above it, and the content under its own bar; the
          // columns' dividers run the full height
          <div className="win-body">
            <div className="con-rail">
              <div className="con-brand" data-drag>{!mac && <BrandLogo size={28} />}</div>
              <Sidebar sections={navGroups.map((g) => ({ key: g.key, label: g.label ? t(g.label) : undefined, items: g.items.map(item) }))}
                beforeBottom={
                  // like the client layout's capsule: away while the
                  // overview's own switch and modes are on screen
                  <AnimatePresence initial={false}>
                    {(active !== 'overview' || !heroModes) && (
                      <motion.div key="mode" className="rail-mode" initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
                        exit={{ scale: 0.5, opacity: 0 }} transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}>
                        <ModeButton />
                      </motion.div>
                    )}
                  </AnimatePresence>
                }
                bottomItems={endNav.map(item)} activeKey={active} onSelect={go} collapsed />
            </div>
            <div className="con-col">
              <div className="con-col-bar" data-drag><SearchField onSearch={() => setPalette(true)} /></div>
              <aside className="win-panel" ref={setPanel} data-testid="area-panel" />
            </div>
            <div className="con-main">
              {/* hides or shows the directory column: a tab on its edge (only for an area with one) */}
              <HoverTip label={t(colHidden ? "nav.showList" : "nav.hideList")}>
                <button type="button" className="con-col-toggle" aria-label={t(colHidden ? 'nav.showList' : 'nav.hideList')}
                  aria-expanded={!colHidden} onClick={() => setColHidden(active, !colHidden)} data-testid="col-toggle">
                  {colHidden ? <IconChevronRight size={14} /> : <IconChevronLeft size={14} />}
                </button>
              </HoverTip>
              <WindowBar layout={layout} active={active} onNavigate={go} onSearch={() => setPalette(true)} />
              <div className={view === 'topo' ? 'win-content full' : 'win-content'} style={onPages ? { display: 'none' } : undefined}>{page}</div>
              <PagesHost shown={onPages} />
            </div>
          </div>
        )}
        <AnimatePresence>{palette && <SearchPalette key="palette" onClose={() => setPalette(false)} />}</AnimatePresence>
        <ForwardDialog />
        <OpenWebDialog />
      </div>
    </LayoutContext.Provider>
  );
}
