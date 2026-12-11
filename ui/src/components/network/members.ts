import type { ClientNetwork } from '@/api';

/** Member paths usable as exit (@name), for exit choices. */
export function memberExits(nets: ClientNetwork[] | undefined): string[] {
  const out = new Set<string>();
  for (const n of nets || []) {
    if (!n.enabled) continue;
    for (const m of n.members) if (m.allow_exit && m.online && m.path !== 'local') out.add(`@${m.name}`);
  }
  return [...out];
}
