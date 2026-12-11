// Exit paths as the client sees them: every path reachable through the
// gateways and the nested tree, and why a given path is not usable (the
// same reasons hy2scale's backend reports: a loop, nesting off on the
// previous hop, disabled, unreachable). Computed here from the live
// status, the tree and the configuration; nothing is asked of the daemon.
import { useMemo } from 'react';
import { useLive } from '@/store/live';
import { useConfig } from '@/hooks/useConfig';
import type { ExitIface, Tree, TreePeer } from '@/api';

export type PathReason = 'loop' | 'nested' | 'disabled' | 'offline';

/** A path's state: ok, or the first hop (0-based) that blocks it and why. */
export interface PathStatus {
  path: string;
  ok: boolean;
  hop: number;
  reason?: PathReason;
}

export interface ExitTopology {
  /** every reachable path, gateways first, depth first ("G1", "G1/X", "G1/X/Z") */
  paths: string[];
  /** a path's state; undefined while the daemon's state is unknown */
  status: (path: string) => PathStatus | undefined;
  /** routes to a node: itself as a gateway, or through one gateway */
  routesTo: (name: string) => string[];
  /** some hop of the path is reached over several connections */
  multiConn: (path: string) => boolean;
  /** gateway node names (actual names when known) */
  gateways: Set<string>;
  /** the interfaces the path's last node offers as exit interface;
   *  undefined: it offers no choice (an older node) or is unknown */
  ifacesAt: (path: string) => ExitIface[] | undefined;
}

interface Gw { hop: string; connected: boolean; conns: number; disabled: boolean; addrs: number; ifaces?: ExitIface[] }

const segsOf = (path: string) => path.split('/').map((s) => s.trim()).filter(Boolean);

/** Builds the topology from the live data and the configuration (pure). */
export function buildTopology(gws: Gw[], tree: Tree, nested: Set<string>, disabled: Set<string>, known: boolean): ExitTopology {
  const byHop = new Map(gws.map((g) => [g.hop, g]));
  const kidsOf = (p: string): TreePeer[] | undefined => tree[p];
  const peerAt = (segs: string[]): TreePeer | undefined => {
    if (segs.length < 2) return undefined;
    return kidsOf(segs.slice(0, -1).join('/'))?.find((k) => k.name === segs[segs.length - 1]);
  };

  const status = (path: string): PathStatus | undefined => {
    const segs = segsOf(path);
    if (!segs.length || !known) return undefined;
    const bad = (hop: number, reason: PathReason): PathStatus => ({ path, ok: false, hop, reason });
    const seen = new Set<string>();
    for (let i = 0; i < segs.length; i++) {
      if (seen.has(segs[i])) return bad(i, 'loop');
      seen.add(segs[i]);
    }
    const g = byHop.get(segs[0]);
    if (!g) {
      // a bare name that is no gateway: usable through one (expand)
      if (segs.length === 1 && gws.some((x) => x.connected && !x.disabled && kidsOf(x.hop)?.some((k) => k.name === segs[0] && k.connected !== false))) {
        return { path, ok: true, hop: 0 };
      }
      return bad(0, 'offline');
    }
    if (g.disabled || disabled.has(segs[0])) return bad(0, 'disabled');
    if (!g.connected) return bad(0, 'offline');
    for (let i = 1; i < segs.length; i++) {
      const parent = segs.slice(0, i);
      const pkey = parent.join('/');
      const kids = kidsOf(pkey);
      const parentPeer = peerAt(parent);
      if (!kids) {
        if (!nested.has(pkey) || (parentPeer && !parentPeer.nested)) return bad(i, 'nested');
        return bad(i, 'offline');
      }
      const child = kids.find((k) => k.name === segs[i]);
      if (!child) return bad(i, parentPeer && !parentPeer.nested ? 'nested' : 'offline');
      if (child.disabled || disabled.has(segs.slice(0, i + 1).join('/'))) return bad(i, 'disabled');
      if (child.connected === false) return bad(i, 'offline');
    }
    return { path, ok: true, hop: segs.length };
  };

  const paths: string[] = [];
  const walk = (p: string, depth: number) => {
    paths.push(p);
    if (depth >= 8) return;
    for (const k of kidsOf(p) || []) {
      const q = `${p}/${k.name}`;
      if (status(q)?.ok) walk(q, depth + 1);
    }
  };
  for (const g of gws) if (status(g.hop)?.ok) walk(g.hop, 1);

  const routesTo = (name: string): string[] => {
    const out: string[] = [];
    const g = byHop.get(name);
    if (g && g.connected && !g.disabled) out.push(name);
    for (const x of gws) {
      if (x.hop === name || !x.connected || x.disabled) continue;
      const q = `${x.hop}/${name}`;
      if (kidsOf(x.hop)?.some((k) => k.name === name) && status(q)?.ok) out.push(q);
    }
    return out;
  };

  const multiConn = (path: string): boolean => {
    const segs = segsOf(path);
    const g = byHop.get(segs[0]);
    if (!g) return false;
    if (g.conns > 1 || g.addrs > 1) return true;
    for (let i = 1; i < segs.length; i++) {
      const p = peerAt(segs.slice(0, i + 1));
      if (!p) return false;
      if ((p.conns ?? 0) > 1) return true;
    }
    return false;
  };

  const ifacesAt = (path: string): ExitIface[] | undefined => {
    const segs = segsOf(path);
    if (!segs.length) return undefined;
    if (segs.length === 1) {
      const g = byHop.get(segs[0]);
      if (g) return g.ifaces;
      // a bare name reached through a gateway
      for (const x of gws) {
        const k = kidsOf(x.hop)?.find((c) => c.name === segs[0]);
        if (k) return k.attrs?.exit_ifaces as ExitIface[] | undefined;
      }
      return undefined;
    }
    return peerAt(segs)?.attrs?.exit_ifaces as ExitIface[] | undefined;
  };

  return { paths, status, routesTo, multiConn, gateways: new Set(byHop.keys()), ifacesAt };
}

/**
 * The exit topology from the live store and the configuration. The
 * gateways' part of the status is read as a signature, so the result
 * changes only when something it uses changes (not every second).
 */
export function useExitTopology(): ExitTopology {
  const { data } = useConfig();
  const tree = useLive((s) => s.tree);
  const known = useLive((s) => s.status !== null);
  const sig = useLive((s) => JSON.stringify((s.status?.gateways || []).map((g) => [g.name, g.actual || '', g.connected, g.conns || 0, g.exit_ifaces ?? null])));
  const cfg = data?.config;
  return useMemo(() => {
    const live = JSON.parse(sig) as [string, string, boolean, number, ExitIface[] | null][];
    const conf = cfg?.gateways || [];
    // configured name → node name (paths use the node's own name)
    const alias = new Map(live.filter((g) => g[1]).map((g) => [g[0], g[1]]));
    const norm = (p: string) => {
      const segs = segsOf(p);
      if (segs.length && alias.has(segs[0])) segs[0] = alias.get(segs[0])!;
      return segs.join('/');
    };
    const gws: Gw[] = conf.map((c) => {
      const l = live.find((g) => g[0] === c.name);
      return {
        hop: l?.[1] || c.name,
        connected: !!l?.[2],
        conns: l?.[3] || 0,
        disabled: !!c.disabled,
        addrs: c.addrs?.length || 0,
        ifaces: l?.[4] ?? undefined,
      };
    });
    // gateways the daemon reports but the cached configuration lacks
    for (const l of live) {
      if (!conf.some((c) => c.name === l[0])) gws.push({ hop: l[1] || l[0], connected: l[2], conns: l[3], disabled: false, addrs: 0, ifaces: l[4] ?? undefined });
    }
    return buildTopology(gws, tree, new Set((cfg?.nested || []).map(norm)), new Set((cfg?.disabled_paths || []).map(norm)), known);
  }, [sig, tree, cfg, known]);
}

