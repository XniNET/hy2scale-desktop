import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Card, IconRotateCw, toast } from '@hy2scale/ui';
import { retryGateway } from '@/api';
import { useLive } from '@/store/live';

export default function GatewaysCard() {
  const { t } = useTranslation();
  const gateways = useLive((s) => s.status?.gateways);
  const [busy, setBusy] = useState(false);
  const down = (gateways || []).filter((g) => !g.connected);
  const total = gateways?.length ?? 0;

  const reconnect = async () => {
    setBusy(true);
    try {
      const res = await Promise.allSettled(down.map((g) => retryGateway(g.name)));
      const failed = res.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
      if (failed.length) toast.error(String(failed[0].reason?.message || failed[0].reason));
      else toast.success(`${t('tools.reconnect')}: ${down.length}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('tools.gateways')} count={total}
      actions={<Button size="sm" icon={<IconRotateCw size={14} />} loading={busy} disabled={down.length === 0} onClick={reconnect} data-testid="gw-reconnect-all">{t('tools.reconnectAll')}</Button>}>
      <div className="tool-note tool-note-flat">
        {total === 0 ? t('tools.noGateways') : down.length === 0 ? t('tools.allConnected') : t('tools.disconnected', { n: down.length })}
      </div>
    </Card>
  );
}
