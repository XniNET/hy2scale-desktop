import { useTranslation } from 'react-i18next';
import { Card } from '@hy2scale/ui';

// Placeholder: replaced by the page's implementation.
export default function SettingsPage() {
  const { t } = useTranslation();
  return (
    <div className="hy-page">
      <Card title={t('nav.settings')}>{null}</Card>
    </div>
  );
}
