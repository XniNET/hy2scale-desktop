import { useCallback } from 'react';
import type { EgressIP, FlowInfo } from '@/api';
import { useLive } from '@/store/live';
import { hostPart } from './flowUtils';

/**
 * Where a flow left the network: its exit path (the one taken) and that
 * path's last node's public address in the destination's family, as the
 * gateways and the node tree report it; a direct flow, this device's own
 * public address (the daemon finds it).
 */
export function useEgressOf() {
  const gateways = useLive((s) => s.status?.gateways);
  const own = useLive((s) => s.status?.public_ip);
  const tree = useLive((s) => s.tree);
  return useCallback((f: FlowInfo): { path?: string; ip?: string } => {
    const v6 = hostPart(f.dst).includes(':');
    const pick = (a?: string, b?: string) => (v6 ? a ?? b : b ?? a);
    // a direct connection leaves from this device
    if (f.action === 'default') return { ip: pick(own?.ipv6, own?.ipv4) };
    if (f.action !== 'exit') return {};
    const path = f.via?.[0] ?? f.paths?.[0];
    if (!path) return {};
    const hops = path.split('/');
    const last = hops[hops.length - 1];
    const egress = hops.length === 1
      ? gateways?.find((g) => g.name === last)?.egress
      : tree[hops.slice(0, -1).join('/')]?.find((p) => p.name === last)?.egress;
    const usable = (e?: EgressIP | null) => (e?.ok && e.ip ? String(e.ip) : undefined);
    return { path, ip: pick(usable(egress?.ipv6), usable(egress?.ipv4)) };
  }, [gateways, own, tree]);
}
