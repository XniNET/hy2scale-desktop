import { useTranslation } from 'react-i18next';
import { Card, FormGroup, FormStack, Input, Toggle } from '@hy2scale/ui';
import type { RelayForm } from './forms';
import { PartSave } from './PartSave';

/** What this device relays for other members at most (empty = no limit). */
export function RelayLimit({ form, inline }: { form: RelayForm; inline?: boolean }) {
  const { t } = useTranslation();
  return (
    <Card title={t('net.relayLimit')}>
      <FormStack maxWidth={480} gap={18}>
        <FormGroup label={t('net.relayTotal')}>
          <Input type="number" min={0} step="any" value={form.total} placeholder={t('net.unlimited')} error={form.totalBad}
            onChange={(e) => form.setTotal(e.target.value)} style={{ maxWidth: 160 }} data-testid="relay-total" />
        </FormGroup>
        <FormGroup label={t('net.relayPair')}>
          <Input type="number" min={0} step="any" value={form.pair} placeholder={t('net.unlimited')} error={form.pairBad}
            onChange={(e) => form.setPair(e.target.value)} style={{ maxWidth: 160 }} data-testid="relay-pair" />
        </FormGroup>
        <FormGroup label={t('net.relayPerHop')} hint={t('net.relayPerHopHint')}>
          <Toggle checked={form.perHop} onChange={(e) => form.setPerHop(e.target.checked)}
            aria-label={t('net.relayPerHop')} data-testid="relay-per-hop" />
        </FormGroup>
        {!!form.kbps && (
          <div className="text-muted">{t('net.relayNow')}: <span className="mono">{+(form.kbps / 1000).toFixed(2)} Mbps</span></div>
        )}
        {inline && <PartSave form={form.dock} testId="relay-save" />}
      </FormStack>
    </Card>
  );
}
