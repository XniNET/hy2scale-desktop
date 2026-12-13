import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Card, FormGroup, FormStack, Input, SectionDivider, SegmentedControl, SortableList } from '@hy2scale/ui';
import { getSystem } from '@/api';
import { MTU_MAX, MTU_MIN, validDNS } from './validate';
import type { NetworkForm, RelayForm } from './forms';
import { RelayLimit } from './RelayLimit';
import { DirectPaths } from './DirectPaths';
import { PartSave } from './PartSave';

export default function NetworkTab({ form, relay, inline }: { form: NetworkForm; relay: RelayForm; inline?: boolean }) {
  const { t } = useTranslation();
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem });
  const sysDNS = sys?.uplink_dns?.length ? sys.uplink_dns.join(', ') : t('settings.dnsSystem');
  const { dns, geo } = form;

  return (
    <>
    <Card title={t('settings.network')}>
      <FormStack maxWidth={480} gap={18}>
        <FormGroup label={t('settings.dns')} hint={t('settings.dnsHint')} error={form.dnsBad ? t('settings.dnsInvalid') : undefined}>
          {dns.rows.length === 0 && <div className="sys-placeholder mono">{sysDNS}</div>}
          <SortableList
            items={dns.rows}
            onReorder={dns.set}
            minItems={0}
            removeLabel={t('settings.remove')}
            onRemove={dns.remove}
            onAdd={dns.add}
            addLabel={`+ ${t('settings.dnsAdd')}`}
            testId="settings-dns"
            renderItem={(r) => (
              <Input className="mono" value={r.value} placeholder="192.0.2.53 / 198.51.100.53:53" spellCheck={false}
                error={r.value.trim() !== '' && !validDNS(r.value)}
                onChange={(e) => dns.edit(r, e.target.value)} />
            )}
          />
        </FormGroup>
        <FormGroup label={t('settings.mtu')} hint={t('settings.mtuHint')}
          error={form.mtuBad ? t('settings.mtuRange', { min: MTU_MIN, max: MTU_MAX }) : undefined}>
          <Input type="number" min={MTU_MIN} max={MTU_MAX} value={form.mtu} placeholder="1400" error={form.mtuBad}
            onChange={(e) => form.setMtu(e.target.value)} style={{ maxWidth: 140 }} data-testid="settings-mtu" />
        </FormGroup>
        <FormGroup label={t('settings.onLoss')} hint={t('settings.onLossHint')}>
          <div className="align-start" data-testid="settings-on-loss">
            <SegmentedControl value={form.onLoss} onChange={form.setOnLoss}
              items={[{ key: 'block', label: t('settings.onLossBlock') }, { key: 'open', label: t('settings.onLossOpen') }]} />
          </div>
        </FormGroup>
        {sys?.os === 'windows' && (
          <FormGroup label={t('settings.adapter')} hint={t('settings.adapterHint')}>
            <Input className="mono" value={form.adapter} placeholder="hy2scale" spellCheck={false}
              onChange={(e) => form.setAdapter(e.target.value)} data-testid="settings-adapter" />
          </FormGroup>
        )}
        <SectionDivider>{t('settings.geoip')}</SectionDivider>
        <FormGroup hint={t('settings.geoipHint')}>
          <SortableList
            items={geo.rows}
            onReorder={geo.set}
            minItems={0}
            removeLabel={t('settings.remove')}
            onRemove={geo.remove}
            onAdd={geo.add}
            addLabel={`+ ${t('settings.geoipAdd')}`}
            testId="settings-geoip"
            renderItem={(r) => (
              <Input className="mono" value={r.value} placeholder={t('settings.geoipPlaceholder')} spellCheck={false}
                onChange={(e) => geo.edit(r, e.target.value)} />
            )}
          />
        </FormGroup>
        {inline && <PartSave form={form.dock} testId="settings-network-save" />}
      </FormStack>
    </Card>
    <RelayLimit form={relay} inline={inline} />
    <DirectPaths />
    </>
  );
}
