import { useEffect, useRef, useState } from 'react';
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
const HOLD_MS = 2400;
const SETTLE_MS = 1100;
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
  // intro: a big logo and big lines alone in the middle; settling: they
  // shrink and rise together while the settings open up under them;
  // settled: the plain page
  const [phase, setPhase] = useState<'intro' | 'settling' | 'settled'>(() => (reduced() ? 'settled' : 'intro'));
  const bodyRef = useRef<HTMLDivElement>(null);
  const settle = () => {
    if (phase !== 'intro') return;
    // the settings open to their own height (measured while folded)
    const body = bodyRef.current;
    if (body) body.style.setProperty('--wel-body-h', `${body.scrollHeight}px`);
    setPhase('settling');
  };
  useEffect(() => {
    if (phase === 'intro') {
      const id = window.setTimeout(settle, HOLD_MS);
      return () => window.clearTimeout(id);
    }
    if (phase === 'settling') {
      const id = window.setTimeout(() => setPhase('settled'), SETTLE_MS);
      return () => window.clearTimeout(id);
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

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
    <div className={clsx('wel', `wel-${phase}`)} data-testid="welcome"
      onClick={phase === 'intro' ? settle : undefined}>
      <div className="wel-stage">
        <div className="wel-head">
          <div className="wel-mark"><AnimatedLogo size={150} /></div>
          <h1 className="wel-title">{t('welcome.title')}</h1>
          <p className="wel-text">{t('welcome.text')}</p>
        </div>
        <div className="wel-body" ref={bodyRef}>
          <div className="wel-body-in">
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
