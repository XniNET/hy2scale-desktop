import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, FormGroup, FormStack, Input, Select, Toggle, toast } from '@hy2scale/ui';
import i18n from '@/i18n';
import { getShellInfo, shellAction } from '@/api';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import { setThemePref, themeLabelKey, themePrefs, useTheme } from '@/theme';
import { useLayoutStore } from '@/store/layout';
import type { GeneralForm } from './forms';

export default function GeneralTab({ form }: { form: GeneralForm }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { pref } = useTheme();
  const { layout, setLayout, prefsMenu, setPrefsMenu } = useLayoutStore();
  const lang = currentLanguage();
  const { data: info } = useQuery({ queryKey: ['shell'], queryFn: getShellInfo });

  const setAutostart = async (enabled: boolean) => {
    try {
      await shellAction('autostart', { enabled });
      await qc.invalidateQueries({ queryKey: ['shell'] });
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };

  return (
    <>
      <Card title={t('settings.device')}>
        <FormStack maxWidth={480} gap={18}>
          <FormGroup label={t('app.deviceName')} hint={t('settings.deviceNameHint')}>
            <Input value={form.name} onChange={(e) => form.setName(e.target.value)} maxLength={64}
              onKeyDown={(e) => { if (e.key === 'Enter') form.submit(); }} data-testid="settings-name" />
          </FormGroup>
          <Button variant="primary" className="align-start" loading={form.busy} onClick={form.submit} data-testid="settings-general-save">
            {t('app.save')}
          </Button>
        </FormStack>
      </Card>
      <Card title={t('settings.interface')}>
        <FormStack maxWidth={480} gap={18}>
          <FormGroup label={t('settings.autostart')} hint={t('settings.autostartHint')}>
            <Toggle checked={!!info?.autostart} disabled={!info} onChange={(e) => setAutostart(e.target.checked)} aria-label={t('settings.autostart')} data-testid="settings-autostart" />
          </FormGroup>
          <FormGroup label={t('app.language')}>
            <Select value={lang.code} onChange={(e) => i18n.changeLanguage(e.target.value)}
              options={languages.map((l) => ({ value: l.code, label: l.name }))} />
          </FormGroup>
          <FormGroup label={t('app.theme')}>
            <Select value={pref} onChange={(e) => setThemePref(e.target.value as typeof pref)}
              options={themePrefs.map((p) => ({ value: p, label: t(themeLabelKey[p]) }))} />
          </FormGroup>
          <FormGroup label={t('settings.layout')}>
            <Select value={layout} onChange={(e) => setLayout(e.target.value === 'console' ? 'console' : 'tabs')} data-testid="settings-layout"
              options={[{ value: 'tabs', label: t('settings.layoutTabs') }, { value: 'console', label: t('settings.layoutConsole') }]} />
          </FormGroup>
          <FormGroup label={t('settings.prefsMenu')} hint={t('settings.prefsMenuHint')}>
            <Toggle checked={prefsMenu} onChange={(e) => setPrefsMenu(e.target.checked)} aria-label={t('settings.prefsMenu')} data-testid="settings-prefs-menu" />
          </FormGroup>
        </FormStack>
      </Card>
    </>
  );
}
