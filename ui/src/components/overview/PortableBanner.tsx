import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { IconX } from '@hy2scale/ui';
import { getShellInfo } from '@/api';
import { DEMO_PORTABLE } from '@/pages/WelcomePage';

const HIDDEN = 'hy-portable-banner-hidden';

/**
 * Windows, run without installing: a line under the top bar that opens the
 * way to run again (install). Closed, it stays away for this run.
 */
export default function PortableBanner() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });
  const [hidden, setHidden] = useState(() => sessionStorage.getItem(HIDDEN) === '1');
  const portable = !!info?.service.portable || (!!info?.dev && sessionStorage.getItem(DEMO_PORTABLE) === '1');
  if (!portable || hidden) return null;
  return (
    <div className="ov-portable" role="status" data-testid="portable-banner">
      <button type="button" className="ov-portable-text" onClick={() => navigate('/welcome?entry=run')}>
        {t('overview.portable')}<b>{t('overview.portableInstall')}</b>
      </button>
      <button type="button" className="ov-portable-close" aria-label={t('overview.portableClose')}
        onClick={() => { sessionStorage.setItem(HIDDEN, '1'); setHidden(true); }}>
        <IconX size={14} />
      </button>
    </div>
  );
}
