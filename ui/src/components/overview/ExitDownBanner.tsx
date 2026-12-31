import { useTranslation } from 'react-i18next';
import TopBanner from '@/components/TopBanner';
import { useLive } from '@/store/live';

/** While capture is on: exits that do not answer the flows sent to them. */
export default function ExitDownBanner() {
  const { t } = useTranslation();
  const down = useLive((s) => s.status?.capture?.exits_down);
  if (!down?.length) return null;
  return (
    <TopBanner tone="warn" testId="exit-down-banner">
      {t('overview.exitDown')}
      {down.map((x) => <b key={x.paths.join()} title={x.error}>{x.paths.join(', ')}</b>)}
    </TopBanner>
  );
}
