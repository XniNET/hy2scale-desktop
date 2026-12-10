import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, DetailGrid, toast } from '@hy2scale/ui';
import { flushDNS, getSystem } from '@/api';

export default function DnsCard() {
  const { t } = useTranslation();
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem });
  const [busy, setBusy] = useState(false);
  const flush = async () => {
    setBusy(true);
    try {
      await flushDNS();
      toast.success(t('tools.flushed'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const items: [string, React.ReactNode][] = [
    [t('tools.resolvers'), sys?.uplink_dns?.length ? <span className="tool-lines-plain mono">{sys.uplink_dns.map((d) => <div key={d}>{d}</div>)}</span> : '—'],
  ];
  if (sys?.os === 'windows') {
    items.push([t('tools.blockOther'), <Badge key="b" variant={sys.block_other_dns ? 'orange' : 'muted'}>{t(sys.block_other_dns ? 'app.yes' : 'app.no')}</Badge>]);
  }
  return (
    <Card title={t('tools.dns')}
      actions={<Button size="sm" loading={busy} onClick={flush} data-testid="dns-flush">{t('tools.flushDNS')}</Button>}>
      <DetailGrid variant="plain" items={items} />
    </Card>
  );
}
