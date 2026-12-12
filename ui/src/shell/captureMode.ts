import { useState } from 'react';
import { toast } from '@hy2scale/ui';
import { connect, disconnect, type CaptureMode } from '@/api';
import { useLive } from '@/store/live';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { useExitTopology } from '@/components/exit/topology';
import { useNetworks } from '@/hooks/useNetworks';
import { memberExits } from '@/components/network/members';

export type Mode = 'off' | 'rule' | 'global';
export const SCOPES = ['dynamic', 'all'] as const;
export const LANS = ['direct', 'exit'] as const;

/**
 * The capture mode as the title bar and the tray show it: off (not
 * connected), rule (dynamic or all traffic) or global (one exit; LAN
 * direct or not), and the actions that change it.
 */
export function useCaptureMode() {
  const st = useLive((s) => s.status);
  const { data: doc } = useConfig();
  const save = useSaveConfig();
  const topo = useExitTopology();
  const { data: nets } = useNetworks();
  // exits: node paths, then members that allow it (@name)
  const paths = [...topo.paths, ...memberExits(nets)];
  const [busy, setBusy] = useState(false);

  const cap: CaptureMode | undefined = doc?.config.capture;
  const modes = cap !== undefined; // the service knows capture modes
  const running = st?.state.state === 'on' || st?.state.state === 'connecting';
  const mode: Mode = !running ? 'off' : cap?.mode === 'global' ? 'global' : 'rule';
  const scope = cap?.scope || 'dynamic';
  const lan = cap?.lan || 'direct';
  const exit = cap?.exit?.length ? cap.exit : paths.slice(0, 1);

  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { toast.error(String((e as Error).message || e)); } finally { setBusy(false); }
  };
  const setCapture = (next: Partial<CaptureMode>) => save((c) => { c.capture = { ...(c.capture || {}), ...next }; });
  const ensureOn = async () => { if (!running) { const s = await connect(); if (s.state === 'error' && s.error) throw new Error(s.error); } };

  /** Selects a mode; pressing the selected one switches its way of working. */
  const press = (m: Mode) => run(async () => {
    if (m === 'off') { if (running) await disconnect(); return; }
    if (m === mode) {
      if (!modes) return;
      if (m === 'rule') await setCapture({ scope: scope === 'dynamic' ? 'all' : 'dynamic' });
      else await setCapture({ lan: lan === 'direct' ? 'exit' : 'direct' });
      return;
    }
    if (modes) await setCapture(m === 'global' ? { mode: 'global', exit } : { mode: 'rule' });
    else if (m === 'global') return;
    await ensureOn();
  });
  /** Sets the given choices and connects. */
  const choose = (next: Partial<CaptureMode>) => run(async () => { await setCapture(next); await ensureOn(); });
  const setOnLoss = (block: boolean) => run(() => save((c) => { c.tun = { ...c.tun, on_loss: block ? 'block' : 'open' }; }));

  return {
    mode, scope, lan, exit, modes, running, busy, paths,
    onLoss: (doc?.config.tun.on_loss || 'block') as 'block' | 'open',
    press, choose, setOnLoss,
    /** On or off; on comes back in the configured mode. */
    toggle: () => (mode === 'off' ? press(cap?.mode === 'global' && modes ? 'global' : 'rule') : press('off')),
  };
}
