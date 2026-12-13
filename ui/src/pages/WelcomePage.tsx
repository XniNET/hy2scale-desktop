import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { Button, IconRotateCw, Input, SegmentedControl, Toggle, toast } from '@hy2scale/ui';
import i18n from '@/i18n';
import { getShellInfo, shellAction } from '@/api';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import AnimatedLogo from '@/components/brand/AnimatedLogo';
import { setThemePref, themeLabelKey, themePrefs, useTheme } from '@/theme';
import { useLayoutStore } from '@/store/layout';
import type { Layout } from '@/shell/area';

const KEY = 'hy-welcome-done';
// the opening: the logo alone, then the two lines, a pause, then the page
const LOGO = 168;
const HOLD_MS = 2300;
const MOVE_MS = 750;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether the first-run page has been finished on this device. */
export const welcomeDone = () => localStorage.getItem(KEY) === '1';

/**
 * The first page the app shows, once: an opening with the logo, then the
 * device's name and how the app looks, and Done. Everything here is also
 * in Settings. Opened on purpose (replay), a corner button plays the
 * opening again.
 */
export default function WelcomePage({ onDone, replay }: { onDone: () => void; replay?: boolean }) {
  const { t } = useTranslation();
  const [run, setRun] = useState(0);
  return (<>
    <Welcome key={run} onDone={onDone} />
    {replay && (
      <button type="button" className="wel-replay" onClick={() => setRun((n) => n + 1)} data-testid="welcome-replay">
        <IconRotateCw size={14} /><span>{t('welcome.replay')}</span>
      </button>
    )}
  </>);
}

function Welcome({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useConfig();
  const save = useSaveConfig();
  const { pref } = useTheme();
  const { layout, setLayout } = useLayoutStore();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  const [name, setName] = useState('');
  const seeded = useRef(false);
  const [busy, setBusy] = useState(false);
  // intro: the big logo in the middle with the two lines under it;
  // settled: the logo in the corner, the lines at the top, the settings below
  const [phase, setPhase] = useState<'intro' | 'settled'>(() => (reduced() ? 'settled' : 'intro'));
  const rootRef = useRef<HTMLDivElement>(null);
  const logoRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const before = useRef<number | null>(null);

  // during the intro the logo sits over the room kept for it above the lines
  useLayoutEffect(() => {
    if (phase !== 'intro') return;
    const place = () => {
      const root = rootRef.current?.getBoundingClientRect();
      const space = spaceRef.current?.getBoundingClientRect();
      const logo = logoRef.current;
      if (!root || !space || !logo) return;
      logo.style.left = `${space.left - root.left + (space.width - LOGO) / 2}px`;
      logo.style.top = `${space.top - root.top}px`;
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [phase]);

  const settle = () => {
    if (phase !== 'intro') return;
    before.current = headRef.current?.getBoundingClientRect().top ?? null;
    setPhase('settled');
  };
  useEffect(() => {
    if (phase !== 'intro') return;
    const id = window.setTimeout(settle, HOLD_MS);
    return () => window.clearTimeout(id);
  }); // eslint-disable-line react-hooks/exhaustive-deps

  // the lines move from the middle to the top, and the settings come up
  // with them, by the same distance and at the same pace
  useLayoutEffect(() => {
    if (phase !== 'settled' || before.current === null) return;
    const head = headRef.current;
    const body = bodyRef.current;
    const logo = logoRef.current;
    if (!head || !body || !logo) return;
    const dy = before.current - head.getBoundingClientRect().top;
    before.current = null;
    logo.style.left = '';
    logo.style.top = '';
    for (const el of [head, body]) el.style.transition = 'none';
    head.style.transform = `translateY(${dy}px)`;
    body.style.transform = `translateY(${dy + 48}px)`;
    body.style.opacity = '0';
    void head.offsetWidth;
    const ease = `${MOVE_MS}ms cubic-bezier(.65,0,.35,1)`;
    head.style.transition = `transform ${ease}`;
    body.style.transition = `transform ${ease}, opacity ${MOVE_MS}ms ease`;
    head.style.transform = '';
    body.style.transform = '';
    body.style.opacity = '';
  }, [phase]);
  useEffect(() => {
    if (!seeded.current && data) { seeded.current = true; setName(data.config.name || ''); }
  }, [data]);

  const setAutostart = async (enabled: boolean) => {
    try {
      await shellAction('autostart', { enabled });
      await qc.invalidateQueries({ queryKey: ['shell'] });
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };

  const finish = async () => {
    const next = name.trim();
    setBusy(true);
    try {
      if (next && next !== (data?.config.name || '')) await save((c) => { c.name = next; });
      localStorage.setItem(KEY, '1');
      onDone();
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  const layoutCard = (key: Layout, label: string) => (
    <button type="button" className={clsx('wel-layout', layout === key && 'on')} onClick={() => setLayout(key)}
      aria-pressed={layout === key} data-testid={`welcome-layout-${key}`}>
      <LayoutSketch kind={key} />
      <span>{label}</span>
    </button>
  );

  return (
    <div className={clsx('wel', `wel-${phase}`)} ref={rootRef} data-testid="welcome"
      onClick={phase === 'intro' ? settle : undefined}>
      <div className="wel-mark" ref={logoRef} aria-hidden={phase !== 'intro'}><AnimatedLogo size={LOGO} /></div>
      <div className="wel-stage">
        <div className="wel-head" ref={headRef}>
          <div className="wel-mark-space" ref={spaceRef} />
          <h1 className="wel-title">{t('welcome.title')}</h1>
          <p className="wel-text">{t('welcome.text')}</p>
        </div>
        <div className="wel-body" ref={bodyRef}>
          <div className="wel-form">
            <label className="wel-row">
              <span className="wel-label">{t('app.deviceName')}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-testid="welcome-name"
                onKeyDown={(e) => { if (e.key === 'Enter') finish(); }} />
            </label>
            <div className="wel-row inline">
              <span className="wel-label">{t('app.language')}</span>
              <SegmentedControl value={currentLanguage().code} onChange={(k) => i18n.changeLanguage(k)}
                items={languages.map((l) => ({ key: l.code, label: l.name, testId: `welcome-lang-${l.code}` }))} />
            </div>
            <div className="wel-row inline">
              <span className="wel-label">{t('app.theme')}</span>
              <SegmentedControl value={pref} onChange={(k) => setThemePref(k)}
                items={themePrefs.map((p) => ({ key: p, label: t(themeLabelKey[p]), testId: `welcome-theme-${p}` }))} />
            </div>
            <div className="wel-row">
              <span className="wel-label">{t('settings.layout')}</span>
              <div className="wel-layouts">
                {layoutCard('tabs', t('settings.layoutTabs'))}
                {layoutCard('console', t('settings.layoutConsole'))}
              </div>
            </div>
            <div className="wel-row inline">
              <span className="wel-label">{t('settings.autostart')}</span>
              <Toggle checked={!!info?.autostart} disabled={!info} onChange={(e) => setAutostart(e.target.checked)}
                aria-label={t('settings.autostart')} data-testid="welcome-autostart" />
            </div>
          </div>
          <div className="wel-foot">
            <Button variant="primary" onClick={finish} disabled={busy} data-testid="welcome-done">{t('welcome.done')}</Button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A small drawing of each window layout. */
function LayoutSketch({ kind }: { kind: Layout }) {
  return (
    <svg viewBox="0 0 120 76" className="wel-sketch" aria-hidden="true">
      <rect x="1" y="1" width="118" height="74" rx="5" className="ws-frame" />
      {kind === 'tabs' ? (<>
        <line x1="1" y1="15" x2="119" y2="15" className="ws-line" />
        <rect x="44" y="5" width="32" height="6" rx="3" className="ws-accent" />
        <circle cx="36" cy="8" r="2.2" className="ws-dot" /><circle cx="84" cy="8" r="2.2" className="ws-dot" /><circle cx="92" cy="8" r="2.2" className="ws-dot" />
        <rect x="12" y="24" width="44" height="20" rx="3" className="ws-block" />
        <rect x="64" y="24" width="44" height="20" rx="3" className="ws-block" />
        <rect x="12" y="51" width="96" height="16" rx="3" className="ws-block" />
      </>) : (<>
        <line x1="17" y1="1" x2="17" y2="75" className="ws-line" />
        <line x1="47" y1="1" x2="47" y2="75" className="ws-line" />
        <rect x="5" y="7" width="7" height="7" rx="2" className="ws-accent" />
        <circle cx="8.5" cy="24" r="2.2" className="ws-dot" /><circle cx="8.5" cy="33" r="2.2" className="ws-dot" /><circle cx="8.5" cy="42" r="2.2" className="ws-dot" />
        <rect x="22" y="8" width="20" height="5" rx="2" className="ws-block" />
        <rect x="22" y="18" width="20" height="5" rx="2" className="ws-accent soft" />
        <rect x="22" y="28" width="20" height="5" rx="2" className="ws-block" />
        <line x1="47" y1="15" x2="119" y2="15" className="ws-line" />
        <rect x="54" y="24" width="58" height="18" rx="3" className="ws-block" />
        <rect x="54" y="49" width="58" height="18" rx="3" className="ws-block" />
      </>)}
    </svg>
  );
}
