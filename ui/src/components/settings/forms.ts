// Form state of the settings tabs lives in the page, so switching tabs
// keeps unsaved edits. Each form is seeded once from the first fetch after
// mount (useServerFormInit) and re-seeded only after its own save.
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRelayUsage, setMemberRelayMode, setRelayBudget } from '@/api';
import type { BBRProfile } from '@/api';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { useServerFormInit } from '@/hooks/useFormInit';
import { MTU_DEFAULT, validDNS, validMTU, validRemoteDNS } from './validate';
import { emptyPolicy } from '@/components/policy/shared';

type ConfigQuery = ReturnType<typeof useConfig>;

export interface Row { id: number; value: string }

const split = (s?: string) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

function useRows() {
  const next = useRef(1);
  const [rows, setRows] = useState<Row[]>([]);
  return {
    rows,
    seed: (values: string[]) => setRows(values.map((value) => ({ id: next.current++, value }))),
    add: () => setRows((r) => [...r, { id: next.current++, value: '' }]),
    remove: (row: Row) => setRows((r) => r.filter((x) => x.id !== row.id)),
    edit: (row: Row, value: string) => setRows((r) => r.map((x) => (x.id === row.id ? { ...x, value } : x))),
    set: setRows,
  };
}

/**
 * A settings form saved with the others from the page's dock: whether it
 * has unsaved edits, whether they can be saved, saving them (throws on
 * failure; the page reports), and putting back what was last saved.
 */
export interface DockForm {
  dirty: boolean;
  invalid: boolean;
  save: () => Promise<void>;
  revert: () => void;
}

/** The depth limit of rule sets (every rule group): core's range and default. */
export const DEPTH_DEFAULT = 16;
const validDepth = (s: string) => s.trim() === '' || (/^\d+$/.test(s.trim()) && +s >= 2 && +s <= 64);

export function useGeneralForm(q: ConfigQuery) {
  const save = useSaveConfig({ checkCapture: true });
  const [name, setName] = useState('');
  const [depth, setDepth] = useState('');
  const saved = useRef({ name: '', depth: '' });
  const seed = (n: string, d: string) => { saved.current = { name: n, depth: d }; setName(n); setDepth(d); };
  const resync = useServerFormInit(q, (d) => seed(d.config.name || '', String(d.config.policy?.max_depth || DEPTH_DEFAULT)));
  const depthChanged = (Number(depth.trim()) || DEPTH_DEFAULT) !== (Number(saved.current.depth) || DEPTH_DEFAULT);
  const dock: DockForm = {
    dirty: name.trim() !== saved.current.name || depthChanged,
    invalid: !validDepth(depth),
    save: async () => {
      const n = Number(depth.trim()) || DEPTH_DEFAULT;
      await save((c) => {
        c.name = name.trim();
        if (depthChanged) (c.policy ??= emptyPolicy()).max_depth = n;
      });
      saved.current = { name: name.trim(), depth: String(n) };
      resync();
    },
    revert: () => { setName(saved.current.name); setDepth(saved.current.depth); },
  };
  return { name, setName, depth, setDepth, depthBad: !validDepth(depth), dock };
}

export function useNetworkForm(q: ConfigQuery) {
  const save = useSaveConfig();
  const dns = useRows();
  const remote = useRows();
  const [mtu, setMtu] = useState('');
  const [adapter, setAdapter] = useState('');
  const [onLoss, setOnLoss] = useState<'block' | 'open'>('block');
  const [blockDoh, setBlockDoh] = useState(true);
  const [bbrProfile, setBbrProfile] = useState<BBRProfile>('');
  type Values = { dns: string[]; remote: string[]; mtu: string; adapter: string; onLoss: 'block' | 'open'; blockDoh: boolean; bbrProfile: BBRProfile };
  const saved = useRef<Values | null>(null);
  const seed = (v: Values) => {
    saved.current = v;
    dns.seed(v.dns);
    remote.seed(v.remote);
    setMtu(v.mtu);
    setAdapter(v.adapter);
    setOnLoss(v.onLoss);
    setBlockDoh(v.blockDoh);
    setBbrProfile(v.bbrProfile);
  };
  const resync = useServerFormInit(q, (d) => seed({
    dns: split(d.config.dns_upstreams),
    remote: split(d.config.dns?.remote),
    mtu: String(d.config.tun?.mtu || MTU_DEFAULT),
    adapter: d.config.tun?.name || '',
    onLoss: d.config.tun?.on_loss === 'open' ? 'open' : 'block',
    blockDoh: d.config.dns?.block_doh !== false,
    // "standard" is the default, shown as it
    bbrProfile: d.config.bbr_profile === 'standard' ? '' : d.config.bbr_profile || '',
  }));
  const dnsBad = dns.rows.some((r) => r.value.trim() !== '' && !validDNS(r.value));
  const remoteBad = remote.rows.some((r) => r.value.trim() !== '' && !validRemoteDNS(r.value));
  const mtuBad = !validMTU(mtu);
  const now: Values = {
    dns: dns.rows.map((r) => r.value.trim()).filter(Boolean),
    remote: remote.rows.map((r) => r.value.trim()).filter(Boolean),
    mtu: mtu.trim() === '' ? String(MTU_DEFAULT) : mtu.trim(),
    adapter: adapter.trim(),
    onLoss,
    blockDoh,
    bbrProfile,
  };
  const dock: DockForm = {
    dirty: !!saved.current && JSON.stringify(now) !== JSON.stringify(saved.current),
    invalid: dnsBad || remoteBad || mtuBad,
    save: async () => {
      await save((c) => {
        c.dns_upstreams = now.dns.join(',');
        c.tun = { ...c.tun, mtu: Number(now.mtu), name: now.adapter, on_loss: now.onLoss };
        c.dns = { ...c.dns, block_doh: now.blockDoh, remote: now.remote.join(',') || undefined };
        c.bbr_profile = now.bbrProfile || undefined;
      });
      saved.current = now;
      resync();
    },
    revert: () => { if (saved.current) seed(saved.current); },
  };
  return { dns, remote, remoteBad, mtu, setMtu, adapter, setAdapter, onLoss, setOnLoss, blockDoh, setBlockDoh, bbrProfile, setBbrProfile, dnsBad, mtuBad, dock };
}

/** What this device relays for other members at most (empty = no limit), in Mbps. */
export function useRelayForm() {
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['relay-usage'], queryFn: getRelayUsage, refetchInterval: 5000 });
  const [total, setTotal] = useState('');
  const [pair, setPair] = useState('');
  const [perHop, setPerHop] = useState(false);
  const saved = useRef<{ total: string; pair: string; perHop: boolean } | null>(null);
  useEffect(() => {
    if (!data || saved.current) return;
    saved.current = { total: toMbps(data.budget.total_kbps), pair: toMbps(data.budget.pair_kbps), perHop: data.mode === 'terminate' };
    setTotal(saved.current.total);
    setPair(saved.current.pair);
    setPerHop(saved.current.perHop);
  }, [data]);
  const bad = (v: string) => v.trim() !== '' && !(parseFloat(v) >= 0);
  const dock: DockForm = {
    dirty: !!saved.current && (total.trim() !== saved.current.total || pair.trim() !== saved.current.pair || perHop !== saved.current.perHop),
    invalid: bad(total) || bad(pair),
    save: async () => {
      await setRelayBudget({ total_kbps: toKbps(total), pair_kbps: toKbps(pair) });
      if (perHop !== saved.current?.perHop) await setMemberRelayMode(perHop ? 'terminate' : 'forward');
      saved.current = { total: total.trim(), pair: pair.trim(), perHop };
      qc.invalidateQueries({ queryKey: ['relay-usage'] });
    },
    revert: () => { if (saved.current) { setTotal(saved.current.total); setPair(saved.current.pair); setPerHop(saved.current.perHop); } },
  };
  return { total, setTotal, pair, setPair, perHop, setPerHop, kbps: data?.kbps ?? 0, totalBad: bad(total), pairBad: bad(pair), dock };
}

const toMbps = (kbps: number) => (kbps > 0 ? String(+(kbps / 1000).toFixed(2)) : '');
const toKbps = (mbps: string) => Math.round((parseFloat(mbps) || 0) * 1000);

export type GeneralForm = ReturnType<typeof useGeneralForm>;
export type NetworkForm = ReturnType<typeof useNetworkForm>;
export type RelayForm = ReturnType<typeof useRelayForm>;
