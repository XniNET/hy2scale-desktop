import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Toggle, Tooltip, toast } from '@hy2scale/ui';
import { connect, disconnect } from '@/api';
import { useLive } from '@/store/live';
import { fmtSince } from '@/utils/time';

/**
 * The main switch, under the brand on every page: whether traffic is
 * captured. The engine (gateways, node tree) runs either way.
 */
export default function ConnectSwitch() {
  const { t } = useTranslation();
  const st = useLive((s) => s.status);
  const [busy, setBusy] = useState(false);
  const state = st?.state.state ?? 'off';
  const on = state === 'on';
  const pending = busy || state === 'connecting';
  const cls = pending ? 'busy' : state === 'on' ? 'on' : state === 'error' ? 'error' : 'off';

  const toggle = async () => {
    if (pending || !st) return;
    setBusy(true);
    try {
      const s = on ? await disconnect() : await connect();
      if (s.state === 'error' && s.error) toast.error(s.error);
    } catch (e: any) {
      toast.error(String(e.message || e));
    } finally {
      setBusy(false);
    }
  };

  const label = pending ? t('conn.switching') : t(`conn.state.${state}`);
  const sub = state === 'on'
    ? t(`conn.mode.${st?.capture.mode ?? 'selective'}`)
    : state === 'error' ? (st?.state.error || '') : t('conn.offSub');
  const tip = [label, st && state !== 'off' ? `${t('conn.since')} ${fmtSince(st.state.since)}` : '', st?.state.error || '']
    .filter(Boolean).join('\n');

  return (
    <Tooltip content={tip}>
      <div className={clsx('cs', cls)} data-testid="connect-switch">
        <span className="cs-dot" onClick={toggle} />
        <div className="cs-text">
          <span className="cs-state">{label}</span>
          <span className="cs-sub">{sub}</span>
        </div>
        <Toggle checked={on || state === 'connecting'} disabled={pending || !st} onChange={toggle}
          aria-label={t('conn.switch')} data-testid="connect-toggle" />
      </div>
    </Tooltip>
  );
}
