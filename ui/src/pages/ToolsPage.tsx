import { useTranslation } from 'react-i18next';
import { Card } from '@hy2scale/ui';

// Placeholder: replaced by the page's implementation.
export default function ToolsPage() {
  const { t } = useTranslation();
  return (
    <div className="hy-page">
      <Card title={t('nav.tools')}>{null}</Card>
    </div>
  );
}
