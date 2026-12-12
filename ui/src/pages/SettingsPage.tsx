import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import TabbedPage from '@/components/TabbedPage';
import { useConfig } from '@/hooks/useConfig';
import { useGeneralForm, useNetworkForm } from '@/components/settings/forms';
import GeneralTab from '@/components/settings/GeneralTab';
import NetworkTab from '@/components/settings/NetworkTab';
import ServiceTab from '@/components/settings/ServiceTab';
import PublicTab from '@/components/settings/PublicTab';
import AboutTab from '@/components/settings/AboutTab';
import { useLayout } from '@/shell/area';
import { useNavCycle } from '@/store/navCycle';
import { usePageSearch } from '@/store/searchScope';

/**
 * Settings. Client layout: every part on one page, with a contents list
 * on the left. Console layout: the parts are the area panel's items.
 */
export default function SettingsPage() {
  const { t } = useTranslation();
  const q = useConfig();
  // form state lives here so a switch between parts keeps unsaved edits
  const general = useGeneralForm(q);
  const network = useNetworkForm(q);
  const parts = [
    { key: 'general', label: t('settings.general'), render: () => <GeneralTab form={general} /> },
    { key: 'network', label: t('settings.network'), render: () => <NetworkTab form={network} /> },
    { key: 'public', label: t('settings.public'), render: () => <PublicTab /> },
    { key: 'service', label: t('settings.service'), render: () => <ServiceTab /> },
    { key: 'about', label: t('settings.about'), render: () => <AboutTab /> },
  ];
  if (useLayout() === 'console') return <TabbedPage title={t('nav.settings')} tabs={parts} />;
  return <FlatSettings parts={parts} />;
}

function FlatSettings({ parts }: { parts: { key: string; label: string; render: () => React.ReactNode }[] }) {
  const body = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(parts[0].key);
  // while a picked part is being scrolled to, the parts passed on the way
  // do not take the focus; it is checked again once the scrolling stops
  const going = useRef<{ timer?: number } | null>(null);
  // the part whose heading last passed the top of the scroller is current
  useEffect(() => {
    const scroller = body.current?.closest<HTMLElement>('.win-content');
    if (!scroller) return;
    const spy = () => {
      if (going.current) {
        window.clearTimeout(going.current.timer);
        going.current.timer = window.setTimeout(() => { going.current = null; spy(); }, 150);
        return;
      }
      const top = scroller.getBoundingClientRect().top + 80;
      let on = parts[0].key;
      for (const p of parts) {
        const el = document.getElementById(`set-${p.key}`);
        if (el && el.getBoundingClientRect().top <= top) on = p.key;
      }
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) on = parts[parts.length - 1].key;
      setCurrent(on);
    };
    spy();
    scroller.addEventListener('scroll', spy, { passive: true });
    return () => scroller.removeEventListener('scroll', spy);
  }, [parts.map((p) => p.key).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (k: string) => {
    setCurrent(k);
    if (going.current) window.clearTimeout(going.current.timer);
    // released by the scroll stopping (or at once if nothing scrolls)
    going.current = { timer: window.setTimeout(() => { going.current = null; }, 300) };
    document.getElementById(`set-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // the title bar's search finds the parts
  const { t } = useTranslation();
  usePageSearch({
    page: 'settings', label: t('nav.settings'),
    results: (s) => parts.filter((p) => !s || p.label.toLowerCase().includes(s)).map((p) => ({ key: p.key, label: p.label, run: () => go(p.key) })),
  });
  // the title-bar button steps through the parts
  useNavCycle('settings', parts.map((p) => ({ key: p.key, label: p.label })), current, go);
  return (
    <div className="hy-page set-flat" ref={body}>
      <nav className="set-toc" data-testid="settings-toc">
        {parts.map((p) => (
          <button type="button" key={p.key} className={clsx('set-toc-item', current === p.key && 'on')} onClick={() => go(p.key)}>{p.label}</button>
        ))}
      </nav>
      <div className="set-body">
        {parts.map((p) => (
          <section key={p.key} id={`set-${p.key}`} className="set-part">
            <h2 className="set-part-title">{p.label}</h2>
            {p.render()}
          </section>
        ))}
      </div>
    </div>
  );
}
