import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import TabbedPage from '@/components/TabbedPage';
import { useConfig } from '@/hooks/useConfig';
import { useGeneralForm, useNetworkForm, useRelayForm, type DockForm } from '@/components/settings/forms';
import { ActionDock, Button, toast } from '@hy2scale/ui';
import GeneralTab from '@/components/settings/GeneralTab';
import NetworkTab from '@/components/settings/NetworkTab';
import ServiceTab from '@/components/settings/ServiceTab';
import PublicTab from '@/components/settings/PublicTab';
import AboutTab from '@/components/settings/AboutTab';
import { useLayout } from '@/shell/area';
import { ContentActions } from '@/shell/ContentActions';
import { useNavCycle } from '@/store/navCycle';
import { usePageSearch } from '@/store/searchScope';
import { useUnsaved } from '@/hooks/useLeaveGuard';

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
  const relay = useRelayForm();
  // every part's edits are saved, or put back, together from the dock
  const forms: DockForm[] = [general.dock, network.dock, relay.dock];
  const dirty = forms.some((f) => f.dirty);
  const invalid = forms.some((f) => f.dirty && f.invalid);
  const [saving, setSaving] = useState(false);
  const saveAll = async (): Promise<boolean> => {
    if (!dirty || invalid || saving) return false;
    setSaving(true);
    try {
      for (const f of forms) if (f.dirty) await f.save();
      toast.success(t('settings.saved'));
      return true;
    } catch (e) {
      toast.error(String((e as Error).message || e));
      return false;
    } finally {
      setSaving(false);
    }
  };
  const revertAll = () => forms.forEach((f) => f.dirty && f.revert());
  useUnsaved(dirty, { save: invalid ? undefined : saveAll, revert: revertAll });
  const dock = (
    <ActionDock open={dirty || saving} label={t('settings.unsaved')} testId="settings-dock">
      <Button onClick={revertAll} disabled={saving} data-testid="settings-revert">{t('app.revert')}</Button>
      <Button variant="primary" onClick={saveAll} loading={saving} disabled={invalid} data-testid="settings-save">{t('app.save')}</Button>
    </ActionDock>
  );
  // the dock is the client layout's; the console layout saves the sub-page
  // shown, all its parts at once, from the content's bar
  const console_ = useLayout() === 'console';
  const [tab, setTab] = useState('general');
  const tabForms: Record<string, DockForm[]> = { general: [general.dock], network: [network.dock, relay.dock] };
  const shown = tabForms[tab] ?? [];
  const tabDirty = shown.some((f) => f.dirty);
  const tabInvalid = shown.some((f) => f.dirty && f.invalid);
  const saveTab = async () => {
    if (!tabDirty || tabInvalid || saving) return;
    setSaving(true);
    try {
      for (const f of shown) if (f.dirty) await f.save();
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setSaving(false);
    }
  };
  const parts = [
    { key: 'general', label: t('settings.general'), render: () => <GeneralTab form={general} onSave={console_ ? saveTab : saveAll} /> },
    { key: 'network', label: t('settings.network'), render: () => <NetworkTab form={network} relay={relay} /> },
    { key: 'public', label: t('settings.public'), render: () => <PublicTab /> },
    { key: 'service', label: t('settings.service'), render: () => <ServiceTab /> },
    { key: 'about', label: t('settings.about'), render: () => <AboutTab /> },
  ];
  if (console_) return <>
    <TabbedPage title={t('nav.settings')} tabs={parts} onTab={setTab} />
    {shown.length > 0 && (
      <ContentActions>
        <Button size="sm" onClick={() => shown.forEach((f) => f.dirty && f.revert())} disabled={!tabDirty || saving} data-testid="settings-revert">{t('app.revert')}</Button>
        <Button size="sm" variant="primary" onClick={saveTab} loading={saving} disabled={!tabDirty || tabInvalid} data-testid="settings-save">{t('app.save')}</Button>
      </ContentActions>
    )}
  </>;
  return <><FlatSettings parts={parts} />{dock}</>;
}

interface SubHead { id: string; label: string }

function FlatSettings({ parts }: { parts: { key: string; label: string; render: () => React.ReactNode }[] }) {
  const body = useRef<HTMLDivElement>(null);
  const [current, setCurrent] = useState(parts[0].key);
  const [currentSub, setCurrentSub] = useState('');
  // the second level of the contents: each part's section headings (card
  // titles and dividers), read from the page as it is drawn
  const [subs, setSubs] = useState<Record<string, SubHead[]>>({});
  // read with the labels of the moment (they change with the language)
  const partsNow = useRef(parts);
  partsNow.current = parts;
  const seq = useRef(0);
  useLayoutEffect(() => {
    const read = () => {
      const next: Record<string, SubHead[]> = {};
      for (const p of partsNow.current) {
        const section = document.getElementById(`set-${p.key}`);
        if (!section) continue;
        const heads: SubHead[] = [];
        section.querySelectorAll<HTMLElement>('.hy-card-title, .section-divider').forEach((el) => {
          const label = el.textContent?.trim() || '';
          // a section named as its part repeats the part's own title: hidden
          el.closest('.hy-card-header')?.classList.toggle('set-same', label === p.label);
          if (!label || label === p.label) return;
          const target = (el.closest('.hy-card') as HTMLElement | null) && el.classList.contains('hy-card-title') ? el.closest('.hy-card') as HTMLElement : el;
          // a section drawn later must not take an earlier one's id
          target.id ||= `set-${p.key}-${++seq.current}`;
          heads.push({ id: target.id, label });
        });
        next[p.key] = heads;
      }
      setSubs((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    read();
    const mo = new MutationObserver(read);
    if (body.current) mo.observe(body.current, { childList: true, subtree: true, characterData: true });
    return () => mo.disconnect();
  }, [parts.map((p) => `${p.key}:${p.label}`).join()]); // eslint-disable-line react-hooks/exhaustive-deps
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
      const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
      if (atEnd) on = parts[parts.length - 1].key;
      setCurrent(on);
      // within it, the heading last passed (none above its first one)
      let sub = '';
      const heads = document.querySelectorAll<HTMLElement>(`#set-${on} [id^="set-${on}-"]`);
      heads.forEach((h) => { if (h.getBoundingClientRect().top <= top) sub = h.id; });
      if (atEnd && heads.length) sub = heads[heads.length - 1].id;
      setCurrentSub(sub);
    };
    spy();
    scroller.addEventListener('scroll', spy, { passive: true });
    return () => scroller.removeEventListener('scroll', spy);
  }, [parts.map((p) => p.key).join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (k: string, sub?: string) => {
    setCurrent(k);
    setCurrentSub(sub ?? '');
    if (going.current) window.clearTimeout(going.current.timer);
    // released by the scroll stopping (or at once if nothing scrolls)
    going.current = { timer: window.setTimeout(() => { going.current = null; }, 300) };
    document.getElementById(sub ?? `set-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  // the title bar's search finds the parts
  const { t } = useTranslation();
  usePageSearch({
    page: 'settings', label: t('nav.settings'),
    results: (s) => parts.filter((p) => !s || p.label.toLowerCase().includes(s)).map((p) => ({ key: p.key, label: p.label, run: () => go(p.key) })),
  });
  // the title-bar button steps through the parts
  useNavCycle('settings', parts.map((p) => ({ key: p.key, label: p.label })), current, (k) => go(k));
  return (
    <div className="hy-page set-flat" ref={body}>
      <nav className="set-toc" data-testid="settings-toc">
        {parts.map((p) => (
          <div key={p.key} className="set-toc-group">
            <button type="button" className={clsx('set-toc-item', current === p.key && !currentSub && 'on', current === p.key && 'in')}
              onClick={() => go(p.key)}>{p.label}</button>
            {(subs[p.key] || []).map((h) => (
              <button type="button" key={h.id} className={clsx('set-toc-item sub', currentSub === h.id && 'on')}
                onClick={() => go(p.key, h.id)}>{h.label}</button>
            ))}
          </div>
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
