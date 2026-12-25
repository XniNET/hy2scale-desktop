import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import TopBanner from '@/components/TopBanner';
import { percent, useUpdate } from '@/components/update/useUpdate';

const HIDDEN = 'hy-update-hidden';

/**
 * A newer version: download it, then restart into it. Closed, it stays away
 * for that version (the settings' About page has it still).
 */
export default function UpdateBanner() {
  const { t } = useTranslation();
  const { data, busy, download, cancel, apply } = useUpdate();
  const [hidden, setHidden] = useState(() => localStorage.getItem(HIDDEN));
  const version = data?.release?.version;
  if (!data || !version || data.state === 'idle' || hidden === version) return null;
  const failed = data.state === 'available' && !!data.error;
  const [text, action, run] = data.state === 'ready' ? [t('update.ready', { version }), t('update.apply'), apply]
    : data.state === 'downloading' ? [t('update.downloading', { version, percent: percent(data) }), t('app.cancel'), cancel]
      : failed ? [t(`update.error.${data.error}`), t('update.retry'), download]
        : [t('update.available', { version }), t('update.get'), download];
  return (
    <TopBanner tone={failed ? 'warn' : 'info'} testId="update-banner"
      onClose={() => { localStorage.setItem(HIDDEN, version); setHidden(version); }}>
      {/* under way, only the word itself cancels */}
      {data.state === 'downloading' && <span>{text}</span>}
      <button type="button" className="top-banner-link" onClick={run} disabled={busy === 'apply'} data-testid="update-banner-action">
        {data.state !== 'downloading' && text}{busy === 'apply' ? <span className="hy-spinner sm" /> : <b>{action}</b>}
      </button>
      {data.state === 'downloading' && <span className="top-banner-bar" style={{ width: `${percent(data)}%` }} aria-hidden="true" />}
    </TopBanner>
  );
}
