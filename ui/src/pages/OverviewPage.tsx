import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavCycle } from '@/store/navCycle';
import Hero from '@/components/overview/Hero';
import { Gateways, Networks } from '@/components/overview/QuickTiles';
import TopDestinations from '@/components/overview/TopDestinations';
import { CaptureTile, ForwardsTile, RecentLogs, TopApps } from '@/components/overview/MoreTiles';
import TrafficCard from '@/components/overview/TrafficCard';
import { useNavigate } from 'react-router-dom';
import { IconDownload } from '@hy2scale/ui';
import RivalBanner from '@/components/overview/RivalBanner';
import ExitDownBanner from '@/components/overview/ExitDownBanner';
import UpdateBanner from '@/components/overview/UpdateBanner';
import PortableBanner, { INSTALL_PATH, usePortable } from '@/components/overview/PortableBanner';
import { usePageActions } from '@/store/barActions';
import { reducedMotion } from '@/motion';

export default function OverviewPage() {
  const { t } = useTranslation();
  const page = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  // run without installing: Install in the title bar too (as the banner)
  const portable = usePortable();
  usePageActions('overview', portable ? [
    { key: 'install', icon: <IconDownload size={16} />, label: t('overview.portableInstall'),
      onClick: () => navigate(INSTALL_PATH), testId: 'ov-install' },
  ] : []);

  // The title-bar button steps through the rows in reading order.
  const blocks = [
    { key: 'main', sel: '.ov-main', label: t('overview.connection') },
    { key: 'tiles', sel: '.ov-tiles', label: t('overview.active') },
  ];
  const [current, setCurrent] = useState('main');
  const going = useRef<number | null>(null);
  const find = (k: string) => page.current?.querySelector<HTMLElement>(blocks.find((b) => b.key === k)!.sel) ?? null;
  // the block whose top last passed the top of the scroller is current
  useEffect(() => {
    const scroller = page.current?.closest<HTMLElement>('.win-content');
    if (!scroller) return;
    const spy = () => {
      if (going.current !== null) return;
      const top = scroller.getBoundingClientRect().top + 80;
      let on = blocks[0].key;
      for (const b of blocks) {
        const el = find(b.key);
        if (el && el.getBoundingClientRect().top <= top) on = b.key;
      }
      if (scroller.scrollTop > 0 && scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) on = blocks[blocks.length - 1].key;
      setCurrent(on);
    };
    scroller.addEventListener('scroll', spy, { passive: true });
    return () => scroller.removeEventListener('scroll', spy);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (k: string) => {
    const el = find(k);
    if (!el) return;
    setCurrent(k);
    // the blocks passed on the way do not take the focus
    if (going.current !== null) window.clearTimeout(going.current);
    going.current = window.setTimeout(() => { going.current = null; }, 600);
    el.scrollIntoView({ behavior: reducedMotion() ? 'instant' : 'smooth', block: 'start' });
    el.classList.remove('ov-focus');
    void el.offsetWidth; // restart the flash
    el.classList.add('ov-focus');
    window.setTimeout(() => el.classList.remove('ov-focus'), 900);
  };
  useNavCycle('overview', blocks.map((b) => ({ key: b.key, label: b.label })), current, go);

  // The connection, the traffic and the tiles' first row fill the window;
  // the tiles take as many columns as the width allows, the rest wrap
  // below (a scroll away).
  useLayoutEffect(() => {
    const el = page.current;
    const scroller = el?.closest<HTMLElement>('.win-content');
    const main = el?.querySelector<HTMLElement>('.ov-main');
    const tiles = el?.querySelector<HTMLElement>('.ov-tiles');
    if (!el || !scroller || !main || !tiles) return;
    const fit = () => {
      const kids = [...tiles.children] as HTMLElement[];
      const top = kids[0]?.offsetTop ?? 0;
      const row1 = Math.max(0, ...kids.filter((k) => k.offsetTop === top).map((k) => k.offsetHeight));
      const above = main.offsetTop - el.offsetTop;
      main.style.minHeight = `${Math.max(0, scroller.clientHeight - above - row1 - 1)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(scroller);
    ro.observe(tiles);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="hy-page ov-page" ref={page}>
      <UpdateBanner />
      <PortableBanner />
      <RivalBanner />
      <ExitDownBanner />
      <div className="ov-main">
        <Hero />
        <TrafficCard />
      </div>
      <div className="ov-tiles">
        <Gateways />
        <Networks />
        <TopApps />
        <TopDestinations />
        <CaptureTile />
        <ForwardsTile />
        <RecentLogs />
      </div>
    </div>
  );
}
