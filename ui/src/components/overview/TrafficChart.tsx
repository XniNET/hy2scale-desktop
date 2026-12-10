import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fmtRate } from '@/hooks/useFormat';

export interface Point { t: number; tx: number; rx: number }

// Round up to a 1/2/4/5/8/10 step within the binary unit fmtRate uses.
function niceMax(v: number): number {
  if (v <= 0) return 1024;
  let unit = 1;
  while (v / unit >= 1024) unit *= 1024;
  const x = v / unit;
  const exp = Math.pow(10, Math.floor(Math.log10(x)));
  const f = x / exp;
  const nf = f <= 1 ? 1 : f <= 2 ? 2 : f <= 4 ? 4 : f <= 5 ? 5 : f <= 8 ? 8 : 10;
  return nf * exp * unit;
}
const fmtAxis = (v: number) => (v === 0 ? '0' : fmtRate(Math.round(v)).replace('.0 ', ' '));

/**
 * Live upload / download chart (one sample per second), time-scaled, with
 * a hover crosshair. hy2scale's TrafficChart, live range only.
 */
export default function TrafficChart({ data }: { data: Point[] }) {
  const { t, i18n } = useTranslation();
  const ref = useRef<HTMLDivElement | null>(null);
  const [w, setW] = useState(600);
  const [H, setH] = useState(200);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => { setW(Math.max(200, el.clientWidth)); setH(Math.max(160, el.clientHeight)); };
    update();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    ro?.observe(el);
    return () => ro?.disconnect();
  }, []);

  const PL = 62, PR = 6, PT = 8, PB = 22;
  const iw = Math.max(10, w - PL - PR);
  const ih = H - PT - PB;
  const n = data.length;
  const max = niceMax(n ? Math.max(...data.map((d) => Math.max(d.tx, d.rx))) : 0);
  const t0 = n ? data[0].t : 0;
  const t1 = n ? data[n - 1].t : 1;
  const span = t1 - t0 || 1;
  const x = (ts: number) => PL + ((ts - t0) / span) * iw;
  const y = (v: number) => PT + ih - (Math.min(v, max) / max) * ih;

  const fmtTime = (ts: number) =>
    new Date(ts * 1000).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });

  const path = (key: 'tx' | 'rx') => {
    if (n < 2) return { line: '', area: '' };
    const pts = data.map((d) => `${x(d.t).toFixed(1)},${y(d[key]).toFixed(1)}`);
    const line = 'M ' + pts.join(' L ');
    const base = (PT + ih).toFixed(1);
    return { line, area: `${line} L ${x(t1).toFixed(1)},${base} L ${x(t0).toFixed(1)},${base} Z` };
  };
  const up = path('tx');
  const down = path('rx');

  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xCount = w < 420 ? 3 : 5;
  const xTicks = n >= 2 ? Array.from({ length: xCount }, (_, i) => t0 + (span * i) / (xCount - 1)) : [];

  const onMove = (clientX: number) => {
    const el = ref.current;
    if (!el || n < 2) return;
    const px = clientX - el.getBoundingClientRect().left;
    const ts = t0 + ((px - PL) / iw) * span;
    let best = 0;
    for (let i = 1; i < n; i++) if (Math.abs(data[i].t - ts) < Math.abs(data[best].t - ts)) best = i;
    setHover(best);
  };

  const hv = hover != null && hover < n ? data[hover] : null;
  const cur = hv || (n ? data[n - 1] : null);
  const peakTx = n ? Math.max(...data.map((d) => d.tx)) : 0;
  const peakRx = n ? Math.max(...data.map((d) => d.rx)) : 0;
  const tipLeft = hv ? x(hv.t) : 0;
  const flip = hv ? tipLeft > w - 170 : false;

  return (
    <>
      <div className="ov-chart-legend">
        <span className="ov-legend-item"><i className="ov-legend-dot up" />{t('overview.upload')} <b className="ov-legend-val">{cur ? fmtRate(cur.tx) : '—'}</b></span>
        <span className="ov-legend-item"><i className="ov-legend-dot down" />{t('overview.download')} <b className="ov-legend-val">{cur ? fmtRate(cur.rx) : '—'}</b></span>
        <span className="ov-legend-peak">{t('overview.peak')} {fmtRate(peakTx)} / {fmtRate(peakRx)}</span>
      </div>
      <div
        className="ov-chart"
        ref={ref}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerDown={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
      >
        <svg viewBox={`0 0 ${w} ${H}`} width={w} height={H} role="img" aria-label={t('overview.traffic')}>
          {ticks.map((f) => (
            <g key={f}>
              <line className="ov-chart-grid" x1={PL} x2={PL + iw} y1={PT + ih - f * ih} y2={PT + ih - f * ih} />
              <text className="ov-chart-axis" x={PL - 8} y={PT + ih - f * ih + 3} textAnchor="end">{fmtAxis(f * max)}</text>
            </g>
          ))}
          {xTicks.map((ts, i) => (
            <text
              key={i}
              className="ov-chart-axis"
              x={x(ts)}
              y={H - 6}
              textAnchor={i === 0 ? 'start' : i === xTicks.length - 1 ? 'end' : 'middle'}
            >{fmtTime(ts)}</text>
          ))}
          {n >= 2 && (
            <>
              <g className="ov-chart-down">
                <path className="ov-chart-area" d={down.area} />
                <path className="ov-chart-line" d={down.line} />
              </g>
              <g className="ov-chart-up">
                <path className="ov-chart-area" d={up.area} />
                <path className="ov-chart-line" d={up.line} />
              </g>
            </>
          )}
          {hv && (
            <>
              <line className="ov-chart-cross" x1={x(hv.t)} x2={x(hv.t)} y1={PT} y2={PT + ih} />
              <g className="ov-chart-down"><circle className="ov-chart-dot" cx={x(hv.t)} cy={y(hv.rx)} r={4} /></g>
              <g className="ov-chart-up"><circle className="ov-chart-dot" cx={x(hv.t)} cy={y(hv.tx)} r={4} /></g>
            </>
          )}
        </svg>
        {n < 2 && <div className="ov-chart-empty">{t('overview.noData')}</div>}
        {hv && (
          <div
            className="ov-chart-tip"
            style={{ left: flip ? tipLeft - 12 : tipLeft + 12, transform: flip ? 'translateX(-100%)' : undefined }}
          >
            <div className="ov-chart-tip-time">{fmtTime(hv.t)}</div>
            <div className="ov-chart-tip-row"><i className="ov-legend-dot up" />{fmtRate(hv.tx)}</div>
            <div className="ov-chart-tip-row"><i className="ov-legend-dot down" />{fmtRate(hv.rx)}</div>
          </div>
        )}
      </div>
    </>
  );
}
