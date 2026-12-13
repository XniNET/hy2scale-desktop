import type { MouseEvent, ReactNode } from 'react';
import type { IconComponent } from '@hy2scale/ui';
import clsx from 'clsx';

/**
 * What a page shows before the user has made anything on it: a drawing of
 * what the page is about, a title, one line, and the first actions.
 */
export function EmptyGuide({ art, title, text, actions, testId }: {
  art: ReactNode; title: string; text: string; actions: ReactNode; testId?: string;
}) {
  return (
    <div className="guide" data-testid={testId}>
      <div className="guide-art" aria-hidden="true">{art}</div>
      <h2 className="guide-title">{title}</h2>
      <p className="guide-text">{text}</p>
      <div className="guide-actions">{actions}</div>
    </div>
  );
}

/** One of a guide's first actions: an icon tile; the first one is usually the primary. */
export function GuideAction({ icon: Icon, label, onClick, primary, testId }: {
  icon: IconComponent; label: string; onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  primary?: boolean; testId?: string;
}) {
  return (
    <button type="button" className={clsx('guide-act', primary && 'primary')} onClick={onClick} data-testid={testId}>
      <span className="guide-act-icon"><Icon size={18} /></span>
      <span className="guide-act-label">{label}</span>
    </button>
  );
}
