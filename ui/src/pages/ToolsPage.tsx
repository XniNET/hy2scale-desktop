import RouteTest from '@/components/tools/RouteTest';
import CaptureCard from '@/components/tools/CaptureCard';
import DnsCard from '@/components/tools/DnsCard';
import GatewaysCard from '@/components/tools/GatewaysCard';

export default function ToolsPage() {
  return (
    <div className="hy-page tools-page">
      <RouteTest />
      <CaptureCard />
      <DnsCard />
      <GatewaysCard />
    </div>
  );
}
