import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { HoverCard, HoverTip, IconChevronLeft, IconChevronRight, IconRotateCw, Input, Select, Toggle, toast } from '@hy2scale/ui';
import { MembersArt, NodesArt } from '@/components/guide/art';
import i18n from '@/i18n';
import { getShellInfo, shellAction, type ShellInfo } from '@/api';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import AnimatedLogo from '@/components/brand/AnimatedLogo';
import { showServiceError } from '@/components/ServiceError';
import { useLive } from '@/store/live';
import { markSeen, notesOf, type Lang } from '@/releases';
import ClientScrollbar from '@/shell/ClientScrollbar';
import InstallButton from '@/components/InstallButton';
import { setThemePref, themeLabelKey, themePrefs, useTheme, type ThemePref } from '@/theme';
import { reducedMotion, setReduceMotion, useMotion } from '@/motion';

const KEY = 'hy-welcome-done';
// the opening: the logo alone, then the two lines, a pause, then the page
const HOLD_MS = 2100;
const SETTLE_MS = 1100;
const OUT_STEP_MS = 55;
const IN_STEP_MS = 70;
const OUT_MS = 420;
const HEAD_MS = 700;
// the notes hold longer, for the line with the counts to be read; it
// gives way SWAP_MS before the content comes
const NOTES_HOLD_MS = 3200;
const SWAP_MS = 450;
// a demo's stand-in for a UAC prompt or a password, and the service starting
const DEMO_ACTION_MS = 1600;
const reduced = reducedMotion;

/** A demo's install: the steps a real one reports, at a readable pace. */
async function demoInstall(withApp: boolean) {
  const steps = ['auth', 'prepare', 'copy', 'register', 'start', ...(withApp ? ['app'] : [])];
  for (const [i, step] of steps.entries()) {
    useLive.setState((s) => ({ install: { steps: i === 0 ? [step] : [...(s.install?.steps ?? []), step], end: null } }));
    await new Promise((r) => setTimeout(r, step === 'auth' ? 1400 : step === 'start' ? 1300 : 700));
  }
  useLive.setState((s) => ({ install: { steps: s.install?.steps ?? [], end: 'done' } }));
  await new Promise((r) => setTimeout(r, 500));
}

/**
 * Whether the first-run page has been finished on this device: set once
 * the user reaches the main page through it.
 */
export const welcomeDone = () => localStorage.getItem(KEY) === '1';

/** Demo only (the dev harness): the overview shows the portable banner. */
export const DEMO_PORTABLE = 'hy-demo-portable';

type Step = 'basics' | 'device' | 'start' | 'notes';
export type Scenario = 'winPortable' | 'winInstalled' | 'mac' | 'update' | 'upgrade';
const SCENARIOS: Scenario[] = ['winPortable', 'winInstalled', 'mac', 'update', 'upgrade'];

/** What the steps depend on. */
interface Env {
  os: string;
  /** the installed app (Windows), not a portable copy */
  installed: boolean;
  /** a daemon answers, or will once started (an installed service) */
  service: boolean;
}

/**
 * The first page is the same everywhere (language, theme); only its
 * buttons differ, by what the device still needs: the way to run
 * (Windows), the service (macOS), or nothing. The device's name waits for
 * the service (it is kept there).
 */
function stepsFor(entry?: string, notes?: boolean): Step[] {
  if (entry === 'run' || entry === 'service') return ['basics'];
  if (notes) return ['notes'];
  return ['basics', 'device', 'start'];
}

const demoEnv: Record<Scenario, Env> = {
  winPortable: { os: 'windows', installed: false, service: false },
  winInstalled: { os: 'windows', installed: true, service: true },
  mac: { os: 'darwin', installed: false, service: false },
  update: { os: 'windows', installed: true, service: true },
  upgrade: { os: 'windows', installed: false, service: true },
};

/**
 * The welcome page. First run: the basics (language, theme), whose
 * buttons start the way to run (Windows) or the service (macOS) where
 * needed; then the device's name and where to start. After an update:
 * what changed. From the portable banner (entry=run): the basics with
 * Install.
 * Opened on purpose (replay), a corner button plays it again; in the dev
 * harness it offers the scenarios of every platform.
 */
export default function WelcomePage({ onDone, replay, entry, notes, upgrade }: {
  onDone: (to?: string) => void; replay?: boolean; entry?: string; notes?: boolean;
  /** a newer copy took over from the running installed app: offer to upgrade it */
  upgrade?: boolean;
}) {
  const { t } = useTranslation();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  const [run, setRun] = useState(0);
  const [scenario, setScenario] = useState<Scenario | null>(null);
  // a long list (the notes) scrolls with the client's floating bar
  const root = useRef<HTMLDivElement>(null);
  const play = (s: Scenario | null) => { setScenario(s); setRun((n) => n + 1); };
  const replayButton = (
    <button type="button" className="wel-replay" onClick={() => play(scenario)} data-testid="welcome-replay">
      <IconRotateCw size={14} /><span>{t('welcome.replay')}</span>
    </button>
  );
  return (<>
    <div className="wel-root" ref={root}>
      <Welcome key={run} info={info} onDone={onDone} entry={entry} notes={notes} upgrade={upgrade}
        demo={scenario ?? (entry === 'run' && info?.dev && sessionStorage.getItem(DEMO_PORTABLE) ? 'winPortable' : null)} />
    </div>
    <ClientScrollbar content={root} panes=".wel-notes-scroll" />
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

function Welcome({ info, onDone, entry, notes, upgrade: upgradeProp, demo }: {
  info?: ShellInfo; onDone: (to?: string) => void; entry?: string; notes?: boolean; upgrade?: boolean; demo: Scenario | null;
}) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useConfig();
  const save = useSaveConfig();
  const { pref } = useTheme();
  const motion = useMotion();
  const live = useLive((s) => s.connected);
  const [name, setName] = useState('');
  const seeded = useRef(false);
  const [busy, setBusy] = useState(false);
  const upgrade = demo ? demo === 'upgrade' : !!upgradeProp;
  const [steps] = useState<Step[]>(() => stepsFor(entry, demo ? demo === 'update' || demo === 'upgrade' : notes || upgrade));
  const env: Env = demo ? demoEnv[demo] : {
    os: info?.os ?? '', installed: !!info?.installed,
    service: !!info?.service.installed || !!info?.service.portable,
  };
  // the service is there (a demo's simulated one once "started")
  const [demoReady, setDemoReady] = useState(false);
  const ready = demo ? env.service || demoReady : env.service || live;
  // intro: a big logo and big lines alone in the middle; settling: they
  // shrink and rise together while the settings open up under them;
  // settled: the plain page. The banner's entry skips the intro.
  const [phase, setPhase] = useState<'intro' | 'settling' | 'settled'>(() =>
    (reduced() || entry === 'run' || entry === 'service' ? 'settled' : 'intro'));
  const bodyRef = useRef<HTMLDivElement>(null);
  const settle = () => {
    if (phase !== 'intro') return;
    // the settings open to their own height (measured while folded)
    const body = bodyRef.current;
    if (body) body.style.setProperty('--wel-body-h', `${body.scrollHeight}px`);
    setPhase('settling');
  };
  // the notes open with what the version brings in numbers; just before
  // the content comes, that line crossfades to "what changed"
  const [swapped, setSwapped] = useState(steps[0] !== 'notes');
  useEffect(() => {
    if (swapped) return;
    if (phase !== 'intro') { setSwapped(true); return; }
    const id = window.setTimeout(() => setSwapped(true), NOTES_HOLD_MS - SWAP_MS);
    return () => window.clearTimeout(id);
  }, [phase, swapped]);
  // timed from the phase's start: other renders on the way do not restart it
  useEffect(() => {
    if (phase === 'intro') {
      const id = window.setTimeout(settle, steps[0] === 'notes' ? NOTES_HOLD_MS : HOLD_MS);
      return () => window.clearTimeout(id);
    }
    if (phase === 'settling') {
      const id = window.setTimeout(() => setPhase('settled'), SETTLE_MS);
      return () => window.clearTimeout(id);
    }
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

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
  const ITEMS = '.wel-row, .wel-use, .wel-foot, .wel-note';
  // a step coming in: its items one by one, from the side it comes from
  useLayoutEffect(() => {
    if (!dir || !paneRef.current) return;
    paneRef.current.querySelectorAll<HTMLElement>(ITEMS).forEach((el, i) => el.style.setProperty('--in-delay', `${i * IN_STEP_MS}ms`));
  }, [at, dir]);
  // the logo and the words glide to where the next step puts them (the
  // page is centred, so a taller or shorter step moves them)
  const headRef = useRef<HTMLDivElement>(null);
  const headFrom = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = headRef.current;
    const from = headFrom.current;
    headFrom.current = null;
    if (!el || from === null || reduced()) return;
    const dy = from - el.getBoundingClientRect().top;
    if (Math.abs(dy) > 0.5) {
      el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: HEAD_MS, easing: 'cubic-bezier(.22,1,.36,1)' });
    }
  }, [at]);
  const go = (to: number) => {
    if (leaving || to === at) return;
    const way = to > at ? 'fwd' : 'back';
    const items = paneRef.current ? [...paneRef.current.querySelectorAll<HTMLElement>(ITEMS)] : [];
    const move = () => {
      headFrom.current = headRef.current?.getBoundingClientRect().top ?? null;
      setDir(way);
      setAt(to);
    };
    if (reduced() || !items.length) { move(); return; }
    items.forEach((el, i) => el.style.setProperty('--out-delay', `${i * OUT_STEP_MS}ms`));
    setLeaving(way);
    window.setTimeout(() => { setLeaving(null); move(); }, (items.length - 1) * OUT_STEP_MS + OUT_MS);
  };
  const next = () => (at + 1 < steps.length ? go(at + 1) : complete());

  // done: keep the name, remember the page was seen, and open where asked
  const complete = async (to?: string) => {
    if (demo) { onDone(to); return; }
    const want = name.trim();
    setBusy(true);
    try {
      if (steps.includes('device') && want && want !== (data?.config.name || '')) await save((c) => { c.name = want; });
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
  // doing: the action under way (its button spins); waiting: a service
  // was started and the page goes on once it answers. Installing the app
  // does not wait: the installed app opens in place of this one.
  const [doing, setDoing] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    if (waiting && live && !demo) { setWaiting(false); setDoing(null); next(); }
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const act = async (action: 'install-app' | 'run-portable' | 'install-service') => {
    setBusy(true);
    setDoing(action);
    try {
      if (demo) {
        if (action === 'run-portable') await new Promise((r) => setTimeout(r, DEMO_ACTION_MS));
        else await demoInstall(action === 'install-app');
        if (action === 'run-portable') sessionStorage.setItem(DEMO_PORTABLE, '1');
        if (action === 'install-app') sessionStorage.removeItem(DEMO_PORTABLE);
        setDoing(null);
        setDemoReady(true);
        if (steps.length === 1) onDone(); else next();
        return;
      }
      await shellAction(action);
      if (action === 'install-app') return;
      if (live) { setDoing(null); next(); } else setWaiting(true);
    } catch (e) {
      setDoing(null);
      showServiceError(e);
    } finally {
      setBusy(false);
    }
  };

  // the notes scroll when long; an edge with more beyond it fades (as in
  // the dialogs)
  const notesRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    const edges = () => {
      const more = el.scrollHeight - el.clientHeight > 1;
      el.toggleAttribute('data-more-above', more && el.scrollTop > 1);
      el.toggleAttribute('data-more-below', more && el.scrollTop + el.clientHeight < el.scrollHeight - 1);
    };
    edges();
    el.addEventListener('scroll', edges, { passive: true });
    const ro = new ResizeObserver(edges);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => { el.removeEventListener('scroll', edges); ro.disconnect(); };
  }, [step]);

  // the upgrade: the notes seen here count (the installed app does not
  // show them again); later: the installed app opens again
  const upgradeNow = () => {
    if (!demo) markSeen(info?.version ?? '');
    void act('install-app');
  };
  // an update the client downloaded: "restart to update" was the question,
  // so it installs at once (declined at the system's prompt, the buttons
  // stay); the installed app shows the notes after
  const applied = useRef(false);
  useEffect(() => {
    if (!upgrade || demo || !info?.apply || applied.current) return;
    applied.current = true;
    void act('install-app');
  }); // eslint-disable-line react-hooks/exhaustive-deps
  // the running service is older than the app: the notes' main button brings
  // it up to date (closing the page alone would leave the old one running)
  const oldService = !demo && !upgrade && !!info?.service.outdated;
  const updateService = async () => {
    setBusy(true);
    setDoing('update-service');
    try {
      await shellAction('update-service');
      toast.success(t('service.updated'));
      await qc.invalidateQueries({ queryKey: ['shell'] });
      await complete();
    } catch (e) {
      showServiceError(e);
    } finally {
      setDoing(null);
      setBusy(false);
    }
  };
  const keep = async () => {
    if (demo) { onDone(); return; }
    setBusy(true);
    try {
      await shellAction('keep-installed');
    } catch (e) {
      showServiceError(e);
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

  // a portable copy on Windows does not start with the system
  const portable = env.os === 'windows' && !env.installed;
  const release = notesOf(info?.version ?? '', !!demo);
  const lang = currentLanguage().code as Lang;
  const words: Record<Step, [string, string]> = {
    basics: [t('welcome.title'), t('welcome.text')],
    device: [t('welcome.deviceTitle'), t('welcome.deviceText')],
    start: [t('welcome.startTitle'), t('welcome.startText')],
    notes: [t(upgrade ? 'welcome.upgradeTitle' : 'welcome.notesTitle', { version: release.version }), t('welcome.notesText')],
  };
  const added = release.notes?.filter((n) => n.kind === 'new').length ?? 0;
  const fixed = release.notes?.filter((n) => n.kind === 'fix').length ?? 0;
  const counts = [
    added ? t('welcome.notesAdded', { count: added }) : '',
    fixed ? t('welcome.notesFixed', { count: fixed }) : '',
  ].filter(Boolean).join(t('welcome.notesJoin'));
  // the two lines share one place; the counts give way to "what changed"
  const subtitle = step === 'notes' && counts ? (
    <span className={clsx('wel-swap', swapped && 'on')}>
      <span className="wel-swap-a">{counts}</span>
      <span className="wel-swap-b" aria-hidden={!swapped}>{words.notes[1]}</span>
    </span>
  ) : words[step][1];
  const spin = (action: string, label: React.ReactNode) => (doing === action ? <span className="hy-spinner sm" /> : label);
  const back = (
    <button type="button" className="wel-btn" onClick={() => go(at - 1)} disabled={busy} data-testid="welcome-back">
      <IconChevronLeft size={16} /><span>{t('welcome.back')}</span>
    </button>
  );
  // installing shows its progress in the button (InstallButton)
  const installApp = (
    <InstallButton className="wel-btn primary" running={doing === 'install-app'} withApp onClick={() => act('install-app')} disabled={busy}
      testId="welcome-install" tip={t('welcome.run.installText')}>
      {t('welcome.run.install')}
    </InstallButton>
  );
  // the first page's buttons: what the device still needs
  const basicsFoot = entry === 'run' ? (<>
    <button type="button" className="wel-btn" onClick={() => onDone()} disabled={busy} data-testid="welcome-cancel">{t('welcome.later')}</button>
    {installApp}
  </>) : !ready && env.os === 'windows' ? (<>
    <HoverTip label={t('welcome.run.portableText')} side="top">
      <button type="button" className="wel-btn" onClick={() => act('run-portable')} disabled={busy} data-testid="welcome-portable">
        {spin('run-portable', t('welcome.run.portable'))}
      </button>
    </HoverTip>
    {installApp}
  </>) : !ready ? (
    <InstallButton className="wel-btn primary" running={doing === 'install-service'} onClick={() => act('install-service')} disabled={busy}
      testId="welcome-service" tip={t('welcome.service.installText')}>
      {t('welcome.service.install')}
    </InstallButton>
  ) : (<>
    <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">{t('welcome.skip')}</button>
    <button type="button" className="wel-btn primary" onClick={next} disabled={busy} data-testid="welcome-next">
      <span>{t('welcome.next')}</span><IconChevronRight size={16} />
    </button>
  </>);

  return (
    <div className={clsx('wel', `wel-${phase}`)} data-testid="welcome" data-step={step}
      onClick={phase === 'intro' ? settle : undefined}>
      <div className="wel-stage">
        <div className="wel-head" ref={headRef}>
          <div className="wel-mark"><AnimatedLogo size={150} /></div>
          <div className={clsx('wel-words', dir && 'swap', leaving && 'out')} key={step}>
            <h1 className="wel-title">{words[step][0]}</h1>
            <p className="wel-text">{subtitle}</p>
          </div>
        </div>
        <div className="wel-body" ref={bodyRef}>
          <div className="wel-body-in">
          <div className={clsx('wel-pane', dir, leaving && `out-${leaving}`)} key={step} ref={paneRef}>
          {step === 'basics' && (<>
          <div className="wel-form">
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
              <span className="wel-label">{t('settings.reduceMotion')}</span>
              <Toggle checked={motion.pref} onChange={(e) => setReduceMotion(e.target.checked)} aria-label={t('settings.reduceMotion')} data-testid="welcome-reduce-motion" />
            </div>
          </div>
          <div className={clsx('wel-foot', !ready && env.os === 'windows' && entry !== 'run' && 'even')}>{basicsFoot}</div>
          </>)}
          {step === 'device' && (<>
          <div className="wel-form">
            <label className="wel-row">
              <span className="wel-label">{t('app.deviceName')}</span>
              <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} data-testid="welcome-name"
                onKeyDown={(e) => { if (e.key === 'Enter') next(); }} />
            </label>
            {!portable && (
              <div className="wel-row inline">
                <span className="wel-label">{t('settings.autostart')}</span>
                <Toggle checked={!!info?.autostart} disabled={!info} onChange={(e) => setAutostart(e.target.checked)}
                  aria-label={t('settings.autostart')} data-testid="welcome-autostart" />
              </div>
            )}
          </div>
          <div className="wel-foot">
            <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-skip">{t('welcome.skip')}</button>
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
          <div className="wel-notes-scroll" ref={notesRef}>
            <ul className="wel-notes">
              {(release.notes?.map((n) => n.text[lang]) ?? [t('welcome.notesNone')]).map((n) => <li key={n} className="wel-note">{n}</li>)}
            </ul>
          </div>
          <div className="wel-foot">
            {upgrade ? (<>
              <button type="button" className="wel-btn" onClick={keep} disabled={busy} data-testid="welcome-keep">{t('welcome.later')}</button>
              <InstallButton className="wel-btn primary" running={doing === 'install-app'} withApp onClick={upgradeNow} disabled={busy}
                testId="welcome-upgrade">
                {t('welcome.upgrade')}
              </InstallButton>
            </>) : oldService ? (<>
              <button type="button" className="wel-btn" onClick={() => complete()} disabled={busy} data-testid="welcome-done">{t('welcome.later')}</button>
              <button type="button" className="wel-btn primary" onClick={updateService} disabled={busy} data-testid="welcome-update-service">
                {doing === 'update-service' ? <span className="hy-spinner sm" /> : t('service.update')}
              </button>
            </>) : (
              <button type="button" className="wel-btn primary" onClick={() => complete()} disabled={busy} data-testid="welcome-done">
                {t('welcome.done')}
              </button>
            )}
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
