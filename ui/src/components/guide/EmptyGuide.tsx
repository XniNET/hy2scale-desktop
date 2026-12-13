import type { ReactNode } from 'react';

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
