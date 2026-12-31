import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { HoverCard, IconGlobe, IconPower, IconSplit, IconUsers, SegmentedControl, Toggle } from '@hy2scale/ui';
import { PathHops } from '@/components/flows/FlowCells';
import { LANS, SCOPES, modeKey, scopeItem, useCaptureMode, type Mode } from './captureMode';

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
  const { mode, scope, exit, rules, members, exitable, busy, press, group, groups } = c;
  const groupName = groups.find((g) => g.id === group)?.name;

  const seg = (m: Mode, icon: React.ReactNode, sub?: string) => {
    const on = mode === m;
    const disabled = m === 'global' && !exitable;
    return (
      <button type="button" className={clsx('mode-seg', m, on && 'on', m === 'rule' && c.unusable && 'bad')} disabled={disabled || busy} onClick={() => press(m)}
        aria-label={t(modeKey(m, rules, scope))} data-testid={`mode-${m}`}>
        {icon}
        {on && <span className="mode-name">{t(modeKey(m, rules, scope))}</span>}
        {on && sub && <ModeSub text={sub} />}
      </button>
    );
  };

  return (
    <HoverCard className="mode-card" content={<ModePanel c={c} />}>
      <div className="mode-wrap" data-nodrag>
        <div className={clsx('mode-capsule', busy && 'busy')} data-testid="mode-capsule">
          {seg('off', <IconPower size={14} />)}
          {seg('rule', members ? <IconUsers size={14} /> : <IconSplit size={14} />, mode === 'rule' ? groupName : undefined)}
          {seg('global', <IconGlobe size={14} />, mode === 'global' ? exit.join(', ') : undefined)}
        </div>
      </div>
    </HoverCard>
  );
}

/**
 * A segment's way of working (the exit's path): at most a set width; a
 * longer one pans to its end and back, pausing at each.
 */
function ModeSub({ text }: { text: string }) {
  const view = useRef<HTMLSpanElement>(null);
  const inner = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);
  useLayoutEffect(() => {
    const v = view.current, i = inner.current;
    if (!v || !i) return;
    const measure = () => setOver(Math.max(0, Math.ceil(i.scrollWidth - v.clientWidth)));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(v);
    return () => ro.disconnect();
  }, [text]);
  return (
    <span className="mode-sub" title={text}>
      <span ref={view} className={clsx('mode-sub-view', over > 0 && 'pans')}
        style={{ '--pan': `-${over}px`, '--pan-time': `${(4 + over / 30).toFixed(1)}s` } as React.CSSProperties}>
        <span ref={inner} className="mode-sub-text">{text}</span>
      </span>
    </span>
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
      <button type="button" className={clsx('mode-orb', c.mode, c.mode === 'rule' && c.unusable && 'bad', c.busy && 'busy')} disabled={c.busy} onClick={c.toggle}
        aria-label={t(modeKey(c.mode, c.rules, c.scope))} data-testid="mode-orb">
        <Icon size={17} />
      </button>
    </HoverCard>
  );
}

/** The precise choices: mode and its ways, the global exit, loss behaviour
 * (a network is switched on or off where it is: the members page). */
function ModePanel({ c }: { c: Capture }) {
  const { t } = useTranslation();
  const { mode, scope, lan, exit, modes, rules, exitable, paths, onLoss, press, choose, setOnLoss, group, groups } = c;
  const ways = rules || groups.length > 0;
  return (
    <div className="mode-pop" data-testid="mode-pop">
    <div className={clsx('mode-row', mode === 'off' && 'on')} onClick={() => press('off')}>
      <IconPower size={16} /><div className="mode-row-text"><b>{t('mode.off')}</b><span>{t('mode.offHint')}</span></div>
    </div>
    <div className={clsx('mode-row', mode === 'rule' && 'on')} onClick={ways ? undefined : () => choose({ mode: 'rule' })}>
      {/* the group's name: its ways below say the rest (with rule groups
          the ways stay: a group without rules has members only) */}
      {ways ? <IconSplit size={16} /> : <IconUsers size={16} />}<div className="mode-row-text"><b>{t(ways ? 'mode.rule' : 'mode.members')}</b>
        {ways ? (
          <SegmentedControl round size="sm" value={mode === 'rule' ? (rules ? scope : 'members') : ''} onChange={(s) => choose({ mode: 'rule', scope: s as typeof scope })}
            items={SCOPES.map((s) => scopeItem(t, c, s))} />
        ) : <span>{t('mode.membersHint')}</span>}
        {/* the rule groups: the default one and the others */}
        {groups.length > 0 && <>
          <span className="mode-label">{t('mode.ruleGroup')}</span>
          <div className="mode-chips" data-testid="mode-groups">
            {[{ id: '', name: t('policy.group.default') }, ...groups].map((g) => (
              <button type="button" key={g.id || '-'} disabled={!modes} className={clsx('mode-chip', mode === 'rule' && group === g.id && 'on', c.groupUnusable(g.id) && 'bad')}
                title={c.groupUnusable(g.id) ? t('policy.unusable.group') : undefined}
                data-testid={`mode-group-${g.id || 'default'}`}
                onClick={(e) => { e.stopPropagation(); choose({ mode: 'rule', group: g.id }); }}>{g.name}</button>
            ))}
          </div>
        </>}</div>
    </div>
    <div className={clsx('mode-row', mode === 'global' && 'on', !exitable && 'disabled')}>
      <IconGlobe size={16} /><div className="mode-row-text"><b>{t('mode.global')}</b>
        {!exitable && <span>{t('mode.noExit')}</span>}
        <SegmentedControl round size="sm" value={mode === 'global' ? lan : ''} onChange={(l) => choose({ mode: 'global', lan: l as typeof lan, exit })}
          items={LANS.map((l) => ({ key: l, label: t(`mode.lan.${l}`), tip: t(`mode.lan.${l}Hint`), disabled: !exitable }))} />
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
    <div className="mode-row static">
      <div className="mode-row-text"><b>{t('settings.onLoss')}</b><span>{t('settings.onLossHint')}</span></div>
      <Toggle size="sm" checked={onLoss === 'block'} aria-label={t('settings.onLoss')}
        onChange={(e) => setOnLoss(e.target.checked)} />
    </div>
    </div>
  );
}
