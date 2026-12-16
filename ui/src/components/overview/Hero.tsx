import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig as useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { ClickCard, HoverTip, IconCheck, IconChevronDown, IconCircleAlert, IconGlobe, IconPower, IconSplit, IconUsers, SegmentedControl } from '@hy2scale/ui';
import { PathHops } from '@/components/flows/FlowCells';
import { useLayout } from '@/shell/area';
import { LANS, SCOPES, modeKey, scopeItem, useCaptureMode, type Mode } from '@/shell/captureMode';
import { useHeroModes } from '@/store/layout';
import { useLive } from '@/store/live';

function elapsed(since?: string) {
  const start = Date.parse(since ?? '');
  if (!Number.isFinite(start) || start <= 0) return '—';
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((n) => String(n).padStart(2, '0')).join(':');
}

const REPAIR_WINDOW = 10 * 60 * 1000;

interface Issue { level: 'red' | 'orange'; label: string; count?: number; to: string; tip?: string }

/** What needs attention: failed connect, full capture, repairs. */
function useIssues(): Issue[] {
  const { t } = useTranslation();
  const st = useLive((s) => s.status);
  const issues: Issue[] = [];
  if (!st) return issues;
  if (st.state.error) issues.push({ level: 'red', label: t('overview.issue.connect'), to: '/activity/logs', tip: st.state.error });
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

/** Fade the option rows independently of the height they need. The exiting
 * row leaves the layout immediately, so only the new content is measured. */
function ModeDetails({ mode, children }: { mode: Mode; children: ReactNode }) {
  const layout = useLayout();
  const reduced = useReducedMotion();
  const animate = layout === 'tabs' && !reduced;
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const outer = frame.current;
    const inner = body.current;
    if (!outer || !inner) return;
    const observer = new ResizeObserver(([entry]) => {
      outer.style.height = `${entry.contentRect.height}px`;
    });
    observer.observe(inner);
    return () => observer.disconnect();
  }, [animate]);

  if (!animate) return <>{children}</>;
  return (
    <div className="ov-mode-frame" ref={frame}>
      <div className="ov-mode-body" ref={body}>
        <AnimatePresence initial={false} mode="popLayout">
          <motion.div key={mode} className="ov-mode-panel"
            initial={{ opacity: 0 }} animate={{ opacity: 1 }}
            transition={{ duration: 0.17, delay: 0.08 }}
            exit={{ opacity: 0, pointerEvents: 'none', transition: { duration: 0.1 } }}>
            {children}
          </motion.div>
        </AnimatePresence>
      </div>
    </div>
  );
}

export default function Hero() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const st = useLive((s) => s.status);
  const c = useCaptureMode();
  const issues = useIssues();
  // the top bar shows its capsule while these controls are scrolled away
  const modesRef = useRef<HTMLDivElement>(null);
  const setModes = useHeroModes((x) => x.set);
  useEffect(() => {
    const el = modesRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setModes(e.intersectionRatio >= 0.5), { threshold: 0.5 });
    io.observe(el);
    return () => { io.disconnect(); setModes(true); };
  }, [setModes]);

  // the switch follows the press at once: a mode that is wanted shows as
  // that mode (connecting until the service is on), off as off
  const raw = st?.state.state ?? 'off';
  const state = c.mode === 'off' ? (raw === 'error' ? 'error' : 'off') : raw === 'on' ? 'on' : 'connecting';
  // in use, a rule group that cannot take traffic rejects every flow: shown red
  const blocked = state === 'on' && c.mode === 'rule' && c.unusable;
  const cls = state === 'connecting' ? 'busy' : blocked ? 'blocked' : state === 'on' ? c.mode : state;
  const action = t(c.mode === 'off' ? 'overview.turnOn' : 'overview.turnOff');
  const exits = c.exit.join(', ') || t('overview.noExits');
  const groupName = c.groups.find((g) => g.id === c.group)?.name ?? t('policy.group.default');
  const sub = blocked ? t('conn.groupUnusable') : state === 'on' ? elapsed(st?.state.since)
    : state === 'error' ? st?.state.error : state === 'off' ? t('conn.offSub') : t('conn.switching');

  return (
    <section className={clsx('ov-hero', cls)} data-testid="ov-hero">
      <div className="ov-dial">
        <HoverTip label={action} side="top">
          <button type="button" className="ov-power" disabled={c.busy} onClick={c.toggle}
            data-testid="ov-power" aria-label={action}>
            <IconPower size={42} />
          </button>
        </HoverTip>
      </div>
      <div className="ov-hero-state" role="status">{t(`conn.state.${state}`)}</div>
      <div className="ov-hero-sub" title={state === 'on' ? `${t('conn.since')} ${sub}` : sub}>{sub}</div>

      <div className="ov-modes" ref={modesRef}>
        <div className="ov-mode-seg">
          <button type="button" aria-pressed={c.mode === 'rule'} disabled={c.busy} onClick={() => c.press('rule')}>
            {c.members ? <IconUsers size={15} /> : <IconSplit size={15} />}{t(modeKey('rule', c.rules, c.scope))}
          </button>
          <HoverTip label={c.exitable ? undefined : t('mode.noExit')}>
            <button type="button" aria-pressed={c.mode === 'global'} disabled={c.busy || !c.exitable} onClick={() => c.press('global')}>
              <IconGlobe size={15} />{t('mode.global')}
            </button>
          </HoverTip>
        </div>
        <ModeDetails mode={c.mode}>
          {c.mode === 'rule' && c.modes && (c.rules || c.groups.length > 0) && (
            <>
              <SegmentedControl round className="ov-seg" value={c.rules ? c.scope : 'members'} onChange={(s) => c.choose({ mode: 'rule', scope: s })}
                items={SCOPES.map((s) => scopeItem(t, c, s))} />
              {c.groups.length > 0 && (
                <ClickCard className="ov-exit-card" label={groupName} content={(close) => (
                  <>
                    {[{ id: '', name: t('policy.group.default') }, ...c.groups].map((g) => (
                      <button type="button" className="mbr-menu-row" key={g.id || '-'} aria-pressed={c.group === g.id}
                        data-testid={`ov-group-${g.id || 'default'}`}
                        onClick={() => { c.choose({ mode: 'rule', group: g.id }); close(); }}>
                        <span className={c.groupUnusable(g.id) ? 'ov-group-bad' : undefined}>{g.name}</span>{c.group === g.id && <IconCheck size={14} />}
                      </button>
                    ))}
                  </>
                )}>
                  <button type="button" className="ov-exit ov-group" data-testid="ov-group">
                    {t('mode.ruleGroup')}<span>{groupName}</span><IconChevronDown size={14} />
                  </button>
                </ClickCard>
              )}
            </>
          )}
          {c.mode === 'global' && (
            <>
              <SegmentedControl round className="ov-seg" value={c.lan} onChange={(l) => c.choose({ mode: 'global', lan: l })}
                items={LANS.map((l) => ({ key: l, label: t(`mode.lan.${l}`), tip: t(`mode.lan.${l}Hint`) }))} />
              <ClickCard className="ov-exit-card" label={exits} content={(close) => (
                <>
                  {!c.paths.length && <div className="ov-empty">{t('overview.noExits')}</div>}
                  {c.paths.map((p) => (
                    <button type="button" className="mbr-menu-row" key={p} aria-pressed={c.exit.includes(p)}
                      onClick={() => { c.choose({ mode: 'global', exit: [p] }); close(); }}>
                      <PathHops path={p} />{c.exit.includes(p) && <IconCheck size={14} />}
                    </button>
                  ))}
                </>
              )}>
                <button type="button" className="ov-exit">
                  {t('mode.via')}<span>{exits}</span><IconChevronDown size={14} />
                </button>
              </ClickCard>
            </>
          )}
        </ModeDetails>
      </div>

      {issues.length > 0 && (
        <div className="ov-hero-issues">
          {issues.map((it) => (
            <HoverTip key={it.label} label={it.tip}>
              <button type="button" className={clsx('ov-issue', it.level)} onClick={() => navigate(it.to)}>
                <IconCircleAlert size={14} />{it.label}{it.count != null && <b>{it.count}</b>}
              </button>
            </HoverTip>
          ))}
        </div>
      )}
    </section>
  );
}
