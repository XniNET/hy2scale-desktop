import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { shellAction } from '@/api';
import BrandLogo from '@/components/BrandLogo';
import InstallButton from '@/components/InstallButton';
import { showServiceError } from '@/components/ServiceError';

/**
 * The uninstall window (uninstall.exe): what goes, whether the settings
 * and data go too, then the steps as they run, and Done.
 */
export default function UninstallPage() {
  const { t } = useTranslation();
  const [purge, setPurge] = useState(false);
  const [state, setState] = useState<'ask' | 'running' | 'done'>('ask');
  const close = () => { void shellAction('hide').catch(() => {}); };
  const go = async () => {
    setState('running');
    try {
      await shellAction('uninstall', { purge });
      setState('done');
    } catch (e) {
      setState('ask');
      showServiceError(e);
    }
  };
  return (
    <div className="unin" data-testid="uninstall">
      <div className="unin-head">
        <BrandLogo size={44} />
        <h1>{t(state === 'done' ? 'uninstall.doneTitle' : 'uninstall.title')}</h1>
        <p>{t(state === 'done' ? (purge ? 'uninstall.doneText' : 'uninstall.doneKept') : 'uninstall.text')}</p>
      </div>
      {state !== 'done' && (
        <label className="unin-purge">
          <input type="checkbox" checked={purge} disabled={state === 'running'} onChange={(e) => setPurge(e.target.checked)} data-testid="uninstall-purge" />
          <span>
            <b>{t('uninstall.purge')}</b>
            <small>{t('uninstall.purgeHint')}</small>
          </span>
        </label>
      )}
      <div className="wel-foot">
        {state === 'done' ? (
          <button type="button" className="wel-btn primary" onClick={close} data-testid="uninstall-done">{t('welcome.done')}</button>
        ) : (<>
          <button type="button" className="wel-btn" onClick={close} disabled={state === 'running'} data-testid="uninstall-cancel">{t('uninstall.cancel')}</button>
          <InstallButton className="wel-btn danger" running={state === 'running'} onClick={go}
            steps={['auth', 'halt', 'remove', ...(purge ? ['purge'] : [])]} testId="uninstall-go">
            {t('uninstall.go')}
          </InstallButton>
        </>)}
      </div>
    </div>
  );
}
