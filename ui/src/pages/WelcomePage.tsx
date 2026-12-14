import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { HoverCard, IconChevronLeft, IconChevronRight, IconRotateCw, Input, Select, Toggle, toast } from '@hy2scale/ui';
import { InstallArt, MembersArt, NodesArt, PortableArt, ServiceArt } from '@/components/guide/art';
import i18n from '@/i18n';
import { getShellInfo, shellAction, type ShellInfo } from '@/api';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import AnimatedLogo from '@/components/brand/AnimatedLogo';
import { showServiceError } from '@/components/ServiceError';
import { useLive } from '@/store/live';
import { markSeen, notesOf } from '@/releases';
import { setThemePref, themeLabelKey, themePrefs, useTheme, type ThemePref } from '@/theme';

const KEY = 'hy-welcome-done';
// the opening: the logo alone, then the two lines, a pause, then the page
const HOLD_MS = 2100;
const SETTLE_MS = 1100;
const OUT_STEP_MS = 55;
const IN_STEP_MS = 70;
const OUT_MS = 420;
// a demo's stand-in for a UAC prompt or a password, and the service starting
const DEMO_ACTION_MS = 1600;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Whether the first-run page has been finished on this device: set once
 * the user reaches the main page through it.
 */
export const welcomeDone = () => localStorage.getItem(KEY) === '1';

/** Demo only (the dev harness): the overview shows the portable banner. */
export const DEMO_PORTABLE = 'hy-demo-portable';

type Step = 'run' | 'service' | 'setup' | 'start' | 'notes';
export type Scenario = 'winPortable' | 'winInstalled' | 'mac' | 'update';
const SCENARIOS: Scenario[] = ['winPortable', 'winInstalled', 'mac', 'update'];

/** What the steps depend on. */
interface Env {
  os: string;
  /** the installed app (Windows), not a portable copy */
  installed: boolean;
  /** a daemon answers, or will once started (an installed service) */
  service: boolean;
}

function stepsFor(env: Env, entry?: string, notes?: boolean): Step[] {
  if (entry === 'run') return ['run'];
  if (notes) return ['notes'];
  const first: Step[] = env.service ? [] : env.os === 'windows' ? ['run'] : ['service'];
  return [...first, 'setup', 'start'];
}

const demoEnv: Record<Scenario, Env> = {
  winPortable: { os: 'windows', installed: false, service: false },
  winInstalled: { os: 'windows', installed: true, service: true },
  mac: { os: 'darwin', installed: false, service: false },
  update: { os: 'windows', installed: true, service: true },
};

/**
 * The welcome page. First run: the way to run (Windows) or the service
 * (macOS), then the basics and where to start. After an update: what
 * changed. From the portable banner (entry=run): the way to run alone.
 * Opened on purpose (replay), a corner button plays it again; in the dev
 * harness it offers the scenarios of every platform.
 */
export default function WelcomePage({ onDone, replay, entry, notes }: {
  onDone: (to?: string) => void; replay?: boolean; entry?: string; notes?: boolean;
}) {
  const { t } = useTranslation();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  const [run, setRun] = useState(0);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  const play = (s: Scenario | null) => { setScenario(s); setRun((n) => n + 1); };
  const replayButton = (
    <button type="button" className="wel-replay" onClick={() => play(scenario)} data-testid="welcome-replay">
      <IconRotateCw size={14} /><span>{t('welcome.replay')}</span>
    </button>
  );
  return (<>
    <Welcome key={run} info={info} onDone={onDone} entry={entry} notes={notes}
      demo={scenario ?? (entry === 'run' && info?.dev && sessionStorage.getItem(DEMO_PORTABLE) ? 'winPortable' : null)} />
    {replay && (info?.dev ? (
      <HoverCard className="wel-scenes" side="top" content={(
        <div className="wel-scene-list">
          {SCENARIOS.map((s) => (
            <button type="button" key={s} className={clsx('wel-scene', scenario === s && 'on')} onClick={() => play(s)}
              data-testid={`welcome-scene-${s}`}>
              {t(`welcome.scene.${s}`)}
            </button>
          ))}
        </div>
      )}>{replayButton}</HoverCard>
    ) : replayButton)}
  </>);
}

function Welcome({ info, onDone, entry, notes, demo }: {
  info?: ShellInfo; onDone: (to?: string) => void; entry?: string; notes?: boolean; demo: Scenario | null;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useConfig();
  const save = useSaveConfig();
  const { pref } = useTheme();
  const live = useLive((s) => s.connected);
  const [name, setName] = useState('');
  const seeded = useRef(false);
  const [busy, setBusy] = useState(false);
  // the steps are fixed when the page opens (a service coming up on the
  // way does not change them)
  const [steps] = useState<Step[]>(() => {
    if (demo) return stepsFor(demoEnv[demo], entry, demo === 'update');
    const env: Env = {
      os: info?.os ?? '', installed: !!info?.installed,
      service: live || !!info?.service.installed || !!info?.service.portable,
    };
    return stepsFor(env, entry, notes);
  });
  const env = demo ? demoEnv[demo] : { os: info?.os ?? '', installed: !!info?.installed };
  // intro: a big logo and big lines alone in the middle; settling: they
  // shrink and rise together while the settings open up under them;
  // settled: the plain page. Notes and the banner's entry skip the intro.
  const [phase, setPhase] = useState<'intro' | 'settling' | 'settled'>(() =>
    (reduced() || steps[0] === 'notes' || steps[0] === 'run' && entry ? 'settled' : 'intro'));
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
    if (demo) return;
    try {
      await shellAction('autostart', { enabled });
      await qc.invalidateQueries({ queryKey: ['shell'] });
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };

  const [at, setAt] = useState(0);
  const step = steps[at];
  // which way the last step change went (none before the first one)
  const [dir, setDir] = useState<'fwd' | 'back' | null>(null);
  // leaving a step: its items go one by one (left when going on, right
  // when going back) while the words fade, then the next step comes in
  const [leaving, setLeaving] = useState<'fwd' | 'back' | null>(null);
  const paneRef = useRef<HTMLDivElement>(null);
  // a step coming in: its items one by one, from the side it comes from
  useLayoutEffect(() => {
    if (!dir || !paneRef.current) return;
    paneRef.current.querySelectorAll<HTMLElement>('.wel-row, .wel-use, .wel-foot, .wel-note')
      .forEach((el, i) => el.style.setProperty('--in-delay', `${i * IN_STEP_MS}ms`));
  }, [at, dir]);
  const go = (to: number) => {
    if (leaving || to === at) return;
    const way = to > at ? 'fwd' : 'back';
    const items = paneRef.current ? [...paneRef.current.querySelectorAll<HTMLElement>('.wel-row, .wel-use, .wel-foot, .wel-note')] : [];
    if (reduced() || !items.length) { setDir(way); setAt(to); return; }
    items.forEach((el, i) => el.style.setProperty('--out-delay', `${i * OUT_STEP_MS}ms`));
    setLeaving(way);
    window.setTimeout(() => { setLeaving(null); setDir(way); setAt(to); }, (items.length - 1) * OUT_STEP_MS + OUT_MS);
  };
  const next = () => (at + 1 < steps.length ? go(at + 1) : complete());

  // done: keep the name, remember the page was seen, and open where asked
  const complete = async (to?: string) => {
    if (demo) {
      onDone(to);
      return;
    }
    const want = name.trim();
    setBusy(true);
    try {
      if (steps.includes('setup') && want && want !== (data?.config.name || '')) await save((c) => { c.name = want; });
      localStorage.setItem(KEY, '1');
      markSeen(info?.version ?? '');
      onDone(to);
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  // the service: installed, or (Windows) run for this run of the app; the
  // page goes on once the daemon answers
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (waiting && live && !demo) { setWaiting(false); next(); }
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (action: 'install-app' | 'run-portable' | 'install-service') => {
    setBusy(true);
    try {
      if (demo) {
        await new Promise((r) => setTimeout(r, DEMO_ACTION_MS));
        if (demo === 'winPortable') {
          if (action === 'run-portable') sessionStorage.setItem(DEMO_PORTABLE, '1');
          else sessionStorage.removeItem(DEMO_PORTABLE);
        }
        next();
        return;
      }
      await shellAction(action);
      // install-app: the installed app opens in place of this one
      if (action === 'install-app') return;
      if (steps.length === 1) { complete(); return; }
      if (live) next(); else setWaiting(true);
    } catch (e) {
      showServiceError(e);
    } finally {
      setBusy(false);
    }
  };
  const card = (key: string, art: React.ReactNode, onClick: () => void, label: string, text: string) => (
    <button type="button" key={key} className="wel-use" onClick={onClick} disabled={busy || waiting} data-testid={`welcome-use-${key}`}>
      <span className="wel-use-art" aria-hidden="true">{art}</span>
      <span className="wel-use-body">
        <b>{label}</b>
        <small>{text}</small>
      </span>
      {busy || waiting ? <span className="hy-spinner sm" /> : <IconChevronRight size={16} />}
    </button>
  );
  const useCase = (key: string, to: string, art: React.ReactNode) =>
    card(key, art, () => complete(to), t(`welcome.use.${key}`), t(`welcome.use.${key}Text`));

  const themeCard = (key: ThemePref) => (
    <button type="button" key={key} className={clsx('wel-choice', pref === key && 'on')} onClick={() => setThemePref(key)}
      aria-pressed={pref === key} data-testid={`welcome-theme-${key}`}>
      <ThemeSketch kind={key} />
      <span>{t(themeLabelKey[key])}</span>
    </button>
  );

  // a portable copy on Windows does not start with the system
  const autostart = !(env.os === 'windows' && !env.installed);
  const release = notesOf(info?.version ?? '', !!demo);
  const lang = (currentLanguage().code as 'en' | 'zh' | 'ko');
  const words: Record<Step, [string, string]> = {
    run: [t('welcome.runTitle'), t('welcome.runText')],
    service: [t('welcome.serviceTitle'), t('welcome.serviceText')],
    setup: [t('welcome.title'), t('welcome.text')],
    start: [t('welcome.startTitle'), t('welcome.startText')],
    notes: [t('welcome.notesTitle', { version: release.version }), t('welcome.notesText')],
  };
  const back = at > 0 && steps[at - 1] !== 'run' && steps[at - 1] !== 'service' ? (
    <button type="button" className="wel-btn" onClick={() => go(at - 1)} disabled={busy} data-testid="welcome-back">
      <IconChevronLeft size={16} /><span>{t('welcome.back')}</span>
    </button>
  ) : null;

  return (
    <div className={clsx('wel', `wel-${phase}`)} data-testid="welcome" data-step={step}
      onClick={phase === 'intro' ? settle : undefined}>
      <div className="wel-stage">
        <div className="wel-head">
          <div className="wel-mark"><AnimatedLogo size={150} /></div>
          <div className={clsx('wel-words', dir && 'swap', leaving && 'out')} key={step}>
            <h1 className="wel-title">{words[step][0]}</h1>
            <p className="wel-text">{words[step][1]}</p>
          </div>
        </div>
        <div className="wel-body" ref={bodyRef}>
          <div className="wel-body-in">
          <div className={clsx('wel-pane', dir, leaving && `out-${leaving}`)} key={step} ref={paneRef}>
          {step === 'run' && (<>
          <div className="wel-uses">
            {card('install', <InstallArt />, () => act('install-app'), t('welcome.run.install'), t('welcome.run.installText'))}
            {/* from the banner it already runs so: only installing is new */}
            {entry !== 'run' && card('portable', <PortableArt />, () => act('run-portable'), t('welcome.run.portable'), t('welcome.run.portableText'))}
          </div>
          {entry === 'run' && (
            <div className="wel-foot">
              <button type="button" className="wel-btn" onClick={() => onDone()} disabled={busy} data-testid="welcome-cancel">
                {t('welcome.later')}
              </button>
            </div>
          )}
          </>)}
          {step === 'service' && (<>
          <div className="wel-uses">
            {card('service', <ServiceArt />, () => act('install-service'), t('welcome.service.install'), t('welcome.service.installText'))}
          </div>
          </>)}
          {step === 'setup' && (<>
          <div className="wel-form">
            <label className="wel-row">
              <span className="wel-label">{t('app.deviceName')}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-testid="welcome-name"
                onKeyDown={(e) => { if (e.key === 'Enter') next(); }} />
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
            {autostart && (
              <div className="wel-row inline">
                <span className="wel-label">{t('settings.autostart')}</span>
                <Toggle checked={!!info?.autostart} disabled={!info} onChange={(e) => setAutostart(e.target.checked)}
                  aria-label={t('settings.autostart')} data-testid="welcome-autostart" />
              </div>
            )}
          </div>
          <div className="wel-foot">
            {back}
            <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">
              {t('welcome.skip')}
            </button>
            <button type="button" className="wel-btn primary" onClick={next} disabled={busy} data-testid="welcome-next">
              <span>{t('welcome.next')}</span><IconChevronRight size={16} />
            </button>
          </div>
          </>)}
          {step === 'start' && (<>
          <div className="wel-uses">
            {useCase('members', '/members', <MembersArt />)}
            {useCase('nodes', '/network', <NodesArt />)}
          </div>
          <div className="wel-foot">
            {back}
            <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">
              {busy ? <span className="hy-spinner sm" /> : t('welcome.skip')}
            </button>
          </div>
          </>)}
          {step === 'notes' && (<>
          <ul className="wel-notes">
            {(release.notes?.[lang] ?? [t('welcome.notesNone')]).map((n) => <li key={n} className="wel-note">{n}</li>)}
          </ul>
          <div className="wel-foot">
            <button type="button" className="wel-btn primary" onClick={() => complete()} disabled={busy} data-testid="welcome-done">
              {t('welcome.done')}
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
