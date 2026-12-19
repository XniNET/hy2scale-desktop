// What changed in each version, shown once after the app is updated
// (the welcome page's notes). The release build writes them into
// releases.generated.json from a summary of the commits, in every language
// the app speaks; a build of the repository as it is carries none.

import generated from './releases.generated.json';

export type Lang = 'en' | 'zh' | 'ko';
/** new: a new feature or a change in how something works; fix: a problem fixed */
export interface Note { kind: 'new' | 'fix'; text: Record<Lang, string> }

export const releases: Record<string, Note[]> = generated as Record<string, Note[]>;

/** The notes of version v (or the newest when v has none, for a demo). A
 * pre-release or test build (0.1.0-test.16, 0.1.0+abc) shows its release's
 * notes under its own version. */
export function notesOf(v: string, fallback = false): { version: string; notes?: Note[] } {
  if (releases[v]) return { version: v, notes: releases[v] };
  const base = v.split(/[-+]/)[0];
  if (base !== v && releases[base]) return { version: v, notes: releases[base] };
  if (!fallback) return { version: v };
  const latest = Object.keys(releases).sort().pop();
  return latest ? { version: latest, notes: releases[latest] } : { version: v };
}

const SEEN = 'hy-seen-version';

/** The version whose notes were last seen (or whose welcome was done). */
export const seenVersion = () => localStorage.getItem(SEEN) || '';
export const markSeen = (v: string) => { if (v) localStorage.setItem(SEEN, v); };
