import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Card, FormGroup, FormStack, Input, SegmentedControl, Select, SortableList, Toggle } from '@hy2scale/ui';
import type { BBRProfile } from '@/api';
import { getSystem } from '@/api';
import { MTU_MAX, MTU_MIN, REMOTE_DNS_DEFAULT, validDNS, validRemoteDNS } from './validate';
import type { NetworkForm, RelayForm } from './forms';
import { RelayLimit } from './RelayLimit';
import { DirectPaths } from './DirectPaths';
import { PartSave } from './PartSave';

export default function NetworkTab({ form, relay, inline }: { form: NetworkForm; relay: RelayForm; inline?: boolean }) {
  const { t } = useTranslation();
  const { data: sys } = useQuery({ queryKey: ['system'], queryFn: getSystem });
  const sysDNS = sys?.uplink_dns?.length ? sys.uplink_dns.join(', ') : t('settings.dnsSystem');
  const { dns, remote } = form;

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
        <FormGroup label={t('settings.dnsRemote')} hint={t('settings.dnsRemoteHint')} error={form.remoteBad ? t('settings.dnsInvalid') : undefined}>
          {remote.rows.length === 0 && <div className="sys-placeholder mono">{REMOTE_DNS_DEFAULT}</div>}
          <SortableList
            items={remote.rows}
            onReorder={remote.set}
            minItems={0}
            removeLabel={t('settings.remove')}
            onRemove={remote.remove}
            onAdd={remote.add}
            addLabel={`+ ${t('settings.dnsAdd')}`}
            testId="settings-dns-remote"
            renderItem={(r) => (
              <Input className="mono" value={r.value} placeholder="dns.example.com / 192.0.2.53:53" spellCheck={false}
                error={r.value.trim() !== '' && !validRemoteDNS(r.value)}
                onChange={(e) => remote.edit(r, e.target.value)} />
            )}
          />
        </FormGroup>
        <FormGroup label={t('settings.blockDoh')} hint={t('settings.blockDohHint')}>
          <Toggle checked={form.blockDoh} onChange={(e) => form.setBlockDoh(e.target.checked)} aria-label={t('settings.blockDoh')} data-testid="settings-block-doh" />
        </FormGroup>
        <FormGroup label={t('settings.bbrProfile')} hint={t('settings.bbrProfileDesc')}>
          <div style={{ maxWidth: 200 }}>
            <Select value={form.bbrProfile} onChange={(e) => form.setBbrProfile(e.target.value as BBRProfile)}
              options={[
                { value: '', label: t('nodes.bbrStandard') },
                { value: 'conservative', label: t('nodes.bbrConservative') },
                { value: 'aggressive', label: t('nodes.bbrAggressive') },
              ]}
              data-testid="settings-bbr-profile" />
          </div>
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
        {inline && <PartSave form={form.dock} testId="settings-network-save" />}
      </FormStack>
    </Card>
    <RelayLimit form={relay} inline={inline} />
    <DirectPaths />
    </>
  );
}
