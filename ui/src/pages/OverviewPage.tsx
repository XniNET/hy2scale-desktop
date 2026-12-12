import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { subscribeFlows, useLive } from '@/store/live';
import { useNavCycle } from '@/store/navCycle';
import Hero from '@/components/overview/Hero';
import QuickTiles from '@/components/overview/QuickTiles';
import TopDestinations from '@/components/overview/TopDestinations';
import TrafficCard from '@/components/overview/TrafficCard';

/**
 * The landing page, a client's home: the power button and mode first,
 * then gateways, client networks and frequent actions, then the traffic.
 */
export default function OverviewPage() {
  // the flows ride the event stream only while a page asks for them
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);
  const { t } = useTranslation();
  const page = useRef<HTMLDivElement>(null);

  // the title-bar button steps through the blocks; a row of side-by-side
  // blocks counts as one
  const blocks = [
    { key: 'hero', sel: '.ov-hero', label: t('overview.connection') },
    { key: 'tiles', sel: '.ov-tiles', label: t('overview.active') },
    { key: 'grid', sel: '.ov-grid', label: t('overview.traffic') },
  ];
  const [current, setCurrent] = useState('hero');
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
    el.scrollIntoView({ behavior: 'smooth', block: k === 'hero' ? 'end' : 'start' });
    el.classList.remove('ov-focus');
    void el.offsetWidth; // restart the flash
    el.classList.add('ov-focus');
    window.setTimeout(() => el.classList.remove('ov-focus'), 900);
  };
  useNavCycle('overview', blocks.map((b) => ({ key: b.key, label: b.label })), current, go);

  return (
    <div className="hy-page ov-page" ref={page}>
      <Hero />
      <QuickTiles />
      <div className="ov-grid">
        <TrafficCard />
        <TopDestinations flows={flows} />
      </div>
    </div>
  );
}
