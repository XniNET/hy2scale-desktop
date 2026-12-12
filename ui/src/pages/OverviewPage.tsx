import { useEffect } from 'react';
import { subscribeFlows, useLive } from '@/store/live';
import Hero from '@/components/overview/Hero';
import QuickTiles from '@/components/overview/QuickTiles';
import TopDestinations from '@/components/overview/TopDestinations';
import TrafficCard from '@/components/overview/TrafficCard';

/**
 * The landing page, a client's home: the power button and mode first,
 * then gateways, client networks and frequent actions, then the traffic.
 */
export default function OverviewPage() {
  // the flows ride the event stream only while a page asks for them
  useEffect(() => subscribeFlows(), []);
  const flows = useLive((s) => s.flows);

  return (
    <div className="hy-page ov-page">
      <Hero />
      <QuickTiles />
      <div className="ov-grid">
        <TrafficCard />
        <TopDestinations flows={flows} />
      </div>
    </div>
  );
}
