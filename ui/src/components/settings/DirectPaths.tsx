import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, FormGroup, FormStack, Toggle, toast } from '@hy2scale/ui';
import { getDirectSettings, setDirectSettings } from '@/api';

/** How members' direct paths are made (applied at once). */
export function DirectPaths() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['direct-settings'], queryFn: getDirectSettings });
  const set = async (on: boolean) => {
    if (!data) return;
    try {
      await setDirectSettings({ ...data, no_birthday: !on });
      qc.invalidateQueries({ queryKey: ['direct-settings'] });
    } catch (e) {
      toast.error(String((e as Error).message || e));
    }
  };
  return (
    <Card title={t('net.directPaths')}>
      <FormStack maxWidth={480} gap={18}>
        <FormGroup label={t('net.birthday')} hint={t('net.birthdayHint')}>
          <Toggle checked={!!data && !data.no_birthday} disabled={!data} onChange={(e) => set(e.target.checked)}
            aria-label={t('net.birthday')} data-testid="settings-birthday" />
        </FormGroup>
      </FormStack>
    </Card>
  );
}
