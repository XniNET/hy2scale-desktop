import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import TopBanner from '@/components/TopBanner';
import { getShellInfo } from '@/api';
import { DEMO_PORTABLE } from '@/pages/WelcomePage';

const HIDDEN = 'hy-portable-banner-hidden';

/** Windows, run without installing (in the dev harness: its demo). */
export function usePortable(): boolean {
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  return !!info?.service.portable || (!!info?.dev && sessionStorage.getItem(DEMO_PORTABLE) === '1');
}

/** Where installing starts: the welcome page's first page with Install. */
export const INSTALL_PATH = '/welcome?entry=run';

/**
 * Windows, run without installing: a line under the top bar that opens the
 * way to run again (install). Closed, it stays away for this run.
 */
export default function PortableBanner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const portable = usePortable();
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(HIDDEN) === '1');
  if (!portable || hidden) return null;
  return (
    <TopBanner testId="portable-banner" closeLabel={t('overview.portableClose')}
      onClose={() => { sessionStorage.setItem(HIDDEN, '1'); setHidden(true); }}>
      <button type="button" className="top-banner-link" onClick={() => navigate(INSTALL_PATH)}>
        {t('overview.portable')}<b>{t('overview.portableInstall')}</b>
      </button>
    </TopBanner>
  );
}
