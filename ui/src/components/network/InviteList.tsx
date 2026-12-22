import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, FormGroup, useConfirm, useToast } from '@hy2scale/ui';
import { getNetworkInvites, revokeNetworkInvite, type ClientNetwork, type NetworkInvite } from '@/api';
import { copyToClipboard } from '@/utils/clipboard';
import { fmtDateTime } from '@/utils/time';

export const invitesKey = (id: string) => ['network-invites', id];

const TONE = { unused: 'green', used: 'blue', expired: 'muted', revoked: 'muted' } as const;
// an invite without an end is issued until the year 9999
const never = (x: NetworkInvite) => new Date(x.expires_at).getUTCFullYear() >= 9999;

/** The invites this device made in a network: what became of each; an unused one can be copied again or revoked. */
export default function InviteList({ n }: { n: ClientNetwork }) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { data } = useQuery({ queryKey: invitesKey(n.id), queryFn: () => getNetworkInvites(n.id), refetchInterval: 5000 });
  if (!data?.length) return null;
  const who = (device?: string) => {
    const m = n.members.find((x) => x.device === device);
    return m?.name ? `@${m.name}` : (device ?? '').slice(0, 12);
  };
  const about = (x: NetworkInvite) => {
    if (x.state === 'used') return [who(x.device), x.at && fmtDateTime(x.at)].filter(Boolean).join(' · ');
    if (x.state === 'revoked') return x.at ? fmtDateTime(x.at) : '';
    return never(x) ? t('net.expiry.never') : t('net.inviteUntil', { time: fmtDateTime(x.expires_at) });
  };
  const copy = async (text: string) => { if (await copyToClipboard(text)) toast.success(t('net.copied')); };
  const revoke = async (x: NetworkInvite) => {
    const ok = await confirm({ title: t('net.revoke'), message: t('net.revokeConfirm'), danger: true, confirmText: t('net.revoke'), cancelText: t('app.cancel') });
    if (!ok) return;
    try { await revokeNetworkInvite(n.id, x.id); } catch (e) { toast.error(String((e as Error).message || e)); }
    void qc.invalidateQueries({ queryKey: invitesKey(n.id) });
  };
  return (
    <FormGroup label={t('net.invites')}>
      <div className="net-invites" data-testid="net-invites">
        {data.map((x) => (
          <div key={x.id} className="net-invite" data-testid={`invite-${x.state}`}>
            <Badge variant={TONE[x.state]}>{t(`net.inviteState.${x.state}`)}</Badge>
            {x.invite && <button type="button" className="net-invite-code mono" title={t('net.copy')} onClick={() => copy(x.invite!)}>…{x.invite.slice(-8)}</button>}
            <span className="net-invite-about">{about(x)}</span>
            {x.requires_approval && x.state === 'unused' && <span className="net-invite-about">{t('net.requireApproval')}</span>}
            <span className="spacer" />
            {x.invite && <Button size="sm" variant="danger" onClick={() => revoke(x)} data-testid="invite-revoke">{t('net.revoke')}</Button>}
          </div>
        ))}
      </div>
    </FormGroup>
  );
}
