import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Card, Progress } from '@hy2scale/ui';
import type { Flows } from '@/api';
import { fmtBytes } from '@/hooks/useFormat';
import { RouteCell } from '@/components/flows/FlowCells';
import { topDestinations } from '@/components/flows/flowUtils';
import { TitleLink, linkProps } from './shared';

/** The six destinations that carried most bytes, live and recent flows. */
export default function TopDestinations({ flows }: { flows: Flows | null }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const top = useMemo(() => topDestinations(flows, 6), [flows]);
  const max = Math.max(1, ...top.map((d) => d.bytes));
  const go = (search?: string) => navigate('/connections', search ? { state: { search } } : undefined);

  return (
    <Card className="ov-span-5" title={<TitleLink label={t('overview.topDestinations')} onClick={() => go()} />}>
      {top.length === 0 ? (
        <div className="ov-empty">{t('overview.noDestinations')}</div>
      ) : top.map((d) => (
        <div key={d.key} className="ov-dest ov-click" {...linkProps(() => go(d.key))}>
          <span className="ov-dest-name ov-ellipsis" title={d.key}>{d.key}</span>
          <span className="ov-mono">{fmtBytes(d.bytes)}</span>
          <span className="ov-dest-route"><RouteCell f={d.flow} /></span>
          <Progress value={(d.bytes / max) * 100} />
        </div>
      ))}
    </Card>
  );
}
