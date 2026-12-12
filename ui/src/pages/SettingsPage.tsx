import { useTranslation } from 'react-i18next';
import TabbedPage from '@/components/TabbedPage';
import { useConfig } from '@/hooks/useConfig';
import { useGeneralForm, useNetworkForm } from '@/components/settings/forms';
import GeneralTab from '@/components/settings/GeneralTab';
import NetworkTab from '@/components/settings/NetworkTab';
import ServiceTab from '@/components/settings/ServiceTab';
import PublicTab from '@/components/settings/PublicTab';
import AboutTab from '@/components/settings/AboutTab';

export default function SettingsPage() {
  const { t } = useTranslation();
  const q = useConfig();
  // form state lives here so a tab switch keeps unsaved edits
  const general = useGeneralForm(q);
  const network = useNetworkForm(q);
  return (
    <TabbedPage title={t('nav.settings')} tabs={[
      { key: 'general', label: t('settings.general'), render: () => <GeneralTab form={general} /> },
      { key: 'network', label: t('settings.network'), render: () => <NetworkTab form={network} /> },
      { key: 'public', label: t('settings.public'), render: () => <PublicTab /> },
      { key: 'service', label: t('settings.service'), render: () => <ServiceTab /> },
      { key: 'about', label: t('settings.about'), render: () => <AboutTab /> },
    ]} />
  );
}
