import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import clsx from 'clsx';
import { IconGlobe, IconPower, IconSplit, IconUsers, IconSettings, IconExternalLink, IconLogOut, Select, Toggle, toast, SegmentedControl } from '@hy2scale/ui';
import { patchNetwork, shellAction } from '@/api';
import { useLive } from '@/store/live';
import { useNetworks } from '@/hooks/useNetworks';
import BrandLogo from '@/components/BrandLogo';
import { LANS, SCOPES, modeKey, scopeItem, useCaptureMode, type Mode } from '@/shell/captureMode';

/**
 * The tray (menu bar) popover: the connection at a glance, the mode, the
 * gateways and the client networks; the main window is one click away.
 */
export default function TrayPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const st = useLive((s) => s.status);
  const cm = useCaptureMode();
  const { data: nets } = useNetworks();
  const state = st?.state.state || 'off';
  useEffect(() => { document.documentElement.classList.add('tray-doc'); }, []);

  const modeBtn = (m: Mode, icon: React.ReactNode) => (
    <button type="button" key={m} className={clsx('tray-mode', m, cm.mode === m && 'on')}
      disabled={cm.busy || (m === 'global' && !cm.exitable)} onClick={() => cm.press(m)} data-testid={`tray-mode-${m}`}
      title={m === 'global' && !cm.exitable ? t('mode.noExit') : undefined}>
      {icon}<span>{t(modeKey(m, cm.rules, cm.scope))}</span>
    </button>
  );
  const setNet = (id: string, enabled: boolean) => patchNetwork(id, { enabled })
    .then(() => qc.invalidateQueries({ queryKey: ['networks'] }))
    .catch((e) => toast.error(String((e as Error).message || e)));
  const open = (path?: string) => shellAction('show', path ? { path } : undefined).catch(() => {});

  return (
    <div className="tray" data-testid="tray">
      <div className="tray-head">
        <BrandLogo size={20} />
        <span className="tray-brand">HY2 SCALE</span>
        <span className={clsx('tray-state', state)}><i />{t(`conn.state.${state}`)}</span>
      </div>

      <div className="tray-sec">
        <div className="tray-modes">
          {modeBtn('off', <IconPower size={15} />)}
          {modeBtn('rule', cm.members ? <IconUsers size={15} /> : <IconSplit size={15} />)}
          {modeBtn('global', <IconGlobe size={15} />)}
        </div>
        {cm.mode === 'rule' && cm.modes && (cm.rules || cm.groups.length > 0) && (
          <div className="tray-sub">
            <SegmentedControl round size="sm" value={cm.rules ? cm.scope : 'members'} onChange={(s) => cm.choose({ mode: 'rule', scope: s })}
              items={SCOPES.map((s) => scopeItem(t, cm, s))} />
            {cm.groups.length > 0 && (
              <Select className="tray-exit" value={cm.group} aria-label={t('mode.ruleGroup')} data-testid="tray-group"
                onChange={(e) => cm.choose({ mode: 'rule', group: e.target.value })}
                options={[{ value: '', label: cm.groupUnusable('') ? `${t('policy.group.default')} · ${t('policy.unusable.badge')}` : t('policy.group.default') }, ...cm.groups.map((g) => ({ value: g.id, label: cm.groupUnusable(g.id) ? `${g.name} · ${t('policy.unusable.badge')}` : g.name }))]} />
            )}
          </div>
        )}
        {cm.mode === 'global' && (
          <div className="tray-sub">
            <SegmentedControl round size="sm" value={cm.lan} onChange={(l) => cm.choose({ mode: 'global', lan: l, exit: cm.exit })}
              items={LANS.map((l) => ({ key: l, label: t(`mode.lan.${l}`), tip: t(`mode.lan.${l}Hint`) }))} />
            <Select className="tray-exit" value={cm.exit[0] || ''} aria-label={t('mode.via')}
              onChange={(e) => cm.choose({ mode: 'global', exit: [e.target.value], lan: cm.lan })}
              options={cm.paths.map((p) => ({ value: p, label: p }))} />
          </div>
        )}
      </div>

      <div className="tray-list">
        <div className="tray-label">{t('nav.gateways')}</div>
        {(st?.gateways || []).map((g) => (
          <button type="button" key={g.name} className="tray-row" onClick={() => open('/network')}>
            <span className={clsx('tray-dot', g.connected ? 'green' : g.phase === 'disabled' ? 'gray' : 'red')} />
            <span className="tray-name">{g.name}</span>
            <span className="tray-meta">{g.connected ? (g.latency_ms !== undefined ? `${g.latency_ms} ms` : '') : t('overview.offline')}</span>
          </button>
        ))}
        {(nets || []).length > 0 && <div className="tray-label">{t('nav.members')}</div>}
        {(nets || []).map((n) => {
          const rest = n.members.filter((m) => m.path !== 'local');
          const on = rest.filter((m) => m.online).length;
          return (
            <div key={n.id} className="tray-row" role="button" tabIndex={0} onClick={() => open('/members')}>
              <span className={clsx('tray-dot', n.enabled && n.state === 'online' ? 'green' : 'gray')} />
              <span className="tray-name" title={n.ipv4}>{n.name}</span>
              <span className="tray-meta tray-count">{on}/{rest.length}</span>
              <span className="tray-switch" onClick={(e) => e.stopPropagation()}><Toggle size="sm" checked={n.enabled} aria-label={n.name} onChange={(e) => setNet(n.id, e.target.checked)} /></span>
            </div>
          );
        })}
      </div>

      <div className="tray-foot">
        <button type="button" className="tray-open" onClick={() => open()} data-testid="tray-open">
          <IconExternalLink size={14} />{t('tray.open')}
        </button>
        <button type="button" className="tray-icon" title={t('nav.settings')} onClick={() => open('/settings')}><IconSettings size={15} /></button>
        <button type="button" className="tray-icon" title={t('tray.quit')} onClick={() => shellAction('quit').catch(() => {})}><IconLogOut size={15} /></button>
      </div>
    </div>
  );
}
