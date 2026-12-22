import { useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { MultiSelect, IconFolderOpen } from '@hy2scale/ui';
import { shellAction } from '@/api';
import { inAppWindow } from '@/shell/native';
import { subscribeFlows, useLive } from '@/store/live';
import AppIcon, { rememberIcon } from '@/components/flows/AppIcon';
import { groupApps } from '@/components/flows/apps';

/** A value of the app field as shown: a path by its program's name, a name as it is. */
export function appLabel(value: string): string {
  if (!/[\\/]/.test(value)) return value;
  const parts = value.split(/[\\/]+/).filter(Boolean);
  // a program inside a macOS bundle goes by its bundle
  const bundle = parts.find((p) => /\.app$/i.test(p));
  return (bundle ?? parts[parts.length - 1] ?? value).replace(/\.(exe|app)$/i, '');
}

/** A program that is only a part of its app: from the app's bundle or folder, or a web view. */
function isPartOf(program?: string, app?: string): boolean {
  if (!program || !app || /\.xpc\/|\\msedgewebview2\.exe$/i.test(program)) return true;
  const root = /\.app$/i.test(app) ? `${app}/` : app.slice(0, Math.max(app.lastIndexOf('/'), app.lastIndexOf('\\')) + 1);
  return program.toLowerCase().startsWith(root.toLowerCase());
}

const isPath = (v: string) => /[\\/]/.test(v);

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
    // one entry per app (it covers its parts), then the programs run under
    // it that are something of their own (a command in a terminal)
    const seen = new Map<string, { value: string; name: string; path?: string }>();
    const list = (path: string | undefined, name: string, label = name) => {
      const value = path || name;
      if (value && !seen.has(value.toLowerCase())) seen.set(value.toLowerCase(), { value, name: label, path: path || undefined });
    };
    for (const a of groupApps(flows?.live ?? [], flows?.recent ?? []).apps) {
      list(a.path, a.name);
      for (const p of a.programs) if (!isPartOf(p.path, a.path)) list(p.path, p.name, `${a.name} › ${appLabel(p.name)}`);
    }
    // the rule's own values stay listed (chosen by hand, or not seen lately)
    for (const v of values) {
      const key = v.toLowerCase();
      if (!seen.has(key)) seen.set(key, { value: v, name: appLabel(v), path: isPath(v) ? v : undefined });
    }
    return [...seen.values()]
      .sort((a, b) => appLabel(a.name).localeCompare(appLabel(b.name)))
      .map((a) => ({
        value: a.value,
        label: appLabel(a.name),
        detail: a.path,
        icon: <AppIcon name={appLabel(a.name)} path={a.path} size={16} />,
      }));
  }, [flows, values]);

  const add = (v: string) => {
    if (v && !values.some((x) => x.toLowerCase() === v.toLowerCase())) onChange([...values, v]);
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
