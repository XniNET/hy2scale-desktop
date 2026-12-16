import { useTranslation } from 'react-i18next';
import { Button, Card, Modal } from '@hy2scale/ui';
import { TestPanel } from './DirectTest';
import type { PolicyConfig } from '@/api/policy';
import type { Scope } from './groups';

/**
 * The rules test of one rule group (the default group from the page's
 * title bar, another from its card): a dry run by its rules alone.
 */
export default function TestModal({ open, onClose, animateFrom, policy, scope = '', groupName }: {
  open: boolean; onClose: () => void; animateFrom?: { x: number; y: number }; policy?: PolicyConfig | null;
  /** the rule group tested ('' = default) and its name */
  scope?: Scope; groupName?: string;
}) {
  const { t } = useTranslation();
  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} wide
      title={groupName ? `${t('policy.test')} · ${groupName}` : t('policy.test')}
      footer={<><span className="spacer" /><Button onClick={onClose}>{t('app.close')}</Button></>}>
      {/* a new panel for each group (its own entries and result) */}
      <TestPanel key={scope} policy={policy} scope={scope} />
    </Modal>
  );
}

/** The default group's test on the page itself (console layout). */
export function TestPane({ policy }: { policy?: PolicyConfig | null }) {
  const { t } = useTranslation();
  return <Card title={t('policy.test')}><TestPanel policy={policy} scope="" /></Card>;
}
