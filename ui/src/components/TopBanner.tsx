import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { IconX } from '@hy2scale/ui';

/**
 * A line at the top of a page, under the title bar: something about the
 * page as a whole (run without installing, rules taking over everything).
 * info: the primary tint; warn: orange. Closing is the caller's choice.
 */
export default function TopBanner({ tone = 'info', children, onClose, closeLabel, testId }: {
  tone?: 'info' | 'warn';
  children: ReactNode;
  onClose?: () => void;
  closeLabel?: string;
  testId?: string;
}) {
  const { t } = useTranslation();
  return (
    <div className={clsx('top-banner', tone)} role="status" data-testid={testId}>
      <div className="top-banner-body">{children}</div>
      {onClose && (
        <button type="button" className="top-banner-close" aria-label={closeLabel ?? t('app.close')} onClick={onClose}>
          <IconX size={14} />
        </button>
      )}
    </div>
  );
}
