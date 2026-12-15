import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { HoverCard, HoverTip, IconGlobe, IconPower, IconSplit, IconUsers, Toggle } from '@hy2scale/ui';
import { useQueryClient } from '@tanstack/react-query';
import { patchNetwork } from '@/api';
import { useNetworks } from '@/hooks/useNetworks';
import { PathHops } from '@/components/flows/FlowCells';
import { LANS, SCOPES, modeKey, useCaptureMode, type Mode } from './captureMode';

type Capture = ReturnType<typeof useCaptureMode>;

/**
 * The top bar's mode switch: off / rule / global. The selected segment
 * shows its name and way of working; pressing it again switches that way
 * (rule: dynamic ↔ all; global: keep LAN direct ↔ everything). Hovering
 * opens the precise choices, the global exit among them.
 */
export default function ModeCapsule() {
  const { t } = useTranslation();
  const c = useCaptureMode();
  const { mode, scope, exit, rules, members, exitable, busy, press } = c;

  const seg = (m: Mode, icon: React.ReactNode, sub?: string) => {
    const on = mode === m;
    const disabled = m === 'global' && !exitable;
    return (
      <button type="button" className={clsx('mode-seg', m, on && 'on')} disabled={disabled || busy} onClick={() => press(m)}
        aria-label={t(modeKey(m, rules, scope))} data-testid={`mode-${m}`}>
        {icon}
        {on && <span className="mode-name">{t(modeKey(m, rules, scope))}</span>}
        {on && sub && <span className="mode-sub">{sub}</span>}
      </button>
    );
  };

  return (
    <HoverCard className="mode-card" content={<ModePanel c={c} />}>
      <div className="mode-wrap" data-nodrag>
        <div className={clsx('mode-capsule', busy && 'busy')} data-testid="mode-capsule">
          {seg('off', <IconPower size={14} />)}
          {seg('rule', members ? <IconUsers size={14} /> : <IconSplit size={14} />)}
          {seg('global', <IconGlobe size={14} />, mode === 'global' ? exit.join(', ') : undefined)}
        </div>
      </div>
    </HoverCard>
  );
}

/**
 * The sidebar's mode switch: one round button in the current mode's colour.
 * A click turns capture on or off; hovering opens the precise choices.
 */
export function ModeButton() {
  const { t } = useTranslation();
  const c = useCaptureMode();
  const Icon = c.mode === 'global' ? IconGlobe : c.mode === 'rule' ? (c.members ? IconUsers : IconSplit) : IconPower;
  return (
    <HoverCard className="mode-card" side="right" content={<ModePanel c={c} />}>
      <button type="button" className={clsx('mode-orb', c.mode, c.busy && 'busy')} disabled={c.busy} onClick={c.toggle}
        aria-label={t(modeKey(c.mode, c.rules, c.scope))} data-testid="mode-orb">
        <Icon size={17} />
      </button>
    </HoverCard>
  );
}

/** The precise choices: mode and its ways, the global exit, networks, loss behaviour. */
function ModePanel({ c }: { c: Capture }) {
  const { t } = useTranslation();
  const { mode, scope, lan, exit, modes, rules, exitable, paths, onLoss, press, choose, setOnLoss } = c;
  const qc = useQueryClient();
  const { data: nets = [] } = useNetworks();
  const setNet = (id: string, enabled: boolean) => patchNetwork(id, { enabled }).then(() => qc.invalidateQueries({ queryKey: ['networks'] })).catch(() => {});
  return (
    <div className="mode-pop" data-testid="mode-pop">
    <div className={clsx('mode-row', mode === 'off' && 'on')} onClick={() => press('off')}>
      <IconPower size={16} /><div className="mode-row-text"><b>{t('mode.off')}</b><span>{t('mode.offHint')}</span></div>
    </div>
    <div className={clsx('mode-row', mode === 'rule' && 'on')} onClick={rules ? undefined : () => choose({ mode: 'rule' })}>
      {/* the group's name: its ways below say the rest */}
      {rules ? <IconSplit size={16} /> : <IconUsers size={16} />}<div className="mode-row-text"><b>{t(rules ? 'mode.rule' : 'mode.members')}</b>
        {rules ? (
          <div className="mode-chips">
            {SCOPES.map((s) => (
              <HoverTip key={s} label={t(`mode.scope.${s}Hint`)}><button type="button" disabled={!modes && s === 'all'} className={clsx('mode-chip', mode === 'rule' && scope === s && 'on')} onClick={() => choose({ mode: 'rule', scope: s })}>{t(`mode.scope.${s}`)}</button></HoverTip>
            ))}
          </div>
        ) : <span>{t('mode.membersHint')}</span>}</div>
    </div>
    <div className={clsx('mode-row', mode === 'global' && 'on', !exitable && 'disabled')}>
      <IconGlobe size={16} /><div className="mode-row-text"><b>{t('mode.global')}</b>
        {!exitable && <span>{t('mode.noExit')}</span>}
        <div className="mode-chips">
          {LANS.map((l) => (
            <HoverTip key={l} label={t(`mode.lan.${l}Hint`)}><button type="button" disabled={!exitable} className={clsx('mode-chip', mode === 'global' && lan === l && 'on')} onClick={() => choose({ mode: 'global', lan: l, exit })}>{t(`mode.lan.${l}`)}</button></HoverTip>
          ))}
        </div>
        <span className="mode-label">{t('mode.via')}</span>
        <div className="mode-chips">
          {/* a few node paths, then every member that allows exit */}
          {[...paths.filter((p) => !p.startsWith('@')).slice(0, 6), ...paths.filter((p) => p.startsWith('@'))].map((p) => (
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
  );
}
