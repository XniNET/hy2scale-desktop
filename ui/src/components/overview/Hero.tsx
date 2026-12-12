import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { HoverCard, HoverTip, IconCircleAlert, IconGlobe, IconPower, IconSplit } from '@hy2scale/ui';
import { PathHops } from '@/components/flows/FlowCells';
import type { NavSelect } from '@/hooks/useNavSelect';
import { fmtRate } from '@/hooks/useFormat';
import { LANS, SCOPES, useCaptureMode } from '@/shell/captureMode';
import { useHeroModes } from '@/store/layout';
import { useLive } from '@/store/live';
import { fmtSince } from '@/utils/time';

const REPAIR_WINDOW = 10 * 60 * 1000;

interface Issue { level: 'red' | 'orange'; label: string; count?: number; to: string; state?: NavSelect; tip?: string }

/** What needs attention: failed connect, offline gateways, full capture, repairs. */
function useIssues(): Issue[] {
  const { t } = useTranslation();
  const st = useLive((s) => s.status);
  const issues: Issue[] = [];
  if (!st) return issues;
  if (st.state.error) issues.push({ level: 'red', label: t('overview.issue.connect'), to: '/activity/logs', tip: st.state.error });
  const off = st.gateways.filter((g) => !g.connected);
  if (off.length) issues.push({ level: 'red', label: t('overview.issue.gateways'), count: off.length, to: '/network', state: { select: off.map((g) => g.name) } });
  if (st.capture.mode === 'full' && st.capture.full_by?.length) {
    issues.push({ level: 'orange', label: t('overview.issue.fullCapture'), count: st.capture.full_by.length, to: '/rules' });
  }
  const rep = st.reconcile;
  const repaired = rep.last_repair ? Date.parse(rep.last_repair) : 0;
  if (rep.repairs > 0 && repaired > 0 && Date.now() - repaired < REPAIR_WINDOW) {
    issues.push({ level: 'orange', label: t('overview.issue.repaired'), count: rep.repairs, to: '/activity/logs', tip: rep.last_report });
  }
  if (rep.last_error) issues.push({ level: 'red', label: t('overview.issue.reconcile'), to: '/activity/logs', tip: rep.last_error });
  return issues;
}

/**
 * The client's main control: the power button (capture on / off), the
 * state, the mode with its ways and the global exit, the live rate and
 * what needs attention.
 */
export default function Hero() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const st = useLive((s) => s.status);
  const samples = useLive((s) => s.traffic);
  const c = useCaptureMode();
  const issues = useIssues();
  // the top bar shows its capsule while these controls are scrolled away
  const modesRef = useRef<HTMLDivElement>(null);
  const setModes = useHeroModes((x) => x.set);
  useEffect(() => {
    const el = modesRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setModes(e.isIntersecting), { threshold: 0.5 });
    io.observe(el);
    return () => { io.disconnect(); setModes(true); };
  }, [setModes]);

  // the switch follows the press at once: a mode that is wanted shows as
  // that mode (connecting until the service is on), off as off
  const raw = st?.state.state ?? 'off';
  const state = c.mode === 'off' ? (raw === 'error' ? 'error' : 'off') : raw === 'on' ? 'on' : 'connecting';
  const cls = state === 'connecting' ? 'busy' : state === 'on' ? c.mode : state;
  const sub = state === 'on' ? `${t('conn.since')} ${fmtSince(st?.state.since)}`
    : state === 'error' ? (st?.state.error || '') : state === 'off' ? t('conn.offSub') : '';
  const last = samples[samples.length - 1];
  const up = last ? last.exit_up + last.direct_up : 0;
  const down = last ? last.exit_down + last.direct_down : 0;

  const exitPicker = (
    <div className="ov-exit-pick">
      {c.paths.length === 0 && <span className="text-muted">{t('overview.noExits')}</span>}
      {c.paths.map((p) => (
        <button type="button" key={p} className={clsx('mode-chip', c.exit.includes(p) && 'on')}
          onClick={() => c.choose({ mode: 'global', exit: [p], lan: c.lan })}><PathHops path={p} /></button>
      ))}
    </div>
  );

  return (
    <section className="ov-hero" data-testid="ov-hero">
      <HoverTip label={t(state === 'off' || state === 'error' ? 'overview.turnOn' : 'overview.turnOff')}>
        <button type="button" className={clsx('ov-power', cls)} disabled={c.busy} onClick={c.toggle} data-testid="ov-power"
          aria-label={t(state === 'off' ? 'overview.turnOn' : 'overview.turnOff')}>
          <IconPower size={30} />
        </button>
      </HoverTip>

      <div className="ov-hero-main">
        <div className={clsx('ov-hero-state', cls)}>{t(`conn.state.${state}`)}</div>
        {sub && <div className="ov-hero-sub">{sub}</div>}
        <div className="ov-modes" ref={modesRef}>
          <div className="ov-mode-seg">
            <button type="button" className={clsx(c.mode === 'rule' && 'on rule')} disabled={c.busy} onClick={() => c.press('rule')}>
              <IconSplit size={14} />{t('mode.rule')}
            </button>
            <button type="button" className={clsx(c.mode === 'global' && 'on global')} disabled={c.busy || !c.modes} onClick={() => c.press('global')}>
              <IconGlobe size={14} />{t('mode.global')}
            </button>
          </div>
          {c.mode === 'rule' && c.modes && (
            <div className="ov-chips">
              {SCOPES.map((s) => (
                <HoverTip key={s} label={t(`mode.scope.${s}Hint`)}>
                  <button type="button" className={clsx('mode-chip', c.scope === s && 'on')} onClick={() => c.choose({ mode: 'rule', scope: s })}>{t(`mode.scope.${s}`)}</button>
                </HoverTip>
              ))}
            </div>
          )}
          {c.mode === 'global' && (
            <div className="ov-chips">
              {LANS.map((l) => (
                <HoverTip key={l} label={t(`mode.lan.${l}Hint`)}>
                  <button type="button" className={clsx('mode-chip', c.lan === l && 'on')} onClick={() => c.choose({ mode: 'global', lan: l, exit: c.exit })}>{t(`mode.lan.${l}`)}</button>
                </HoverTip>
              ))}
              <HoverCard content={exitPicker} className="ov-exit-card">
                <button type="button" className="mode-chip ov-exit-chip">
                  {t('mode.exit')}: {c.exit.length ? <PathHops path={c.exit[0]} /> : '—'}
                </button>
              </HoverCard>
            </div>
          )}
        </div>
      </div>

      <div className="ov-hero-side">
        <div className="ov-rate"><span className="stat-up">↑ {fmtRate(up)}</span><span className="stat-down">↓ {fmtRate(down)}</span></div>
        <div className="ov-hero-meta">{t('overview.active')} {st?.traffic.active ?? 0}</div>
        {issues.length > 0 && (
          <div className="ov-hero-issues">
            {issues.map((it, i) => (
              <HoverTip key={i} label={it.tip}>
                <button type="button" className={clsx('ov-issue', it.level)} onClick={() => navigate(it.to, { state: it.state })}>
                  <IconCircleAlert size={14} /><span className="ov-issue-label">{it.label}</span>
                  {it.count != null && <span className="ov-issue-count">{it.count}</span>}
                </button>
              </HoverTip>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
