import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card, SegmentedControl, useStoredState, type SegmentedItem } from '@hy2scale/ui';
import { fmtBytes } from '@/hooks/useFormat';
import { useLive } from '@/store/live';
import TrafficChart, { type Point } from './TrafficChart';
import { Metric, MiniSpark } from './shared';

type Scope = 'all' | 'exit' | 'direct';

// Active connections per status tick. Kept at module level so the
// sparkline survives a page switch.
const ACTIVE_MAX = 300;
const activeBuf: number[] = [];
let activeAt = 0;

/** The live traffic chart and the totals under it. */
export default function TrafficCard() {
  const { t } = useTranslation();
  const samples = useLive((s) => s.traffic);
  const status = useLive((s) => s.status);
  const at = useLive((s) => s.at);
  const [scope, setScope] = useStoredState<Scope>('hy-ov-scope', 'all');
  const [, force] = useState(0);

  useEffect(() => {
    if (!status || at === activeAt) return;
    activeAt = at;
    activeBuf.push(status.traffic.active);
    if (activeBuf.length > ACTIVE_MAX) activeBuf.splice(0, activeBuf.length - ACTIVE_MAX);
    force((v) => v + 1);
  }, [at, status]);

  const points: Point[] = useMemo(() => samples.map((s) => ({
    t: s.t,
    tx: Math.round(scope === 'direct' ? s.direct_up : scope === 'exit' ? s.exit_up : s.exit_up + s.direct_up),
    rx: Math.round(scope === 'direct' ? s.direct_down : scope === 'exit' ? s.exit_down : s.exit_down + s.direct_down),
  })), [samples, scope]);

  const tr = status?.traffic;
  const spark = (pick: (s: (typeof samples)[number]) => number) => <MiniSpark data={samples.map(pick)} cls="ov-spark-pri" />;
  const items: SegmentedItem<Scope>[] = [
    { key: 'all', label: t('overview.scope.all') },
    { key: 'exit', label: t('overview.scope.exit') },
    { key: 'direct', label: t('overview.scope.direct') },
  ];
  const via = t('overview.scope.exit');
  const direct = t('overview.scope.direct');

  return (
    <Card className="ov-span-7" title={t('overview.traffic')}
      actions={<SegmentedControl items={items} value={scope} onChange={setScope} />}>
      <TrafficChart data={points} />
      <div className="ov-metrics six">
        <Metric label={`${via} ↑`} value={<span className="stat-up">{tr ? fmtBytes(tr.exit_up) : '—'}</span>} spark={spark((s) => s.exit_up)} />
        <Metric label={`${via} ↓`} value={<span className="stat-down">{tr ? fmtBytes(tr.exit_down) : '—'}</span>} spark={spark((s) => s.exit_down)} />
        <Metric label={t('overview.active')} value={tr?.active ?? '—'} spark={<MiniSpark data={activeBuf.slice()} cls="ov-spark-pri" />} />
        <Metric label={`${direct} ↑`} value={<span className="stat-up">{tr ? fmtBytes(tr.direct_up) : '—'}</span>} spark={spark((s) => s.direct_up)} />
        <Metric label={`${direct} ↓`} value={<span className="stat-down">{tr ? fmtBytes(tr.direct_down) : '—'}</span>} spark={spark((s) => s.direct_down)} />
        <Metric label={t('overview.denied')} value={tr?.denied_total ?? '—'} />
      </div>
    </Card>
  );
}
