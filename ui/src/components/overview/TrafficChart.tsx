import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fmtRate } from '@/hooks/useFormat';
import type { Point } from '@/store/traffic';
import { reducedMotion } from '@/motion';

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

function nearest(data: Point[], time: number) {
  return data.reduce((a, b) => Math.abs(b.t - time) < Math.abs(a.t - time) ? b : a);
}

// Hover: the crosshair, both points and the tooltip snap to the sample
// nearest the pointer and spring there together: one slightly underdamped
// spring per coordinate (a little overshoot, then at rest), straight to the
// sample rather than along the curve. A new target mid-way keeps the speed.
const STIFFNESS = 520;
const DAMPING = 2 * 0.62 * Math.sqrt(STIFFNESS); // damping ratio 0.62: about 7% overshoot
interface Marks { x: number; up: number; down: number }
type Spring = { p: Marks; v: Marks };
const KEYS = ['x', 'up', 'down'] as const;
const reduceMotion = reducedMotion;

interface Frame {
  data: Point[];
  start: number;
  end: number;
  max: number;
}

/** Reveal each incoming sample as the time window moves. Include the old
 * left edge until it scrolls out, even when a refresh spans many samples. */
function usePlot(data: Point[], step: number, view: string, max: number, enabled: boolean) {
  const start = data[0]?.t ?? 0;
  const end = data[data.length - 1]?.t ?? 0;
  const previous = useRef<Frame & { view: string }>();
  const [frame, setFrame] = useState<Frame | null>(null);

  useLayoutEffect(() => {
    const prev = previous.current;
    previous.current = { data, start, end, max, view };
    if (!enabled || !prev || prev.view !== view || prev.data.length < 2 || data.length < 2
      || end <= prev.end || start > prev.end) {
      setFrame(null);
      return;
    }

    // The last time bucket may have gained samples without closing yet.
    // Start the new tip at the previously displayed rate in that case.
    const tail = prev.data[prev.data.length - 1];
    const series = [...prev.data.filter((p) => p.t < start), ...data];
    const began = performance.now();
    let id: number;
    const draw = (now: number) => {
      const u = Math.max(0, (now - began) / 540);
      if (u >= 1) { setFrame(null); return; }
      const progress = u * (2 - u);
      const mix = (a: number, b: number) => a + (b - a) * progress;
      const time = mix(prev.end, end);
      const right = series.findIndex((p) => p.t > time);
      if (right < 1) { setFrame(null); return; }
      const left = series[right - 1].t < tail.t ? tail : series[right - 1];
      const next = series[right];
      const visible = series.slice(0, right);
      if (next.t - left.t <= step * 2) {
        const f = (time - left.t) / (next.t - left.t);
        visible.push({ t: time, tx: left.tx + (next.tx - left.tx) * f, rx: left.rx + (next.rx - left.rx) * f });
      }
      setFrame({ data: visible, start: mix(prev.start, start), end: time, max: mix(prev.max, max) });
      id = requestAnimationFrame(draw);
    };
    draw(began);
    return () => cancelAnimationFrame(id);
  }, [data, start, end, max, view, step, enabled]);

  return frame ?? { data, start, end, max };
}

export default function TrafficChart({ data, step, view, animate }: {
  data: Point[]; step: number; view: string; animate: boolean;
}) {
  const { t, i18n } = useTranslation();
  const ref = useRef<HTMLDivElement | null>(null);
  const clip = useId();
  const [w, setW] = useState(600);
  const [H, setH] = useState(200);
  const [pointer, setPointer] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => { setW(Math.max(200, el.clientWidth)); setH(Math.max(100, el.clientHeight)); };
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
  const frame = usePlot(data, step, view, max, animate);
  const series = frame.data;
  const plotSpan = frame.end - frame.start || 1;
  const plotX = (ts: number) => PL + ((ts - frame.start) / plotSpan) * iw;
  const smooth = (iw * step) / plotSpan >= 6;
  const y = (v: number) => PT + ih - (Math.min(v, frame.max) / frame.max) * ih;

  const days = span > 86400;
  const day = days ? { month: 'numeric', day: 'numeric' } as const : {};
  const clock = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    ...day, hour: '2-digit', minute: '2-digit', ...(days ? {} : { second: '2-digit' } as const), hour12: false,
  }), [i18n.language, days]); // eslint-disable-line react-hooks/exhaustive-deps
  const axisClock = useMemo(() => new Intl.DateTimeFormat(i18n.language, {
    ...day, hour: '2-digit', minute: '2-digit', hour12: false,
  }), [i18n.language, days]); // eslint-disable-line react-hooks/exhaustive-deps

  // Moving the pointer does not change the paths.
  const [up, down] = useMemo(() => {
    const path = (key: 'tx' | 'rx') => {
      if (n < 2) return { line: '', area: '' };
      // Round the turns when zoomed in. Both handles stay between the
      // adjacent samples, so the curve passes through every measured peak.
      const line: string[] = [];
      const area: string[] = [];
      const base = PT + ih;
      let start = 0;
      for (let i = 0; i < series.length; i++) {
        const d = series[i];
        const prev = series[i - 1];
        const px = plotX(d.t).toFixed(1);
        const point = `${px},${y(d[key]).toFixed(1)}`;
        // Never draw a connection across a missing interval.
        if (!prev || d.t - prev.t > step * 2) {
          if (prev) area.push(`L ${plotX(prev.t)},${base} L ${start},${base} Z`);
          start = plotX(d.t);
          line.push('M ' + point);
        } else if (smooth) {
          const mid = plotX((prev.t + d.t) / 2).toFixed(1);
          line.push(`C ${mid},${y(prev[key]).toFixed(1)} ${mid},${y(d[key]).toFixed(1)} ${point}`);
        } else line.push('L ' + point);
        area.push(line[line.length - 1]);
      }
      area.push(`L ${plotX(series[series.length - 1].t)},${base} L ${start},${base} Z`);
      return { line: line.join(' '), area: area.join(' ') };
    };
    return [path('tx'), path('rx')];
  }, [series, n, step, smooth, frame.start, frame.max, plotSpan, iw, ih]);

  const ticks = H < 135 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const xCount = Math.min(n, span + 1, w < 360 || (days && w < 520) ? 3 : span <= 30 ? 4 : 5);
  const xTicks = xCount >= 2 ? Array.from({ length: xCount }, (_, i) => t0 + (span * i) / (xCount - 1)) : [];

  const onMove = (clientX: number) => {
    if (!ref.current || n < 2) return;
    setPointer(clientX - ref.current.getBoundingClientRect().left);
  };
  const leave = () => setPointer(null);

  // the sample under the pointer (readouts and the target of the glide)
  const hv = pointer !== null && n > 1 ? nearest(data, t0 + ((pointer - PL) / iw) * span) : null;
  const to: Marks | null = hv ? { x: plotX(hv.t), up: y(hv.tx), down: y(hv.rx) } : null;
  // the marks spring to the target; entering the chart shows them in place
  const spring = useRef<Spring | null>(null);
  const target = useRef<Marks | null>(null);
  target.current = to;
  const [, tick] = useState(0);
  const running = useRef(false);
  const still = !animate || reduceMotion();
  if (!to) spring.current = null;
  else if (!spring.current || still) spring.current = { p: { ...to }, v: { x: 0, up: 0, down: 0 } };
  const atRest = (sp: Spring, tg: Marks) => KEYS.every((k) => Math.abs(tg[k] - sp.p[k]) < 0.05 && Math.abs(sp.v[k]) < 0.5);
  useLayoutEffect(() => {
    const sp = spring.current, tg = target.current;
    if (!sp || !tg || still || running.current || atRest(sp, tg)) return;
    running.current = true;
    let last = performance.now();
    let id = 0;
    const step = (now: number) => {
      const s2 = spring.current, t2 = target.current;
      if (!s2 || !t2) { running.current = false; return; }
      let dt = Math.min(0.032, (now - last) / 1000);
      last = now;
      // small fixed steps keep the integration stable on slow frames
      while (dt > 0) {
        const h = Math.min(dt, 0.004);
        for (const k of KEYS) {
          const a = STIFFNESS * (t2[k] - s2.p[k]) - DAMPING * s2.v[k];
          s2.v[k] += a * h;
          s2.p[k] += s2.v[k] * h;
        }
        dt -= h;
      }
      if (atRest(s2, t2)) { s2.p = { ...t2 }; s2.v = { x: 0, up: 0, down: 0 }; running.current = false; tick(now); return; }
      tick(now);
      id = requestAnimationFrame(step);
    };
    id = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(id); running.current = false; };
  });
  const marks: Marks | null = to && spring.current ? spring.current.p : null;
  // the tooltip changes side past the middle, with a dead band so a small
  // reversal does not send it back and forth
  const [flip, setFlip] = useState(false);
  // (from where the marks are shown, so it turns as they cross the middle)
  useLayoutEffect(() => {
    if (!marks || marks.x < w / 2 - 24) setFlip(false);
    else if (marks.x > w / 2 + 24) setFlip(true);
  }, [marks?.x, w]); // eslint-disable-line react-hooks/exhaustive-deps
  // when not hovering, the live end of each line carries a point
  const tip = series[series.length - 1];

  return (
    <div
      className="ov-chart"
      ref={ref}
      onPointerMove={(e) => onMove(e.clientX)}
      onPointerDown={(e) => onMove(e.clientX)}
      onPointerLeave={leave}
      onPointerCancel={leave}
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
          >{(span >= 3600 ? axisClock : clock).format(ts * 1000)}</text>
        ))}
        <clipPath id={clip}><rect x={PL} width={iw} height={H} /></clipPath>
        {n >= 2 && (
          <g key={view} className="ov-chart-series" style={{ transformOrigin: `${PL + iw}px ${PT + ih}px` }}>
            <g clipPath={`url(#${clip})`}>
              <g className="ov-chart-down">
                <path className="ov-chart-area" d={down.area} />
                <path className="ov-chart-line" d={down.line} />
              </g>
              <g className="ov-chart-up">
                <path className="ov-chart-area" d={up.area} />
                <path className="ov-chart-line" d={up.line} />
              </g>
            </g>
            {marks && <line className="ov-chart-cross" x1={marks.x} x2={marks.x} y1={PT} y2={PT + ih} />}
            {marks
              ? (['down', 'up'] as const).map((key) => (
                <g key={key} className={key === 'down' ? 'ov-chart-down' : 'ov-chart-up'}>
                  <circle className="ov-chart-halo" cx={marks.x} cy={marks[key]} r={9} />
                  <circle className="ov-chart-dot" cx={marks.x} cy={marks[key]} r={4.5} />
                </g>
              ))
              : tip && (['rx', 'tx'] as const).map((key) => (
                <g key={key} className={key === 'rx' ? 'ov-chart-down' : 'ov-chart-up'}>
                  <circle className="ov-chart-dot" cx={plotX(tip.t)} cy={y(tip[key])} r={4} />
                </g>
              ))}
          </g>
        )}
      </svg>
      {n < 2 && <div className="ov-chart-empty">{t('overview.noData')}</div>}
      {hv && marks && (
        <div
          className="ov-chart-tip"
          style={{ left: 0, transform: flip ? `translateX(calc(${marks.x - 12}px - 100%))` : `translateX(${marks.x + 12}px)` }}
        >
          <div className="ov-chart-tip-time">{clock.format(hv.t * 1000)}</div>
          <div className="ov-chart-tip-row"><i className="ov-legend-dot down" />{t('overview.download')} <b>{fmtRate(hv.rx)}</b></div>
          <div className="ov-chart-tip-row"><i className="ov-legend-dot up" />{t('overview.upload')} <b>{fmtRate(hv.tx)}</b></div>
        </div>
      )}
    </div>
  );
}
