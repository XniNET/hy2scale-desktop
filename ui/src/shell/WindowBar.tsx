import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';
import { ClickCard, HoverCard, HoverTip, IconChevronsUpDown, IconEllipsisVertical, IconX, IconSearch, IconArrowLeftRight, IconChevronRight, IconScrollText } from '@hy2scale/ui';
import { getShellInfo } from '@/api';
import BrandLogo from '@/components/BrandLogo';
import PrefsMenu from '@/components/PrefsMenu';
import ModeCapsule from './ModeCapsule';
import { useBarActions } from '@/store/barActions';
import { ContentActionsSlot } from './ContentActions';

const NO_ACTIONS: ReturnType<typeof useBarActions.getState>['actions'] = [];
import { nextKey, useNavCycles } from '@/store/navCycle';
import { usePages } from '@/store/pages';
import { pageLabel, useClosePage } from '@/components/PagesHost';
import { useSearchScope } from '@/store/searchScope';
import { useCrumbs } from '@/store/crumbs';
import { useHeroModes, useLayoutStore } from '@/store/layout';
import { inAppWindow, searchKeys, windowClose, windowMaximise, windowMinimise } from './native';
import { endNav, mainNav, navIcons } from './nav';
import { NavIcon, useNavBadges } from './navBadges';
import type { Layout } from './area';
import { reducedMotion } from '@/motion';

// Windows caption glyphs: thin 10px strokes, as the system draws them.
// room after a name for the up/down mark of a page with items
const MARK = 16;

/** Which window chrome the app runs in (none in a browser). */
export function usePlatform() {
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, staleTime: 60_000 });
  const app = inAppWindow();
  return { mac: app && info?.os === 'darwin', win: app && info?.os === 'windows' };
}

/** Console layout: the search field; a page filter shows its words and a clear button. */
export function SearchField({ onSearch, className }: { onSearch: () => void; className?: string }) {
  const { t } = useTranslation();
  const scope = useSearchScope((x) => x.scope);
  const filtering = scope?.setQuery && scope.query?.trim() ? scope : null;
  return (
    <button type="button" className={clsx('wb-search', filtering && 'filtering', className)} onClick={onSearch} data-testid="search-open">
      <IconSearch size={14} /><span>{filtering ? filtering.query : t('search.placeholder')}</span>
      {filtering
        ? <span role="button" className="wb-filter-x" aria-label={t('search.clear')} onClick={(e) => { e.stopPropagation(); filtering.setQuery?.(''); }}><IconX size={12} /></span>
        : <kbd>{searchKeys()}</kbd>}
    </button>
  );
}

const Cap = ({ d }: { d: string }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true"><path d={d} /></svg>
);

interface Props {
  /** Only the window's own controls (service gate, start-up). */
  bare?: boolean;
  /** a window of fixed size (the uninstall window): no maximise */
  fixed?: boolean;
  layout?: Layout;
  active?: string;
  onNavigate?: (key: string) => void;
  onSearch?: () => void;
  /** console layout: the directory column is hidden */
  listHidden?: boolean;
}

/**
 * The window's title bar, drawn by the page (no system title): room for
 * macOS' window buttons on the left or Windows' caption buttons on the
 * right, the mode capsule, and either the area tabs with a search button
 * (tabs layout) or the search field in the middle (console layout). Empty
 * parts of the bar move the window.
 */
const PAGE_NAME_MAX = 180;
// room right of the page's name, past what the areas' names keep for the
// list mark: its close button, and the mark too once there are two pages
const PAGE_CLOSE = 6;
const PAGE_CLOSE_MARKED = 21;

export default function WindowBar({ bare, fixed, layout = 'tabs', listHidden, active, onNavigate = () => {}, onSearch = () => {} }: Props) {
  const { t } = useTranslation();
  const { mac, win } = usePlatform();
  const crumbs = useCrumbs();
  // The selected page shows its name; the others are icons with a tooltip.
  // Every name slot has the width of the longest name, and on a switch the
  // old slot closes while the new one opens in whole pixels that always add
  // up to that width: the centred row never moves.
  const prefsMenu = useLayoutStore((x) => x.prefsMenu);
  const heroModes = useHeroModes((x) => x.visible);
  // (in the console layout a page's directory lists them as its first section)
  const allActions = useBarActions((x) => x.actions);
  // unless that column is hidden: then here, each choice a button of its own
  const inPanel = useBarActions((x) => x.panel) && layout === 'console' && !listHidden;
  const pageActions = useMemo(() => (inPanel ? NO_ACTIONS : layout !== 'console' ? allActions
    : allActions.flatMap((a) => (a.items?.length
      ? [{ ...a, label: a.panelLabel ?? a.label, items: undefined }, ...a.items.map((i) => ({ ...i, id: `${a.id}:${i.key}` }))]
      : [a]))), [inPanel, layout, allActions]);
  // a page filtered by the search shows its words in place of the button
  const scope = useSearchScope((x) => x.scope);
  const filtering = scope?.setQuery && scope.query?.trim() ? scope : null;
  // How many places the right part has: from the middle navigation (or the
  // search field) to whatever follows the actions, one place being 32 px
  // and one of them the search button's.
  const barRef = useRef<HTMLDivElement>(null);
  const rowRef = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState(3);
  useLayoutEffect(() => {
    const measure = () => {
      const bar = barRef.current, row = rowRef.current;
      if (bar && row && layout === 'console') {
        // the gap between the path and the search, and what the actions take now
        const gap = bar.querySelector<HTMLElement>('.wb-fill')?.offsetWidth ?? 0;
        setPlaces(Math.max(1, Math.floor((gap - 12 + row.offsetWidth) / 32)));
        return;
      }
      const anchor = bar?.querySelector<HTMLElement>('.wb-tabs, .wb-search');
      if (!bar || !row || !anchor) return;
      let tail = 0;
      for (let el = row.nextElementSibling; el; el = el.nextElementSibling) tail += (el as HTMLElement).getBoundingClientRect().width + 8;
      const room = bar.getBoundingClientRect().right - 10 - tail - anchor.getBoundingClientRect().right - 12;
      const search = layout === 'tabs' ? 1 : 0;
      setPlaces(Math.max(1, Math.floor(room / 32) - search));
    };
    measure();
    window.addEventListener('resize', measure);
    const anchor = barRef.current?.querySelector<HTMLElement>(layout === 'console' ? '.wb-fill' : '.wb-tabs, .wb-search');
    const ro = anchor && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (anchor) ro?.observe(anchor);
    return () => { window.removeEventListener('resize', measure); ro?.disconnect(); };
  }, [layout, prefsMenu, pageActions.length]);
  const navRef = useRef<HTMLElement>(null);
  // The capsule gives way to the centred tabs: past the room left of them
  // it drops its way of working, then its name (icons only). Its full
  // widths are read with the classes taken off for a moment, so the choice
  // does not depend on itself.
  const capRef = useRef<HTMLDivElement>(null);
  const [squeeze, setSqueeze] = useState<'' | 'no-sub' | 'icons'>('');
  useLayoutEffect(() => {
    if (layout !== 'tabs' || bare) return;
    const fit = () => {
      const bar = barRef.current, nav = navRef.current, cap = capRef.current;
      const pill = cap?.querySelector<HTMLElement>('.mode-capsule');
      if (!bar || !nav || !cap || !pill) return;
      const room = nav.getBoundingClientRect().left - bar.getBoundingClientRect().left - cap.offsetLeft - 12;
      const was = cap.className;
      const width = (cls: string) => { cap.className = `wb-capsule ${cls}`; return pill.offsetWidth; };
      const next = width('') <= room ? '' : width('no-sub') <= room ? 'no-sub' : 'icons';
      cap.className = was;
      setSqueeze(next);
    };
    fit();
    window.addEventListener('resize', fit);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(fit) : null;
    if (navRef.current) ro?.observe(navRef.current);
    const pill = capRef.current?.querySelector('.mode-capsule');
    if (pill) ro?.observe(pill);
    return () => { window.removeEventListener('resize', fit); ro?.disconnect(); };
  }, [layout, bare, active, heroModes, mac, win]);
  const logs = useLocation().pathname.startsWith('/activity/logs');
  const [nameW, setNameW] = useState(0);
  const pageCount = usePages((s) => s.pages.length);
  const anyPage = pageCount > 0;
  const pageNow = usePages((s) => s.pages.find((p) => p.id === s.current));
  const closePage = useClosePage();
  const badges = useNavBadges();
  const pages = [...mainNav, ...(anyPage ? ['pages'] : []), ...endNav];
  // Activity shows its sub-page; pressing it again switches to the other.
  const label = (k: string) => (k === 'pages' && pageNow ? pageLabel(pageNow) : t(k === 'activity' ? (logs ? 'nav.logs' : 'nav.connections') : `nav.${k}`));
  const measure = [...pages.map((k) => t(`nav.${k}`)), t('nav.connections'), t('nav.logs')];
  useLayoutEffect(() => {
    const spans = navRef.current?.querySelectorAll<HTMLElement>('.wb-tab-measure:not(.own)');
    if (spans) setNameW(Math.ceil(Math.max(0, ...Array.from(spans, (x) => x.offsetWidth))));
  }, [measure.join('|'), layout]); // eslint-disable-line react-hooks/exhaustive-deps
  // the pages tab names the page shown (a site's host and node): its own
  // width, at most PAGE_NAME_MAX, not the areas' shared one
  const pageName = pageNow ? pageLabel(pageNow) : '';
  const [pageW, setPageW] = useState(0);
  useLayoutEffect(() => {
    const own = navRef.current?.querySelector<HTMLElement>('.wb-tab-measure.own');
    setPageW(own ? Math.min(PAGE_NAME_MAX, Math.ceil(own.offsetWidth)) + (pageCount > 1 ? PAGE_CLOSE_MARKED : PAGE_CLOSE) : 0);
  }, [pageName, layout, pageCount]);
  const prev = useRef(active);
  useLayoutEffect(() => {
    const from = prev.current;
    prev.current = active;
    const nav = navRef.current;
    if (!nav || !nameW || !from || from === active) return;
    const slot = (k?: string) => nav.querySelector<HTMLElement>(`[data-nav="${k}"] .wb-tab-name`);
    const a = slot(from), b = slot(active);
    if (!a || !b || reducedMotion()) return;
    const full = nameW + 7 + MARK;
    const ease = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2);
    a.style.transition = b.style.transition = 'none';
    const t0 = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / 280);
      const open = Math.round(full * ease(p));
      b.style.width = `${open}px`;
      a.style.width = `${full - open}px`;
      if (p < 1) raf = requestAnimationFrame(step);
      else { a.style.width = ''; b.style.width = ''; a.style.transition = b.style.transition = ''; }
    };
    step(t0);
    return () => { cancelAnimationFrame(raf); a.style.width = ''; b.style.width = ''; a.style.transition = b.style.transition = ''; };
  }, [active, nameW]);
  // Activity's two sub-pages: the hover menu picks one, and the selected
  // button shows the current one's icon and name.
  const subs = [
    { key: 'connections', to: '/activity', Icon: IconArrowLeftRight },
    { key: 'logs', to: '/activity/logs', Icon: IconScrollText },
  ];
  // the shown page's items to step through (sub-pages, rooms, settings parts)
  const cycle = useNavCycles((x) => (active ? x.cycles[active] : undefined));
  // a press on the shown page steps through its items (Shift: backwards)
  const press = (k: string, back = false) => {
    const next = k === active && cycle ? nextKey(cycle, back) : undefined;
    if (next) cycle!.select(next);
    else onNavigate(k);
  };
  const tab = (k: string) => {
    const on = active === k;
    const sub = k === 'activity' && on ? subs[logs ? 1 : 0] : null;
    const Icon = sub ? sub.Icon : navIcons[k];
    // Activity's sub-page changes in place: the icon and the name slide
    // up and out while the next ones come in from below.
    const swap = (key: string, node: React.ReactNode) => (
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span key={key} className="wb-swap" initial={{ y: 12, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: -12, opacity: 0 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}>{node}</motion.span>
      </AnimatePresence>
    );
    // only a page that asks for it shows the mark and the hover list
    const steps = on && cycle?.menu ? cycle : undefined;
    const button = (
      <button type="button" className={clsx('wb-tab', on && 'active')} onClick={(e) => press(k, e.shiftKey)} data-nav={k} aria-label={t(`nav.${k}`)}
        style={k === 'pages' && pageW ? ({ '--wb-name-w': `${pageW}px` } as React.CSSProperties) : undefined}>
        <NavIcon badge={badges[k]} icon={k === 'activity' ? swap(sub?.key ?? 'activity', <Icon size={16} />) : <Icon size={16} />} />
        <span className="wb-tab-name"><span>
          <span>{k === 'activity' && on ? swap(sub!.key, label(k)) : label(k)}</span>
          {steps && <IconChevronsUpDown size={12} className="wb-tab-mark" />}
          {k === 'pages' && pageNow && (
            // a span: a button may not hold another
            <span role="button" tabIndex={on ? 0 : -1} className="wb-tab-close" aria-label={t('pages.close')} title={t('pages.close')}
              data-testid="page-close"
              onClick={(e) => { e.stopPropagation(); closePage(pageNow.id); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); closePage(pageNow.id); } }}>
              <IconX size={12} />
            </span>
          )}
        </span></span>
      </button>
    );
    // one wrapper whatever the state, so the button is never rebuilt (its
    // name's opening animation would jump): the label while not shown, the
    // list of items while shown with a list, nothing otherwise
    return (
      <HoverTip key={k} label={t(`nav.${k}`)} disabled={on && !steps}
        cardClassName="wb-action-menu" card={steps ? (close) => steps.items.map((x) => (
          <button key={x.key} type="button" className={clsx('mbr-menu-row', x.key === steps.current && 'on')}
            onClick={() => { close(); steps.select(x.key); }}>{x.label}</button>
        )) : undefined}>{button}</HoverTip>
    );
  };
  // The page's own actions, right of the search button; they fade in and
  // out as pages change and the search button slides along. At most three
  // places (the console layout shows all that fit): past that the rest go into a "more" menu.
  // a pinned action (the view switch) keeps its place at the right end
  const pinned = pageActions.filter((x) => x.pin);
  const loose = pageActions.filter((x) => !x.pin);
  const MAX = Math.max(1, Math.min(layout === 'console' ? 8 : 3, places) - pinned.length);
  const shown = loose.length > MAX ? loose.slice(0, MAX - 1) : loose;
  const extra = loose.length > MAX ? loose.slice(MAX - 1) : [];
  const more = (
    <ClickCard className="wb-action-menu" label={t('app.moreActions')} content={(close) => extra.map((x) => (
      <div key={x.id}>
        <button type="button" className={clsx('mbr-menu-row', x.danger && 'danger')} disabled={x.disabled} data-testid={x.testId}
          onClick={(e) => { close(); x.onClick?.(e); }}>{x.icon}<span>{x.items?.length ? x.panelLabel ?? x.label : x.label}</span></button>
        {!x.menu && x.items?.map((i) => (
          <button key={i.key} type="button" className="mbr-menu-row" data-testid={i.testId}
            onClick={(e) => { close(); i.onClick(e); }}>{i.icon}<span>{i.label}</span></button>
        ))}
        {x.menu && <div className="wb-menu-sub">{x.menu(close)}</div>}
      </div>
    ))}>
      <button type="button" className="wb-icon" aria-label={t('app.moreActions')} data-testid="bar-more"><IconEllipsisVertical size={16} /></button>
    </ClickCard>
  );
  const entries = [...shown, ...(extra.length ? [null] : []), ...pinned].map((x) => {
    if (!x) return { id: `more:${extra[0]?.id ?? ''}`, node: more };
    const button = (
      <button type="button" className={clsx('wb-icon', x.active && 'active', x.danger && 'danger')} disabled={x.disabled}
        aria-label={x.label} onClick={x.onClick} data-testid={x.testId}>{x.icon}</button>
    );
    return {
      id: x.id,
      node: x.menu || x.items?.length
        ? <HoverCard className="wb-action-menu" content={(close) => (x.menu ? x.menu(close) : x.items!.map((i) => (
            <button key={i.key} type="button" className="mbr-menu-row" data-testid={i.testId}
              onClick={(e) => { close(); i.onClick(e); }}>{i.icon}<span>{i.label}</span></button>
          )))}>{button}</HoverCard>
        : <HoverTip label={x.label}>{button}</HoverTip>,
    };
  });
  const leaving = useLeaving(entries);
  const actionRow = (head: React.ReactNode) => (
    <div className="wb-actions" data-nodrag ref={rowRef}>
      {head}
      {leaving.map((x) => <div key={x.id} className="wb-act leaving" aria-hidden="true">{x.node}</div>)}
      {entries.map((x) => <div key={x.id} className="wb-act">{x.node}</div>)}
    </div>
  );
  return (
    <div className={clsx('wb', mac && 'wb-mac', win && 'wb-win')} ref={barRef} data-drag data-testid="window-bar">
      {/* console layout: the lights and the logo sit at the top of the rail */}
      {layout === 'console' && !bare ? null : mac ? <div className="wb-lights" /> : bare && <span className="wb-brand"><BrandLogo size={18} /></span>}
      {bare ? <span className="wb-fill" /> : layout === 'tabs' && (
        // the overview has its own power button and modes: while they are
        // on screen the capsule shrinks away, and grows back elsewhere
        <AnimatePresence initial={false}>
          {(active !== 'overview' || !heroModes) && (
            <motion.div key="capsule" ref={capRef} className={clsx('wb-capsule', squeeze)} initial={{ scale: 0.5, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.5, opacity: 0 }} transition={{ duration: 0.38, ease: [0.22, 1, 0.36, 1] }}>
              <ModeCapsule />
            </motion.div>
          )}
        </AnimatePresence>
      )}
      {bare ? null : layout === 'tabs' ? (
        <>
          <span className="wb-fill" />
          <nav className="wb-tabs" ref={navRef} style={{ '--wb-name-w': `${nameW}px` } as React.CSSProperties}>
            {/* a tab that comes or goes (the pages area) grows or shrinks in
                place; the others slide to their new places */}
            <AnimatePresence initial={false} mode="popLayout">
              {pages.map((k) => (
                <motion.span key={k} className="wb-tab-slot" layout="position"
                  initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }}
                  transition={{ duration: 0.32, ease: [0.22, 1, 0.36, 1] }}>{tab(k)}</motion.span>
              ))}
            </AnimatePresence>
            {measure.map((x, i) => <span key={i} className="wb-tab-measure" aria-hidden="true">{x}</span>)}
            {pageName && <span className="wb-tab-measure own" aria-hidden="true">{pageName}</span>}
          </nav>
          <span className="wb-fill" />
          {actionRow(filtering ? (
            <span className="wb-filter" data-testid="search-filter">
              <button type="button" className="wb-filter-q" onClick={onSearch} data-testid="search-open"><IconSearch size={14} /><span>{filtering.query}</span></button>
              <HoverTip label={t('search.clear')}>
                <button type="button" className="wb-filter-x" aria-label={t('search.clear')} onClick={() => filtering.setQuery?.('')}><IconX size={12} /></button>
              </HoverTip>
            </span>
          ) : (
            <HoverTip label={`${t('search.title')}  ${searchKeys()}`}>
              <button type="button" className="wb-icon" aria-label={t('search.title')} onClick={onSearch} data-testid="search-open"><IconSearch size={16} /></button>
            </HoverTip>
          ),
          )}
        </>
      ) : (
        <>
          {/* the path: the page, then what its directory shows */}
          <nav className="wb-crumbs" data-testid="crumbs">
            <span className={clsx('wb-crumb', !crumbs.current && 'last')}>{t(`nav.${active}`)}</span>
            {crumbs.count !== undefined && <span className="wb-crumb-count">{crumbs.count}</span>}
            {crumbs.current && <><IconChevronRight size={14} className="wb-crumb-sep" /><span className="wb-crumb last">{crumbs.current}</span></>}
          </nav>
          <span className="wb-fill" />
          {/* without a directory column the search comes here */}
          <SearchField onSearch={onSearch} className="wb-search-bar" />
          {/* the content's own actions (save what is shown ...) */}
          <ContentActionsSlot />
          {actionRow(null)}
        </>
      )}
      {!bare && prefsMenu && <PrefsMenu />}
      {win && (
        <div className="wb-caps">
          <HoverTip label={t('window.minimise')}><button type="button" onClick={windowMinimise} aria-label={t('window.minimise')}><Cap d="M0 5.5h10" /></button></HoverTip>
          {!fixed && <HoverTip label={t('window.maximise')}><button type="button" onClick={windowMaximise} aria-label={t('window.maximise')}><Cap d="M.5.5h9v9h-9z" /></button></HoverTip>}
          <HoverTip label={t('window.close')}><button type="button" className="close" onClick={windowClose} aria-label={t('window.close')}><Cap d="M0 0l10 10M10 0L0 10" /></button></HoverTip>
        </div>
      )}
    </div>
  );
}

/**
 * The actions that just left the bar, kept a moment so they can fade and
 * fold away (an action that is still there comes back at once). New ones
 * unfold by themselves (a CSS animation when they mount).
 */
function useLeaving(entries: { id: string; node: React.ReactNode }[]) {
  const last = useRef(new Map<string, React.ReactNode>());
  const before = useRef<string[]>([]);
  const [leaving, setLeaving] = useState<{ id: string; node: React.ReactNode }[]>([]);
  const ids = entries.map((x) => x.id);
  const sig = ids.join('|');
  useLayoutEffect(() => {
    const now = new Set(ids);
    const gone = before.current.filter((id) => !now.has(id));
    before.current = ids;
    setLeaving((list) => {
      const kept = list.filter((x) => !now.has(x.id));
      return [...kept, ...gone.filter((id) => !kept.some((x) => x.id === id)).map((id) => ({ id, node: last.current.get(id) }))];
    });
    if (!gone.length) return;
    const timer = window.setTimeout(() => setLeaving((list) => list.filter((x) => !gone.includes(x.id))), 280);
    return () => window.clearTimeout(timer);
  }, [sig]); // eslint-disable-line react-hooks/exhaustive-deps
  for (const x of entries) last.current.set(x.id, x.node);
  return leaving;
}
