import { useEffect } from 'react';
import { subscribeFlows, useLive } from '@/store/live';
import ConnectionCard from '@/components/overview/ConnectionCard';
import GatewaysCard from '@/components/overview/GatewaysCard';
import TopDestinations from '@/components/overview/TopDestinations';
import TrafficCard from '@/components/overview/TrafficCard';

/** The landing page: connection state, gateways, live traffic, top destinations. */
export default function OverviewPage() {
  // the flows ride the event stream only while a page asks for them
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);

  return (
    <div className="hy-page ov-page">
      <div className="ov-grid">
        <ConnectionCard />
        <GatewaysCard />
        <TrafficCard />
        <TopDestinations flows={flows} />
      </div>
    </div>
  );
}
