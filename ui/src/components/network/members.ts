import type { ClientNetwork } from '@/api';
import type { NodeEntry } from '@/components/nodes/model';

/**
 * Client network members as node entries (@name), for the topology: one
 * per member, the first network that has it winning, this device left out.
 */
export function memberEntries(nets: ClientNetwork[] | undefined): NodeEntry[] {
  const out: NodeEntry[] = [];
  const seen = new Set<string>();
  for (const n of nets || []) {
    if (!n.enabled) continue;
    for (const m of n.members) {
      if (m.device === n.device || m.path === 'local' || seen.has(m.name)) continue;
      seen.add(m.name);
      out.push({
        key: `@${m.name}`,
        name: `@${m.name}`,
        depth: 0,
        direction: 'member',
        connected: m.online,
        disabled: false,
        nested: false,
        native: true,
        incompatible: false,
        restricted: false,
        invisible: true,
        latency_ms: !m.online ? -1 : m.latency_ms ?? 0,
        tx_rate: 0,
        rx_rate: 0,
        max_rate: 0,
        exit_node: m.allow_exit,
      });
    }
  }
  return out;
}

/** Member paths usable as exit (@name), for exit choices. */
export function memberExits(nets: ClientNetwork[] | undefined): string[] {
  const out = new Set<string>();
  for (const n of nets || []) {
    if (!n.enabled) continue;
    for (const m of n.members) if (m.allow_exit && m.online && m.path !== 'local') out.add(`@${m.name}`);
  }
  return [...out];
}
