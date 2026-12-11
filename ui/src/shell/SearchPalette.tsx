import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { IconSearch, IconServer, IconSplit, IconSettings, IconWaypoints, IconPower, IconUsers } from '@hy2scale/ui';
import { useNetworks } from '@/hooks/useNetworks';
import { connect, disconnect } from '@/api';
import { useConfig } from '@/hooks/useConfig';
import { useExitTopology } from '@/components/exit/topology';
import { PathHops } from '@/components/flows/FlowCells';
import { navIcons, navPaths } from './nav';

interface Item { key: string; group: string; label: ReactNode; text: string; icon: ReactNode; run: () => void }

/** Ctrl K: find a page, gateway, node path, member, rule set or setting, or run an action. */
export default function SearchPalette({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: doc } = useConfig();
  const topo = useExitTopology();
  const { data: nets } = useNetworks();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus(); }, []);

  const items = useMemo<Item[]>(() => {
    const go = (path: string, state?: unknown) => () => { navigate(path, state ? { state } : undefined); onClose(); };
    const out: Item[] = [];
    for (const [k, p] of Object.entries(navPaths)) {
      const Icon = navIcons[k];
      out.push({ key: `page:${k}`, group: t('search.pages'), label: t(`nav.${k}`), text: t(`nav.${k}`), icon: <Icon size={14} />, run: go(p) });
    }
    for (const g of doc?.config.gateways || []) out.push({ key: `gw:${g.name}`, group: t('nav.gateways'), label: g.name, text: g.name, icon: <IconServer size={14} />, run: () => { navigate('/network', { state: { select: g.name } }); onClose(); } });
    for (const p of topo.paths) out.push({ key: `node:${p}`, group: t('search.nodes'), label: <PathHops path={p} />, text: p, icon: <IconWaypoints size={14} />, run: go('/network') });
    for (const n of nets || []) {
      out.push({ key: `net:${n.id}`, group: t('nav.members'), label: n.name, text: `${n.name} ${n.ipv4_prefix}`, icon: <IconUsers size={14} />, run: go('/members', { net: n.id }) });
      for (const m of n.members) {
        if (m.path === 'local') continue;
        out.push({ key: `mbr:${n.id}:${m.device}`, group: t('nav.members'), label: `@${m.name}`, text: `@${m.name} ${m.ipv4} ${m.ipv6}`, icon: <IconUsers size={14} />, run: go('/members', { net: n.id, member: m.device }) });
      }
    }
    for (const s of doc?.config.policy?.policies || []) out.push({ key: `set:${s.id}`, group: t('nav.rules'), label: s.name, text: s.name, icon: <IconSplit size={14} />, run: go('/rules') });
    for (const k of ['general', 'network', 'service', 'about']) out.push({ key: `set-tab:${k}`, group: t('nav.settings'), label: t(`settings.${k}`), text: t(`settings.${k}`), icon: <IconSettings size={14} />, run: go('/settings', { tab: k }) });
    out.push({ key: 'act:connect', group: t('search.actions'), label: t('search.connect'), text: t('search.connect'), icon: <IconPower size={14} />, run: () => { connect(); onClose(); } });
    out.push({ key: 'act:disconnect', group: t('search.actions'), label: t('search.disconnect'), text: t('search.disconnect'), icon: <IconPower size={14} />, run: () => { disconnect(); onClose(); } });
    return out;
  }, [doc, topo, nets, t, navigate, onClose]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (s ? items.filter((i) => i.text.toLowerCase().includes(s)) : items.filter((i) => i.key.startsWith('page:') || i.key.startsWith('act:'))).slice(0, 40);
  }, [items, q]);
  useEffect(() => setSel(0), [q]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((v) => Math.min(v + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((v) => Math.max(v - 1, 0)); }
    else if (e.key === 'Enter') shown[sel]?.run();
  };

  let lastGroup = '';
  return (
    <div className="palette-veil" onMouseDown={onClose} data-nodrag>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()} data-testid="search-palette">
        <div className="palette-q"><IconSearch size={16} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey} placeholder={t('search.placeholder')} />
          <kbd>Esc</kbd></div>
        <div className="palette-list">
          {shown.length === 0 && <div className="palette-empty">{t('search.none')}</div>}
          {shown.map((i, n) => {
            const head = i.group !== lastGroup; lastGroup = i.group;
            return (
              <div key={i.key}>
                {head && <div className="palette-grp">{i.group}</div>}
                <div className={clsx('palette-item', n === sel && 'on')} onMouseEnter={() => setSel(n)} onClick={i.run}>{i.icon}<span>{i.label}</span></div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
