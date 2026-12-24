import { useTranslation } from 'react-i18next';
import TopBanner from '@/components/TopBanner';
import { useLive } from '@/store/live';

/** While capture is on: another program's tunnel takes all traffic too. */
export default function RivalBanner() {
  const { t } = useTranslation();
  const name = useLive((s) => s.status?.capture?.rival);
  if (!name) return null;
  return (
    <TopBanner tone="warn" testId="rival-banner">
      {t('overview.rival')}<b>{name}</b>
    </TopBanner>
  );
}
