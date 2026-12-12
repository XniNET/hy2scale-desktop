import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import clsx from 'clsx';
import { motion } from 'framer-motion';
import { IconSearch, IconServer, IconSplit, IconSettings, IconWaypoints, IconPower, IconUsers } from '@hy2scale/ui';
import { useNetworks } from '@/hooks/useNetworks';
import { connect, disconnect } from '@/api';
import { useConfig } from '@/hooks/useConfig';
import { useExitTopology } from '@/components/exit/topology';
import { PathHops } from '@/components/flows/FlowCells';
import { navIcons, navPaths } from './nav';
import { useSearchScope } from '@/store/searchScope';

interface Item { key: string; group: string; label: ReactNode; sub?: ReactNode; text: string; icon?: ReactNode; run: () => void }

/**
 * Ctrl K. On a page that offers its own search, the page's tag stands
 * before the input and the search covers that page (a list page is
 * filtered as you type); Backspace at the start of the input removes the
 * tag, as it would a character, and the search covers everything: pages,
 * gateways, node paths, members, rule sets, settings, actions.
 */
export default function SearchPalette({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { data: doc } = useConfig();
  const topo = useExitTopology();
  const { data: nets } = useNetworks();
  const scope = useSearchScope((x) => x.scope);
  // the page's tag before the input: the search covers that page. It goes
  // as text does, with Backspace at the start of the input, and then the
  // search covers everything
  const [scoped, setScoped] = useState(!!scope);
  const filters = scoped && !!scope?.setQuery;
  const [q, setQ] = useState(() => (scope?.setQuery ? scope.query ?? '' : ''));
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { const el = input.current; if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, []);
  // a list page follows the typing at once
  const type = (v: string) => { setQ(v); if (filters) scope!.setQuery!(v); };
  const untag = () => { if (filters) scope!.setQuery!(''); setScoped(false); };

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
    for (const k of ['general', 'network', 'public', 'service', 'about']) out.push({ key: `set-tab:${k}`, group: t('nav.settings'), label: t(`settings.${k}`), text: t(`settings.${k}`), icon: <IconSettings size={14} />, run: go('/settings', { tab: k }) });
    out.push({ key: 'act:connect', group: t('search.actions'), label: t('search.connect'), text: t('search.connect'), icon: <IconPower size={14} />, run: () => { connect(); onClose(); } });
    out.push({ key: 'act:disconnect', group: t('search.actions'), label: t('search.disconnect'), text: t('search.disconnect'), icon: <IconPower size={14} />, run: () => { disconnect(); onClose(); } });
    return out;
  }, [doc, topo, nets, t, navigate, onClose]);

  const shown = useMemo<Item[]>(() => {
    const s = q.trim().toLowerCase();
    if (scoped && scope) {
      return (scope.results?.(s) ?? []).slice(0, 40).map((x) => ({ ...x, group: '', text: '', run: () => { x.run(); onClose(); } }));
    }
    return (s ? items.filter((i) => i.text.toLowerCase().includes(s)) : items.filter((i) => i.key.startsWith('page:') || i.key.startsWith('act:'))).slice(0, 40);
  }, [items, q, scoped, scope, onClose]);
  // on a filtered list, Enter keeps the filter: nothing is picked until the arrows pick it
  useEffect(() => setSel(filters ? -1 : 0), [q, filters]);

  const onKey = (e: React.KeyboardEvent) => {
    const el = e.currentTarget as HTMLInputElement;
    if (e.key === 'Escape') onClose();
    else if (e.key === 'Backspace' && scoped && el.selectionStart === 0 && el.selectionEnd === 0) { e.preventDefault(); untag(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((v) => Math.min(v + 1, shown.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((v) => Math.max(v - 1, filters ? -1 : 0)); }
    else if (e.key === 'Enter') { if (shown[sel]) shown[sel].run(); else onClose(); }
  };

  let lastGroup = '';
  return (
    <motion.div className="palette-veil" onMouseDown={onClose} data-nodrag
      initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.16 }}>
      <motion.div className="palette" onMouseDown={(e) => e.stopPropagation()} data-testid="search-palette"
        initial={{ opacity: 0, scale: 0.96, y: -10 }} animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96, y: -10 }}
        transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}>
        <div className="palette-q"><IconSearch size={16} />
          {scoped && scope && <span className="palette-scope" data-testid="search-scope">{scope.label}</span>}
          <input ref={input} value={q} onChange={(e) => type(e.target.value)} onKeyDown={onKey} data-testid="search-input"
            placeholder={scoped && scope ? t('search.inPage', { page: scope.label }) : t('search.placeholder')} />
          <kbd>Esc</kbd></div>
        {(shown.length > 0 || !filters) && (
          <div className="palette-list">
            {shown.length === 0 && <div className="palette-empty">{t('search.none')}</div>}
            {shown.map((i, n) => {
              const head = !!i.group && i.group !== lastGroup; lastGroup = i.group;
              return (
                <div key={i.key}>
                  {head && <div className="palette-grp">{i.group}</div>}
                  <div className={clsx('palette-item', n === sel && 'on')} onMouseEnter={() => setSel(n)} onClick={i.run}>
                    {i.icon}<span className="palette-item-text"><span className="palette-item-label">{i.label}</span>{i.sub && <small>{i.sub}</small>}</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}
