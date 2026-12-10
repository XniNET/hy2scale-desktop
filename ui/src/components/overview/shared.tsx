import type { KeyboardEvent, ReactNode } from 'react';
import clsx from 'clsx';
import { IconChevronRight } from '@hy2scale/ui';
import { useTheme } from '@/theme';

/** Makes a non-button element act as a link (keyboard accessible). */
export function linkProps(go: () => void) {
  return {
    role: 'button' as const,
    tabIndex: 0,
    onClick: go,
    onKeyDown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } },
  };
}

export function TitleLink({ label, onClick }: { label: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="ov-title-link" onClick={onClick}>
      {label}<IconChevronRight size={12} />
    </button>
  );
}

/** Inline sparkline next to a metric value. */
export function MiniSpark({ data, cls }: { data: number[]; cls: string }) {
  if (data.length < 2) return null;
  const W = 64, H = 20;
  const max = Math.max(1, ...data);
  const step = W / (data.length - 1);
  const pts = data.map((v, j) => `${(j * step).toFixed(1)},${(H - 1 - (v / max) * (H - 2)).toFixed(1)}`);
  const line = 'M ' + pts.join(' L ');
  return (
    <svg className={clsx('ov-mini-spark', cls)} viewBox={`0 0 ${W} ${H}`} width={W} height={H} preserveAspectRatio="none" aria-hidden="true">
      <path className="ov-spark-area" d={`${line} L ${W},${H} L 0,${H} Z`} />
      <path className="ov-spark-line" d={line} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export function Metric({ label, value, spark }: { label: ReactNode; value: ReactNode; spark?: ReactNode }) {
  return (
    <div className="ov-metric">
      <div className="ov-metric-label">{label}</div>
      <div className="ov-metric-row"><span className="ov-metric-value">{value}</span>{spark}</div>
    </div>
  );
}

export interface Part { key: string; label: string; value: number; color: string }

/** Proportional stacked bar with an inline legend. */
export function SegBar({ parts }: { parts: Part[] }) {
  const total = parts.reduce((a, p) => a + p.value, 0);
  return (
    <div className="ov-segbar-wrap">
      <div className="ov-segbar">
        {total > 0 && parts.filter((p) => p.value > 0).map((p) => (
          <i key={p.key} style={{ color: p.color, flexGrow: p.value }} title={`${p.label} ${p.value}`} />
        ))}
      </div>
      <div className="ov-segbar-legend">
        {parts.map((p) => (
          <span key={p.key} className={clsx('ov-segbar-item', !p.value && 'zero')}>
            <i className="ov-legend-sq" style={{ color: p.color }} />{p.label}<b>{p.value}</b>
          </span>
        ))}
      </div>
    </div>
  );
}

// Literal hex per theme (inline colours stay readable for Dark Reader in
// the light theme; the dark theme has its own set).
const C_LIGHT = { ok: '#22c55e', bad: '#ef4444', warn: '#f59e0b', off: '#b8bfcc', pri: '#4361ee' };
const C_DARK = { ok: '#22c55e', bad: '#f05252', warn: '#f59e0b', off: '#4b5262', pri: '#5a78f8' };

export function useOvColors() {
  return useTheme().theme === 'dark' ? C_DARK : C_LIGHT;
}
