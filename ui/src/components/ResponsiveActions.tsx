import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ActionBar, ActionDock, Button } from '@hy2scale/ui';
import { useLayout } from '@/shell/area';

interface Props {
  /** Selected rows (0 = none). */
  selectedCount?: number;
  onClearSelection?: () => void;
  /** Overrides the "N selected" text. */
  selectedLabel?: string;
  /** Action buttons (inline when wide, overflow menu when narrow). */
  children?: ReactNode;
  /** View options (behind a trailing button when wide). */
  more?: ReactNode;
}

/**
 * A list's selection actions. Client layout: the dock at the bottom of the
 * window rises while rows are selected (the list keeps only its view
 * options). Console layout: the framework ActionBar above the list.
 */
export default function ResponsiveActions({ selectedCount = 0, onClearSelection, selectedLabel, children, more }: Props) {
  const { t } = useTranslation();
  const labels = {
    selected: selectedLabel ?? t('app.selected', { count: selectedCount }),
    clear: t('app.clearSelection'),
    actions: t('app.actions'),
    more: t('app.viewOptions'),
  };
  if (useLayout() !== 'console') {
    return (
      <>
        {more && <ActionBar selectedCount={0} more={more} labels={labels} />}
        <ActionDock open={selectedCount > 0} label={labels.selected} testId="selection-dock">
          {children}
          {onClearSelection && <Button size="sm" onClick={onClearSelection} data-testid="selection-clear">{labels.clear}</Button>}
        </ActionDock>
      </>
    );
  }
  return (
    <ActionBar selectedCount={selectedCount} onClearSelection={onClearSelection} more={more} labels={labels}>
      {children}
    </ActionBar>
  );
}
