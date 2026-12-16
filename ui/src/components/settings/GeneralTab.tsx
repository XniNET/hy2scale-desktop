import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, FormGroup, FormStack, Input, Select, Toggle, toast } from '@hy2scale/ui';
import i18n from '@/i18n';
import { getShellInfo, shellAction } from '@/api';
import { currentLanguage, languages } from '@/components/PrefSwitcher';
import { setThemePref, themeLabelKey, themePrefs, useTheme } from '@/theme';
import { setReduceMotion, useMotion } from '@/motion';
import { useLayoutStore } from '@/store/layout';
import { DEPTH_DEFAULT, type GeneralForm } from './forms';
import { PartSave } from './PartSave';

export default function GeneralTab({ form, onSave, inline }: { form: GeneralForm; onSave?: () => void; inline?: boolean }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { pref } = useTheme();
  const motion = useMotion();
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
              onKeyDown={(e) => { if (e.key === 'Enter') onSave?.(); }} data-testid="settings-name" />
          </FormGroup>
          {inline && <PartSave form={form.dock} testId="settings-general-save" />}
        </FormStack>
      </Card>
      <Card title={t('settings.rules')}>
        <FormStack maxWidth={480} gap={18}>
          <FormGroup label={t('policy.maxDepth')} hint={t('settings.maxDepthHint')}>
            <Input type="number" min={2} max={64} value={form.depth} placeholder={String(DEPTH_DEFAULT)} error={form.depthBad}
              onChange={(e) => form.setDepth(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onSave?.(); }}
              style={{ maxWidth: 140 }} data-testid="settings-max-depth" />
          </FormGroup>
          {inline && <PartSave form={form.dock} testId="settings-rules-save" />}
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
          <FormGroup label={t('settings.reduceMotion')} hint={t('settings.reduceMotionHint')}>
            <Toggle checked={motion.pref} onChange={(e) => setReduceMotion(e.target.checked)} aria-label={t('settings.reduceMotion')} data-testid="settings-reduce-motion" />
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
