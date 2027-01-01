import type { FlowInfo } from '@/api';

/** A program that belongs to an app: the app itself, a helper, a service. */
export interface AppProgram { key: string; name: string; path?: string; live: number; bytes: number }

/** An app and the programs seen of it. */
export interface AppGroup extends AppProgram { programs: AppProgram[] }

export interface AppGroups {
  apps: AppGroup[];
  /** the key of a flow's app; '' when its program is not known */
  of: (f: FlowInfo) => string;
}

const fold = (s: string) => s.toLowerCase();

/** The key of a flow's program (its file, else its name). */
export const programKey = (f: FlowInfo): string => fold(f.process_path || f.process || '');
const ownKey = (f: FlowInfo): string => fold(f.app_path || f.app || '') || programKey(f);

export const appName = (f: FlowInfo): string => f.app || f.process || '';
export const appPathOf = (f: FlowInfo): string | undefined => f.app_path || f.process_path;
/** The program's name when it is not the app's own (a helper, a command). */
export const partName = (f: FlowInfo): string => (f.process && f.app && f.process !== f.app ? f.process : '');

/**
 * The apps behind the flows, by name. A background service of Windows says
 * only the folder its app is installed in: it joins the app seen from there.
 */
export function groupApps(live: FlowInfo[], recent: FlowInfo[]): AppGroups {
  const all = [...live, ...recent];
  const joined = new Map<string, string>();
  for (const f of all) {
    const key = ownKey(f);
    if (!f.app_root || joined.has(key)) continue;
    const root = fold(f.app_root);
    const main = all.find((x) => !x.app_root && x.app_path && fold(x.app_path).startsWith(root));
    if (main) joined.set(key, ownKey(main));
  }
  const of = (f: FlowInfo) => { const key = ownKey(f); return joined.get(key) ?? key; };
  const map = new Map<string, AppGroup>();
  const seen = new Set<number>();
  const add = (f: FlowInfo, n: number) => {
    if (seen.has(f.id)) return;
    seen.add(f.id);
    const key = of(f);
    if (!key) return;
    const bytes = (f.up || 0) + (f.down || 0);
    let app = map.get(key);
    if (!app) { app = { key, name: appName(f), path: appPathOf(f), live: 0, bytes: 0, programs: [] }; map.set(key, app); }
    // the app's own name, not that of a service that joined it
    else if (ownKey(f) === key) { app.name = appName(f); app.path = appPathOf(f); }
    app.live += n; app.bytes += bytes;
    const pk = programKey(f);
    let p = app.programs.find((x) => x.key === pk);
    if (!p) { p = { key: pk, name: f.process || appName(f), path: f.process_path, live: 0, bytes: 0 }; app.programs.push(p); }
    p.live += n; p.bytes += bytes;
  };
  for (const f of live) add(f, 1);
  for (const f of recent) add(f, 0);
  const byName = (a: AppProgram, b: AppProgram) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key);
  const apps = [...map.values()].sort(byName);
  for (const a of apps) a.programs.sort(byName);
  return { apps, of };
}

/** Whether an app has more to show than itself. */
export const hasParts = (a: AppGroup): boolean => a.programs.length > 1 || (a.programs.length === 1 && a.programs[0].name !== a.name);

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

/** What makes two values the same app: a Windows store app's folder names its version, which an update changes. */
export const appKey = (v: string): string =>
  v.toLowerCase().replace(/(\\windowsapps\\[^\\_]+)_[^\\_]*_[^\\_]*_[^\\_]*(_[^\\_]+)(?=\\)/, '$1$2');

export interface AppChoice { value: string; name: string; path?: string }

/** The apps a rule can name: those seen, and its own values. */
export function appChoices(apps: AppGroup[], values: string[]): AppChoice[] {
  // one entry per app (it covers its parts), then the programs run under
  // it that are something of their own (a command in a terminal)
  const seen = new Map<string, AppChoice>();
  const list = (path: string | undefined, name: string, label = name) => {
    const value = path || name;
    if (value && !seen.has(appKey(value))) seen.set(appKey(value), { value, name: label, path: path || undefined });
  };
  for (const a of apps) {
    list(a.path, a.name);
    for (const p of a.programs) if (!isPartOf(p.path, a.path)) list(p.path, p.name, `${a.name} › ${appLabel(p.name)}`);
  }
  // the rule's own values stay listed (chosen by hand, or not seen lately);
  // one that names a seen app by an older version's path is that app
  const taken = new Set<string>();
  for (const v of values) {
    const key = appKey(v);
    const app = seen.get(key);
    if (app && !taken.has(key)) app.value = v;
    else if (!app || app.value !== v) seen.set(v.toLowerCase(), { value: v, name: app?.name ?? appLabel(v), path: app?.path ?? (isPath(v) ? v : undefined) });
    taken.add(key);
  }
  return [...seen.values()];
}
