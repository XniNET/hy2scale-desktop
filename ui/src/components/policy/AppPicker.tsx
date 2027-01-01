import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect, IconFolderOpen } from '@hy2scale/ui';
import { shellAction } from '@/api';
import { inAppWindow } from '@/shell/native';
import { subscribeFlows, useLive } from '@/store/live';
import AppIcon, { rememberIcon } from '@/components/flows/AppIcon';
import { appChoices, appKey, appLabel, groupApps } from '@/components/flows/apps';

/**
 * The apps a rule matches: the apps seen in this device's connections,
 * each with its icon, name and path, and above them one entry that opens
 * the system's file picker to choose a program by hand.
 */
export function AppPicker({ values, onChange }: { values: string[]; onChange: (v: string[]) => void }) {
  const { t } = useTranslation();
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);

  const options = useMemo(() => {
    return appChoices(groupApps(flows?.live ?? [], flows?.recent ?? []).apps, values)
      .sort((a, b) => appLabel(a.name).localeCompare(appLabel(b.name)))
      .map((a) => ({
        value: a.value,
        label: appLabel(a.name),
        detail: a.path,
        icon: <AppIcon name={appLabel(a.name)} path={a.path} size={16} />,
      }));
  }, [flows, values]);

  const add = (v: string) => {
    if (v && !values.some((x) => appKey(x) === appKey(v))) onChange([...values, v]);
  };
  const browse = async () => {
    if (!inAppWindow()) {
      fileRef.current?.click(); // a browser gives a file's name, not its path
      return;
    }
    const r = await shellAction<{ cancelled?: boolean; path?: string; icon?: string }>('pick-app', { title: t('policy.app.browse') });
    if (!r || r.cancelled || !r.path) return;
    if (r.icon) rememberIcon(r.path, r.icon);
    add(r.path);
  };

  return (
    <>
      <MultiSelect testId="cond-app" options={options} value={values} onChange={onChange} detailBelow
        placeholder={t('policy.app.placeholder')}
        actions={[{ key: 'browse', label: t('policy.app.browse'), icon: <IconFolderOpen size={16} />, onClick: () => void browse() }]} />
      <input ref={fileRef} type="file" accept=".exe,.app" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) add(appLabel(f.name)); e.target.value = ''; }} />
    </>
  );
}
