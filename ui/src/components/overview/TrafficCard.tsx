import { useLayoutEffect, useState } from 'react';
import { useReducedMotionConfig as useReducedMotion } from 'framer-motion';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import clsx from 'clsx';
import { useNavigate } from 'react-router-dom';
import {
  Card, HoverCard, HoverTip, IconActivity, IconArrowDown, IconArrowUp, IconChevronRight, IconChevronsUpDown, useStoredState,
} from '@hy2scale/ui';
import { fmtBytes, fmtRate } from '@/hooks/useFormat';
import { useLayout } from '@/shell/area';
import { trafficHistory, useLive } from '@/store/live';
import { HISTORY_SECONDS } from '@/store/traffic';
import TrafficChart from './TrafficChart';

const REFRESH = [1, 5, 10, 30];
const RANGES = [30, 300, 900, 3600, 21600, 43200, 86400, HISTORY_SECONDS];
const DEFAULT_RANGE = 43200;

const duration = (t: TFunction, s: number) => (s >= 172800 ? t('overview.days', { n: s / 86400 })
  : s >= 3600 ? t('overview.hours', { n: s / 3600 })
    : s >= 60 ? t('overview.minutes', { n: s / 60 }) : t('overview.seconds', { n: s }));

function DurationButton({ label, choices, value, change }: {
  label: string; choices: number[]; value: number; change: (seconds: number) => void;
}) {
  const { t } = useTranslation();
  const cycle = (back: boolean) => {
    const next = choices.indexOf(value) + (back ? -1 : 1);
    change(choices[(next + choices.length) % choices.length]);
  };
  return (
    <HoverCard className="ov-duration-menu" clickKeeps content={(close) => choices.map((s) => (
      <button type="button" key={s} className={clsx('mbr-menu-row', s === value && 'on')} onClick={() => { change(s); close(); }}>
        {duration(t, s)}
      </button>
    ))}>
      <button type="button" className="ov-duration" onClick={(e) => cycle(e.shiftKey)}>
        {label}
        <span className="ov-duration-value" key={value}>{duration(t, value)}</span>
        <IconChevronsUpDown size={12} />
      </button>
    </HoverCard>
  );
}

function Rate({ down, rate, total, peak }: { down?: boolean; rate?: number; total?: number; peak: number }) {
  const { t } = useTranslation();
  const [value, unit] = rate == null ? ['—'] : fmtRate(rate).split(' ');
  return (
    <HoverTip label={`${t('overview.peak')} ${fmtRate(peak)}`}>
      <div className="ov-metric">
        <div className="ov-metric-label">
          {down ? <IconArrowDown size={15} className="stat-down" /> : <IconArrowUp size={15} className="stat-up" />}
          {t(down ? 'overview.download' : 'overview.upload')}
        </div>
        <div className="ov-metric-value">{value} <small>{unit}</small></div>
        <div className="ov-total">{t('overview.total')} {total == null ? '—' : fmtBytes(total)}</div>
      </div>
    </HoverTip>
  );
}

function snapshot(range: number, refresh: number) {
  return { ...trafficHistory.read(range, refresh), tr: useLive.getState().status?.traffic };
}

/** The display clock is independent of the daemon's one-second sampling. */
function useTraffic(range: number, refresh: number) {
  const sync = useLive((s) => s.trafficSync);
  const [view, setView] = useState(() => snapshot(range, refresh));
  useLayoutEffect(() => {
    const update = () => {
      if (!document.hidden) setView(snapshot(range, refresh));
    };
    update();
    const id = window.setInterval(update, refresh * 1000);
    document.addEventListener('visibilitychange', update);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', update);
    };
  }, [range, refresh, sync]);
  return view;
}

export default function TrafficCard() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const layout = useLayout();
  const reduced = useReducedMotion();
  const animate = layout === 'tabs' && !reduced;
  const [savedRefresh, setRefresh] = useStoredState('hy-traffic-refresh', 5);
  const [savedRange, setRange] = useStoredState('hy-traffic-range', DEFAULT_RANGE);
  const refresh = REFRESH.includes(savedRefresh) ? savedRefresh : 5;
  const range = RANGES.includes(savedRange) ? savedRange : DEFAULT_RANGE;
  const { points, step, rate, tr } = useTraffic(range, refresh);

  return (
    <Card className="ov-traffic"
      title={<><IconActivity size={16} />{t('overview.traffic')}</>}
      actions={<>
        <DurationButton label={t('overview.refresh')} choices={REFRESH} value={refresh} change={setRefresh} />
        <DurationButton label={t('overview.range')} choices={RANGES} value={range} change={setRange} />
      </>}>
      <div className="ov-metrics">
        <Rate down rate={rate?.rx} total={tr && tr.exit_down + tr.direct_down} peak={Math.max(0, ...points.map((p) => p.rx))} />
        <Rate rate={rate?.tx} total={tr && tr.exit_up + tr.direct_up} peak={Math.max(0, ...points.map((p) => p.tx))} />
        <button type="button" className="ov-metric" onClick={() => navigate('/activity')}>
          <span className="ov-metric-label">{t('overview.liveConnections')}<IconChevronRight size={13} /></span>
          <span className="ov-metric-value">{tr?.active ?? '—'}</span>
          <span className="ov-total">{t('overview.denied')} {tr?.denied_total ?? '—'}</span>
        </button>
      </div>
      <TrafficChart data={points} animate={animate} step={step} view={`${range}-${step}`} />
    </Card>
  );
}
