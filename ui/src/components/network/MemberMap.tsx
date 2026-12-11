import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import type { ClientMember, ClientNetwork } from '@/api';
import { others } from './parts';

const W = 720;
const H = 380;
const CX = W / 2;
const CY = H / 2;

/**
 * One network as a map: this device in the middle, its members around it.
 * The line says how a member is reached (direct, relayed, offline); a ring
 * marks the member the network's traffic leaves through.
 */
export default function MemberMap({ n, selected, onSelect, onOpen }: {
  n: ClientNetwork;
  selected: string | null;
  onSelect: (device: string | null) => void;
  onOpen: (m: ClientMember, el: Element) => void;
}) {
  const { t } = useTranslation();
  const self = n.members.find((m) => m.path === 'local' || m.device === n.device);
  const list = [...others(n)].sort((a, b) => a.name.localeCompare(b.name));
  const r = Math.min(150, 70 + list.length * 18);
  const at = (i: number) => {
    // spread round an ellipse, sides first: two members sit left and right
    const k = Math.max(1, list.length);
    const a = k === 1 ? 0 : -Math.PI / 2 + ((i + 0.5) * 2 * Math.PI) / k;
    return { x: CX + Math.cos(a) * r * 1.55, y: CY + Math.sin(a) * r };
  };
  const exitDevice = n.enabled ? n.exit?.device : undefined;

  return (
    <div className="mbr-map" onClick={() => onSelect(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} className="mbr-map-svg" role="img" aria-label={n.name}>
        {list.map((m, i) => {
          const p = at(i);
          const kind = !m.online || m.path === 'offline' ? 'off' : m.path === 'direct' ? 'direct' : 'relay';
          const mx = (CX + p.x) / 2;
          const my = (CY + p.y) / 2;
          const label = kind === 'off' ? t('net.offline')
            : kind === 'direct' ? (m.latency_ms != null ? `${m.latency_ms} ms` : t('net.direct'))
            : t('net.relayed');
          // a near-vertical line has its label beside it, not on it
          const side = Math.abs(p.x - CX) < 60;
          return (
            <g key={`e-${m.device}`} className={clsx('mbr-edge', kind, exitDevice === m.device && 'exit')}>
              <line x1={CX} y1={CY} x2={p.x} y2={p.y} />
              <text x={side ? mx + 8 : mx} y={side ? my + 4 : my - 7} textAnchor={side ? 'start' : 'middle'}>{label}</text>
            </g>
          );
        })}
        <g className="mbr-node self">
          <circle cx={CX} cy={CY} r={14} />
          <text x={CX} y={CY + 30} textAnchor="middle" className="name">{self?.name || t('net.thisDevice')}</text>
          <text x={CX} y={CY + 45} textAnchor="middle" className="addr">{n.ipv4}</text>
        </g>
        {list.map((m, i) => {
          const p = at(i);
          return (
            <g key={m.device} data-testid={`mbr-node-${m.name}`}
              className={clsx('mbr-node', m.online ? 'on' : 'off', selected === m.device && 'sel', exitDevice === m.device && 'exit')}
              onClick={(e) => { e.stopPropagation(); onSelect(m.device); }}
              onDoubleClick={(e) => { e.stopPropagation(); onOpen(m, e.currentTarget); }}>
              {exitDevice === m.device && <circle cx={p.x} cy={p.y} r={17} className="ring" />}
              <circle cx={p.x} cy={p.y} r={11} />
              <text x={p.x} y={p.y + 27} textAnchor="middle" className="name">@{m.name}</text>
              <text x={p.x} y={p.y + 42} textAnchor="middle" className="addr">{m.ipv4}</text>
              {m.allow_exit && <text x={p.x} y={p.y + 57} textAnchor="middle" className="tag">{t('net.exit')}</text>}
            </g>
          );
        })}
      </svg>
      <div className="mbr-map-legend">
        <span><i className="direct" />{t('net.direct')}</span>
        <span><i className="relay" />{t('net.relayed')}</span>
        <span><i className="off" />{t('net.offline')}</span>
        {exitDevice && <span><i className="exit" />{t('net.exitVia')}</span>}
      </div>
      {list.length === 0 && <div className="mbr-map-empty">{t('net.noMembers')}</div>}
    </div>
  );
}
