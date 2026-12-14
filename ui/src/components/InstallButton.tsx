import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { HoverCard, HoverTip, IconCheck } from '@hy2scale/ui';
import { useLive } from '@/store/live';

// The steps of an install as the elevated command reports them; "stop"
// only when a service was there to update, "app" only with the app.
const STEPS = ['auth', 'prepare', 'stop', 'copy', 'register', 'start', 'app'];

/**
 * A button that starts an install and, while it runs, is its progress:
 * it fills as the steps go by, says the current one, and lists them all
 * on hover.
 */
export default function InstallButton({ running, withApp, steps: own, onClick, disabled, className, testId, tip, children }: {
  /** this button's install is under way */
  running: boolean;
  /** the app is installed too (its last step) */
  withApp?: boolean;
  /** the steps, when not an install's (an uninstall) */
  steps?: string[];
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  testId?: string;
  /** what it does, on hover while idle */
  tip?: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const install = useLive((s) => s.install);
  const seen = running ? install?.steps ?? ['auth'] : [];
  const steps = own ?? STEPS.filter((s) => (s === 'stop' ? seen.includes('stop') : s === 'app' ? withApp || seen.includes('app') : true));
  const current = seen[seen.length - 1] ?? 'auth';
  const at = Math.max(0, steps.indexOf(current));
  const done = running && install?.end === 'done';
  const share = done ? 1 : (at + 0.5) / steps.length;
  const button = (
    // running, it stays enabled (a disabled button gets no hover, so no
    // list of steps) and ignores clicks
    <button type="button" className={clsx(className, running && 'wel-progress')} onClick={running ? undefined : onClick}
      disabled={disabled && !running} aria-disabled={running || undefined}
      style={running ? ({ '--p': share } as React.CSSProperties) : undefined} data-testid={testId} aria-busy={running}>
      {running ? <span className="wel-progress-label">{t(`install.step.${current}`, { defaultValue: t('install.step.auth') })}…</span> : children}
    </button>
  );
  if (!running) return tip ? <HoverTip label={tip} side="top">{button}</HoverTip> : button;
  return (
    <HoverCard className="install-steps" side="top" content={(
      <ol className="install-step-list" data-testid="install-steps">
        {steps.map((s, i) => (
          <li key={s} className={clsx(i < at || done ? 'done' : i === at ? 'now' : 'next')}>
            {i < at || done ? <IconCheck size={13} /> : i === at ? <span className="hy-spinner sm" /> : <i />}
            {t(`install.step.${s}`)}
          </li>
        ))}
      </ol>
    )}>{button}</HoverCard>
  );
}
