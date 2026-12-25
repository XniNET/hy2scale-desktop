import { useTranslation } from 'react-i18next';
import { Button, Card, FormGroup, FormStack, Select, Toggle } from '@hy2scale/ui';
import { shellAction } from '@/api';
import type { UpdateChannel } from '@/api/update';
import { percent, useUpdate } from '@/components/update/useUpdate';
import { fmtDateTime } from '@/utils/time';

/** The client's updates: the state with what to do next, the channel, the scheduled checks. */
export default function UpdateCard() {
  const { t } = useTranslation();
  const { data, busy, applying, check, download, cancel, apply, set } = useUpdate();
  if (!data) return null;
  const version = data.release?.version ?? '';
  const state = applying ? t('update.applying', { version: applying })
    : data.checking || busy === 'check' ? t('update.checking')
    : data.state === 'ready' ? t('update.ready', { version })
      : data.state === 'downloading' ? t('update.downloading', { version, percent: percent(data) })
        : data.error ? t(`update.error.${data.error}`)
          : data.state === 'available' ? t('update.available', { version })
            : data.last_check ? t('update.none') : t('update.never');
  return (
    <Card title={t('update.title')}>
      <FormStack maxWidth={480} gap={18}>
        <FormGroup label={t('update.state')}
          hint={data.last_check ? t('update.lastCheck', { time: fmtDateTime(data.last_check) }) : undefined}>
          <div className="upd-state">
            <span className="upd-text" data-testid="update-state">{state}</span>
            {applying ? <span className="hy-spinner sm" /> : data.state === 'ready' ? (
              <Button size="sm" variant="primary" onClick={apply} data-testid="update-apply">{t('update.apply')}</Button>
            ) : data.state === 'downloading' ? (
              <Button size="sm" onClick={cancel} data-testid="update-cancel">{t('app.cancel')}</Button>
            ) : (<>
              {data.state === 'available' && (
                <Button size="sm" variant="primary" onClick={download} data-testid="update-download">{t(data.error ? 'update.retry' : 'update.get')}</Button>
              )}
              <Button size="sm" loading={busy === 'check'} onClick={check} data-testid="update-check">{t('update.check')}</Button>
            </>)}
            {data.release && (
              <Button size="sm" variant="ghost" onClick={() => { shellAction('open-url', { url: data.release!.page }).catch(() => {}); }}>{t('update.notes')}</Button>
            )}
          </div>
        </FormGroup>
        <FormGroup label={t('update.channel')}>
          <Select value={data.channel} onChange={(e) => set({ channel: e.target.value as UpdateChannel })} data-testid="update-channel"
            options={[{ value: 'stable', label: t('update.stable') }, { value: 'pre', label: t('update.pre') }]} />
        </FormGroup>
        <FormGroup label={t('update.auto')}>
          <Toggle checked={data.auto} onChange={(e) => set({ auto: e.target.checked })} aria-label={t('update.auto')} data-testid="update-auto" />
        </FormGroup>
      </FormStack>
    </Card>
  );
}
