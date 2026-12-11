import { useTranslation } from 'react-i18next';
import RouteTest from '@/components/tools/RouteTest';
import CaptureCard from '@/components/tools/CaptureCard';
import DnsCard from '@/components/tools/DnsCard';
import GatewaysCard from '@/components/tools/GatewaysCard';
import { AreaList } from '@/shell/area';

const TOOLS = [
  { key: 'route', Card: RouteTest },
  { key: 'capture', Card: CaptureCard },
  { key: 'dns', Card: DnsCard },
  { key: 'gateways', Card: GatewaysCard },
] as const;

export default function ToolsPage() {
  const { t } = useTranslation();
  // console layout: the tools beside the page; a click scrolls to one
  const go = (k: string) => document.getElementById(`tool-${k}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  return (
    <div className="hy-page tools-page">
      <AreaList title={t('nav.tools')} groups={[{ key: 'tools', items: TOOLS.map((x) => ({ key: x.key, label: t(`tools.${x.key}`), onClick: () => go(x.key) })) }]} />
      {TOOLS.map(({ key, Card }) => <div key={key} id={`tool-${key}`} className="tool-anchor"><Card /></div>)}
    </div>
  );
}
