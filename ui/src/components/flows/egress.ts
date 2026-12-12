import { useCallback } from 'react';
import type { EgressIP, FlowInfo } from '@/api';
import { useLive } from '@/store/live';
import { hostPart } from './flowUtils';

/**
 * Where a flow left the network: its exit path (the one taken) and that
 * path's last node's public address in the destination's family, as the
 * gateways and the node tree report it. Direct flows leave from this
 * device, whose public address is not known here.
 */
export function useEgressOf() {
  const gateways = useLive((s) => s.status?.gateways);
  const tree = useLive((s) => s.tree);
  return useCallback((f: FlowInfo): { path?: string; ip?: string } => {
    if (f.action !== 'exit') return {};
    const path = f.via?.[0] ?? f.paths?.[0];
    if (!path) return {};
    const hops = path.split('/');
    const last = hops[hops.length - 1];
    const egress = hops.length === 1
      ? gateways?.find((g) => g.name === last)?.egress
      : tree[hops.slice(0, -1).join('/')]?.find((p) => p.name === last)?.egress;
    const usable = (e?: EgressIP | null) => (e?.ok && e.ip ? String(e.ip) : undefined);
    const v6 = hostPart(f.dst).includes(':');
    const ip = v6 ? usable(egress?.ipv6) ?? usable(egress?.ipv4) : usable(egress?.ipv4) ?? usable(egress?.ipv6);
    return { path, ip };
  }, [gateways, tree]);
}
