import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Card, HoverCard, IconGlobe, IconZap, Progress, toast } from '@hy2scale/ui';
import { flushDNS } from '@/api';
import { subscribeFlows, useLive } from '@/store/live';
import { fmtBytes } from '@/hooks/useFormat';
import { IPFlag } from '@/components/geo/CountryFlag';
import { RouteCell } from '@/components/flows/FlowCells';
import { topDestinations } from '@/components/flows/flowUtils';
import { TileHead } from './shared';

/** The six destinations that carried most bytes, live and recent flows. */
export default function TopDestinations() {
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [flushing, setFlushing] = useState(false);
  const flush = async () => {
    setFlushing(true);
    try {
      await flushDNS();
      toast.success(t('overview.act.flushed'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setFlushing(false);
    }
  };
  const top = useMemo(() => topDestinations(flows, 6), [flows]);
  const max = Math.max(1, ...top.map((d) => d.bytes));

  return (
    <Card className="ov-tile ov-destinations">
      <TileHead icon={<IconGlobe size={16} />} label={t('overview.topDestinations')} to="/activity"
        action={<button type="button" className="ov-tile-action" disabled={flushing} onClick={flush}>
          <IconZap size={14} />{t('overview.act.flushDns')}
        </button>} />
      {top.length === 0 ? (
        <div className="ov-empty">{t('overview.noDestinations')}</div>
      ) : top.map((d, rank) => (
        // A position change must dismiss the old row's portalled hover card.
        <button type="button" key={`${rank}:${d.key}`} className="ov-dest" onClick={() => navigate('/activity', { state: { search: d.key } })}>
          <IPFlag addr={d.flow.dst || d.key} />
          <HoverCard className="ov-dest-info" content={<><b>{d.key}</b><RouteCell f={d.flow} /></>}>
            <span className="ov-dest-summary">
              <span className="ov-tile-name">{d.key}</span>
              <Progress value={(d.bytes / max) * 100} />
              <span className="ov-bytes">{fmtBytes(d.bytes)}</span>
            </span>
          </HoverCard>
        </button>
      ))}
    </Card>
  );
}
