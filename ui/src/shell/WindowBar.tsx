import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import clsx from 'clsx';
import { IconSearch, IconList, IconNetwork } from '@hy2scale/ui';
import { getShellInfo } from '@/api';
import BrandLogo from '@/components/BrandLogo';
import PrefsMenu from '@/components/PrefsMenu';
import ModeCapsule from './ModeCapsule';
import { inAppWindow, windowClose, windowMaximise, windowMinimise } from './native';
import { endNav, mainNav, navIcons } from './nav';
import type { Layout } from './area';

// Windows caption glyphs: thin 10px strokes, as the system draws them.
const Cap = ({ d }: { d: string }) => (
  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true"><path d={d} /></svg>
);

interface Props {
  /** Only the window's own controls (service gate, start-up). */
  bare?: boolean;
  layout?: Layout;
  active?: string;
  /** The page's view when it has a list and a topology. */
  view?: 'list' | 'topo';
  onView?: () => void;
  onNavigate?: (key: string) => void;
  onSearch?: () => void;
}

/**
 * The window's title bar, drawn by the page (no system title): room for
 * macOS' window buttons on the left or Windows' caption buttons on the
 * right, the mode capsule, and either the area tabs with a search button
 * (tabs layout) or the search field in the middle (console layout). Empty
 * parts of the bar move the window.
 */
export default function WindowBar({ bare, layout = 'tabs', active, view, onView, onNavigate = () => {}, onSearch = () => {} }: Props) {
  const { t } = useTranslation();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo, staleTime: 60_000 });
  const app = inAppWindow();
  const mac = app && info?.os === 'darwin';
  const win = app && info?.os === 'windows';
  const tab = (k: string) => {
    const Icon = navIcons[k];
    return (
      <button type="button" key={k} className={clsx('wb-tab', active === k && 'active')} onClick={() => onNavigate(k)} data-nav={k}>
        <Icon size={15} /><span>{t(`nav.${k}`)}</span>
      </button>
    );
  };
  return (
    <div className={clsx('wb', mac && 'wb-mac', win && 'wb-win')} data-drag data-testid="window-bar">
      {mac ? <div className="wb-lights" /> : <span className="wb-brand"><BrandLogo size={18} /></span>}
      {bare ? <span className="wb-fill" /> : <ModeCapsule />}
      {bare ? null : layout === 'tabs' ? (
        <>
          <nav className="wb-tabs">{mainNav.map(tab)}</nav>
          <span className="wb-fill" />
          <button type="button" className="wb-icon" title={`${t('search.title')} (Ctrl K)`} onClick={onSearch} data-testid="search-open"><IconSearch size={16} /></button>
          {endNav.map((k) => {
            const Icon = navIcons[k];
            return <button type="button" key={k} className={clsx('wb-icon', active === k && 'active')} title={t(`nav.${k}`)} onClick={() => onNavigate(k)} data-nav={k}><Icon size={16} /></button>;
          })}
        </>
      ) : (
        <>
          <span className="wb-fill" />
          <button type="button" className="wb-search" onClick={onSearch} data-testid="search-open">
            <IconSearch size={14} /><span>{t('search.placeholder')}</span><kbd>Ctrl K</kbd>
          </button>
          <span className="wb-fill" />
        </>
      )}
      {view && onView && (
        <button type="button" className="wb-view" onClick={onView} data-testid="view-switch"
          title={t(view === 'topo' ? 'app.viewList' : 'app.viewTopo')}>
          {view === 'topo' ? <IconList size={14} /> : <IconNetwork size={14} />}
          <span>{t(view === 'topo' ? 'app.viewList' : 'app.viewTopo')}</span>
        </button>
      )}
      {!bare && <PrefsMenu />}
      {win && (
        <div className="wb-caps">
          <button type="button" onClick={windowMinimise} title={t('window.minimise')}><Cap d="M0 5.5h10" /></button>
          <button type="button" onClick={windowMaximise} title={t('window.maximise')}><Cap d="M.5.5h9v9h-9z" /></button>
          <button type="button" className="close" onClick={windowClose} title={t('window.close')}><Cap d="M0 0l10 10M10 0L0 10" /></button>
        </div>
      )}
    </div>
  );
}
