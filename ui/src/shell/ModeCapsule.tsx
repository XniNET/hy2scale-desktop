import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { IconGlobe, IconPower, IconSplit, Toggle } from '@hy2scale/ui';
import { useQueryClient } from '@tanstack/react-query';
import { patchNetwork } from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { PathHops } from '@/components/flows/FlowCells';
import { LANS, SCOPES, useCaptureMode, type Mode } from './captureMode';

/**
 * The title bar's mode switch: off / rule / global. The selected segment
 * shows its name and way of working; pressing it again switches that way
 * (rule: dynamic ↔ all; global: keep LAN direct ↔ everything). Hovering
 * opens the precise choices, the global exit among them.
 */
export default function ModeCapsule() {
  const { t } = useTranslation();
  const { mode, scope, lan, exit, modes, busy, paths, onLoss, press, choose, setOnLoss } = useCaptureMode();
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const { data: nets = [] } = useNetworks();
  const setNet = (id: string, enabled: boolean) => patchNetwork(id, { enabled }).then(() => qc.invalidateQueries({ queryKey: ['networks'] })).catch(() => {});
  const closeTimer = useRef<number>();

  const seg = (m: Mode, icon: React.ReactNode, sub?: string) => {
    const on = mode === m;
    const disabled = m === 'global' && !modes;
    return (
      <button type="button" className={clsx('mode-seg', m, on && 'on')} disabled={disabled || busy} onClick={() => press(m)}
        title={on ? undefined : t(`mode.${m}`)} data-testid={`mode-${m}`}>
        {icon}
        {on && <span className="mode-name">{t(`mode.${m}`)}</span>}
        {on && sub && <span className="mode-sub">{sub}</span>}
      </button>
    );
  };

  const show = () => { window.clearTimeout(closeTimer.current); setOpen(true); };
  const hide = () => { closeTimer.current = window.setTimeout(() => setOpen(false), 180); };

  return (
    <div className="mode-wrap" data-nodrag onMouseEnter={show} onMouseLeave={hide}>
      <div className={clsx('mode-capsule', busy && 'busy')} data-testid="mode-capsule">
        {seg('off', <IconPower size={14} />)}
        {seg('rule', <IconSplit size={14} />, modes ? t(`mode.scope.${scope}`) : undefined)}
        {seg('global', <IconGlobe size={14} />, mode === 'global' ? exit.join(', ') : undefined)}
      </div>
      {open && (
        <div className="mode-pop" data-testid="mode-pop">
          <div className={clsx('mode-row', mode === 'off' && 'on')} onClick={() => press('off')}>
            <IconPower size={16} /><div className="mode-row-text"><b>{t('mode.off')}</b><span>{t('mode.offHint')}</span></div>
          </div>
          <div className={clsx('mode-row', mode === 'rule' && 'on')}>
            <IconSplit size={16} /><div className="mode-row-text"><b>{t('mode.rule')}</b>
              <div className="mode-chips">
                {SCOPES.map((s) => (
                  <button type="button" key={s} disabled={!modes && s === 'all'} className={clsx('mode-chip', mode === 'rule' && scope === s && 'on')}
                    title={t(`mode.scope.${s}Hint`)} onClick={() => choose({ mode: 'rule', scope: s })}>{t(`mode.scope.${s}`)}</button>
                ))}
              </div></div>
          </div>
          <div className={clsx('mode-row', mode === 'global' && 'on', !modes && 'disabled')} title={modes ? undefined : t('mode.needsUpdate')}>
            <IconGlobe size={16} /><div className="mode-row-text"><b>{t('mode.global')}</b>
              <div className="mode-chips">
                {LANS.map((l) => (
                  <button type="button" key={l} disabled={!modes} className={clsx('mode-chip', mode === 'global' && lan === l && 'on')}
                    title={t(`mode.lan.${l}Hint`)} onClick={() => choose({ mode: 'global', lan: l, exit })}>{t(`mode.lan.${l}`)}</button>
                ))}
              </div>
              <span className="mode-label">{t('mode.exit')}</span>
              <div className="mode-chips">
                {paths.slice(0, 8).map((p) => (
                  <button type="button" key={p} disabled={!modes} className={clsx('mode-chip', exit.includes(p) && 'on')}
                    onClick={() => choose({ mode: 'global', exit: [p], lan })}><PathHops path={p} /></button>
                ))}
              </div></div>
          </div>
          <div className="mode-sep" />
          {nets.map((n) => (
            <div key={n.id} className="mode-row static">
              <div className="mode-row-text"><b>{n.name}</b><span>{n.ipv4} · {n.members.filter((m) => m.online).length}/{n.members.length}</span></div>
              <Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => setNet(n.id, e.target.checked)} />
            </div>
          ))}
          <div className="mode-row static">
            <div className="mode-row-text"><b>{t('settings.onLoss')}</b><span>{t('settings.onLossHint')}</span></div>
            <Toggle size="sm" checked={onLoss === 'block'} aria-label={t('settings.onLoss')}
              onChange={(e) => setOnLoss(e.target.checked)} />
          </div>
        </div>
      )}
    </div>
  );
}
