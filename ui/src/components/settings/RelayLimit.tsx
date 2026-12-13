import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Card, FormGroup, FormStack, Input, useToast } from '@hy2scale/ui';
import { getRelayUsage, setRelayBudget } from '@/api';

const toMbps = (kbps: number) => (kbps > 0 ? String(+(kbps / 1000).toFixed(2)) : '');
const toKbps = (mbps: string) => Math.round((parseFloat(mbps) || 0) * 1000);
const bad = (v: string) => v.trim() !== '' && !(parseFloat(v) >= 0);

/** What this device relays for other members at most (empty = no limit). */
export function RelayLimit() {
  const { t } = useTranslation();
  const toast = useToast();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: ['relay-usage'], queryFn: getRelayUsage, refetchInterval: 5000 });
  const [total, setTotal] = useState('');
  const [pair, setPair] = useState('');
  const [seeded, setSeeded] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!data || seeded) return;
    setSeeded(true);
    setTotal(toMbps(data.budget.total_kbps));
    setPair(toMbps(data.budget.pair_kbps));
  }, [data, seeded]);

  const save = async () => {
    setBusy(true);
    try {
      await setRelayBudget({ total_kbps: toKbps(total), pair_kbps: toKbps(pair) });
      qc.invalidateQueries({ queryKey: ['relay-usage'] });
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('net.relayLimit')}>
      <FormStack maxWidth={480} gap={18}>
        <FormGroup label={t('net.relayTotal')}>
          <Input type="number" min={0} step="any" value={total} placeholder={t('net.unlimited')} error={bad(total)}
            onChange={(e) => setTotal(e.target.value)} style={{ maxWidth: 160 }} data-testid="relay-total" />
        </FormGroup>
        <FormGroup label={t('net.relayPair')}>
          <Input type="number" min={0} step="any" value={pair} placeholder={t('net.unlimited')} error={bad(pair)}
            onChange={(e) => setPair(e.target.value)} style={{ maxWidth: 160 }} data-testid="relay-pair" />
        </FormGroup>
        {!!data?.kbps && (
          <div className="text-muted">{t('net.relayNow')}: <span className="mono">{toMbps(data.kbps)} Mbps</span></div>
        )}
        <Button variant="primary" className="align-start" loading={busy} disabled={bad(total) || bad(pair)} onClick={save}
          data-testid="relay-save">
          {t('app.save')}
        </Button>
      </FormStack>
    </Card>
  );
}
