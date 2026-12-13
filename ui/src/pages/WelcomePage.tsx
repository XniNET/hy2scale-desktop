import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { IconChevronLeft, IconChevronRight, IconRotateCw, Input, Select, Toggle, toast } from '@hy2scale/ui';
import { MembersArt, NodesArt } from '@/components/guide/art';
import i18n from '@/i18n';
import { getShellInfo, shellAction } from '@/api';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import AnimatedLogo from '@/components/brand/AnimatedLogo';
import { setThemePref, themeLabelKey, themePrefs, useTheme, type ThemePref } from '@/theme';

const KEY = 'hy-welcome-done';
// the opening: the logo alone, then the two lines, a pause, then the page
const HOLD_MS = 2100;
const SETTLE_MS = 1100;
const OUT_STEP_MS = 55;
const IN_STEP_MS = 70;
const OUT_MS = 420;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Whether the first-run page has been finished on this device. */
export const welcomeDone = () => localStorage.getItem(KEY) === '1';

/**
 * The first page the app shows, once: an opening with the logo, then the
 * device's name and how the app looks, and Done. Everything here is also
 * in Settings. Opened on purpose (replay), a corner button plays the
 * opening again.
 */
export default function WelcomePage({ onDone, replay }: { onDone: (to?: string) => void; replay?: boolean }) {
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

function Welcome({ onDone }: { onDone: (to?: string) => void }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useConfig();
  const save = useSaveConfig();
  const { pref } = useTheme();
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

  // the first step is the basics; the second offers where to start
  const [step, setStep] = useState<'setup' | 'start'>('setup');
  // which way the last step change went (none before the first one)
  const [dir, setDir] = useState<'fwd' | 'back' | null>(null);
  // leaving a step: its items go one by one (left when going on, right
  // when going back) while the words fade, then the next step comes in
  const [leaving, setLeaving] = useState<'fwd' | 'back' | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  // a step coming in: its items one by one, from the side it comes from
  useLayoutEffect(() => {
    if (!dir || !paneRef.current) return;
    paneRef.current.querySelectorAll<HTMLElement>('.wel-row, .wel-use, .wel-foot')
      .forEach((el, i) => el.style.setProperty('--in-delay', `${i * IN_STEP_MS}ms`));
  }, [step, dir]);
  const go = (to: 'setup' | 'start') => {
    if (leaving) return;
    const way = to === 'start' ? 'fwd' : 'back';
    const items = paneRef.current ? [...paneRef.current.querySelectorAll<HTMLElement>('.wel-row, .wel-use, .wel-foot')] : [];
    if (reduced() || !items.length) { setDir(way); setStep(to); return; }
    items.forEach((el, i) => el.style.setProperty('--out-delay', `${i * OUT_STEP_MS}ms`));
    setLeaving(way);
    window.setTimeout(() => { setLeaving(null); setDir(way); setStep(to); }, (items.length - 1) * OUT_STEP_MS + OUT_MS);
  };

  // done: keep the name, remember the page was seen, and open where asked
  const complete = async (to?: string) => {
    const next = name.trim();
    setBusy(true);
    try {
      if (next && next !== (data?.config.name || '')) await save((c) => { c.name = next; });
      localStorage.setItem(KEY, '1');
      onDone(to);
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  const useCase = (key: string, to: string, art: React.ReactNode) => (
    <button type="button" key={key} className="wel-use" onClick={() => complete(to)} disabled={busy} data-testid={`welcome-use-${key}`}>
      <span className="wel-use-art" aria-hidden="true">{art}</span>
      <span className="wel-use-body">
        <b>{t(`welcome.use.${key}`)}</b>
        <small>{t(`welcome.use.${key}Text`)}</small>
      </span>
      <IconChevronRight size={16} />
    </button>
  );

  const themeCard = (key: ThemePref) => (
    <button type="button" key={key} className={clsx('wel-choice', pref === key && 'on')} onClick={() => setThemePref(key)}
      aria-pressed={pref === key} data-testid={`welcome-theme-${key}`}>
      <ThemeSketch kind={key} />
      <span>{t(themeLabelKey[key])}</span>
    </button>
  );

  return (
    <div className={clsx('wel', `wel-${phase}`)} data-testid="welcome"
      onClick={phase === 'intro' ? settle : undefined}>
      <div className="wel-stage">
        <div className="wel-head">
          <div className="wel-mark"><AnimatedLogo size={150} /></div>
          <div className={clsx('wel-words', dir && 'swap', leaving && 'out')} key={step}>
            <h1 className="wel-title">{t(step === 'setup' ? 'welcome.title' : 'welcome.startTitle')}</h1>
            <p className="wel-text">{t(step === 'setup' ? 'welcome.text' : 'welcome.startText')}</p>
          </div>
        </div>
        <div className="wel-body" ref={bodyRef}>
          <div className="wel-body-in">
          <div className={clsx('wel-pane', dir, leaving && `out-${leaving}`)} key={step} ref={paneRef}>
          {step === 'setup' ? (<>
          <div className="wel-form">
            <label className="wel-row">
              <span className="wel-label">{t('app.deviceName')}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-testid="welcome-name"
                onKeyDown={(e) => { if (e.key === 'Enter') go('start'); }} />
            </label>
            <div className="wel-row inline">
              <span className="wel-label">{t('app.language')}</span>
              <Select className="wel-lang" value={currentLanguage().code} onChange={(e) => i18n.changeLanguage(e.target.value)}
                options={languages.map((l) => ({ value: l.code, label: l.name }))} data-testid="welcome-lang" />
            </div>
            <div className="wel-row">
              <span className="wel-label">{t('app.theme')}</span>
              <div className="wel-choices">{themePrefs.map(themeCard)}</div>
            </div>
            <div className="wel-row inline">
              <span className="wel-label">{t('settings.autostart')}</span>
              <Toggle checked={!!info?.autostart} disabled={!info} onChange={(e) => setAutostart(e.target.checked)}
                aria-label={t('settings.autostart')} data-testid="welcome-autostart" />
            </div>
          </div>
          <div className="wel-foot">
            <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">
              {t('welcome.skip')}
            </button>
            <button type="button" className="wel-btn primary" onClick={() => go('start')} disabled={busy} data-testid="welcome-next">
              <span>{t('welcome.next')}</span><IconChevronRight size={16} />
            </button>
          </div>
          </>) : (<>
          <div className="wel-uses">
            {useCase('members', '/members', <MembersArt />)}
            {useCase('nodes', '/network', <NodesArt />)}
          </div>
          <div className="wel-foot">
            <button type="button" className="wel-btn" onClick={() => go('setup')} disabled={busy} data-testid="welcome-back">
              <IconChevronLeft size={16} /><span>{t('welcome.back')}</span>
            </button>
            <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">
              {busy ? <span className="hy-spinner sm" /> : t('welcome.skip')}
            </button>
          </div>
          </>)}
          </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/** A small window drawn in each theme; following the system is half of each. */
function ThemeSketch({ kind }: { kind: ThemePref }) {
  const win = (c: { bg: string; bar: string; block: string; line: string; accent: string }) => (<>
    <rect x="1" y="1" width="118" height="74" rx="5" fill={c.bg} />
    <rect x="1" y="1" width="118" height="14" rx="5" fill={c.bar} />
    <rect x="1" y="9" width="118" height="6" fill={c.bar} />
    <rect x="44" y="5" width="32" height="6" rx="3" fill={c.accent} />
    <rect x="12" y="24" width="44" height="20" rx="3" fill={c.block} />
    <rect x="64" y="24" width="44" height="20" rx="3" fill={c.block} />
    <rect x="12" y="51" width="96" height="16" rx="3" fill={c.block} />
    <line x1="1" y1="15" x2="119" y2="15" stroke={c.line} />
  </>);
  const light = { bg: '#f3f4f7', bar: '#ffffff', block: '#ffffff', line: '#e2e5eb', accent: '#5b7cfa' };
  const dark = { bg: '#14161b', bar: '#1b1e25', block: '#22262e', line: '#2a2e37', accent: '#6f8cff' };
  return (
    <svg viewBox="0 0 120 76" className="wel-sketch" aria-hidden="true">
      <defs><clipPath id={`wel-half-${kind}`}><path d="M0 0 H76 L44 76 H0 Z" /></clipPath></defs>
      {kind === 'light' ? win(light) : kind === 'dark' ? win(dark) : (<>
        {win(dark)}
        <g clipPath={`url(#wel-half-${kind})`}>{win(light)}</g>
      </>)}
      <rect x="1" y="1" width="118" height="74" rx="5" fill="none" className="ws-edge" />
    </svg>
  );
}
