import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Modal, Tabs, useToast } from '@hy2scale/ui';
import type { ClientMember, ClientNetwork } from '@/api';
import { useDialogInit } from '@/hooks/useFormInit';
import { useMemberPathsEditor } from './MemberPathsEditor';
import { useMemberTransportEditor } from './MemberTransport';

export type MemberSettingsTab = 'paths' | 'transport';

/**
 * This device's settings for one member: its paths and the transport on a
 * direct route, one tab each. One Save takes what changed on either tab and
 * closes the dialog.
 */
export function MemberSettingsModal({ n, m, tab: initialTab = 'paths', onClose }: {
  n: ClientNetwork; m: ClientMember | null; tab?: MemberSettingsTab; onClose: () => void;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const open = !!m;
  const paths = useMemberPathsEditor(n, m);
  const transport = useMemberTransportEditor(n, m);
  const [tab, setTab] = useState<MemberSettingsTab>(initialTab);
  const [busy, setBusy] = useState(false);
  useDialogInit(open, `${m?.device ?? ''}:${initialTab}`, () => setTab(initialTab));

  const dirty = paths.dirty || transport.dirty;
  // what cannot be saved, by the tab it is on
  const stuck: MemberSettingsTab | null = paths.dirty && paths.blocked ? 'paths' : transport.dirty && transport.invalid ? 'transport' : null;

  const save = async () => {
    if (!dirty || busy) return;
    // a problem on the other tab: show it there
    if (stuck) { setTab(stuck); return; }
    setBusy(true);
    try {
      if (paths.dirty) await paths.save();
      if (transport.dirty) await transport.save();
      onClose();
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const revert = () => { paths.revert(); transport.revert(); };
  const close = () => { if (!busy) onClose(); };

  const name = m ? (m.name ? `@${m.name}` : m.device.slice(0, 12)) : '';
  const label = (key: MemberSettingsTab, text: string) => ((key === 'paths' ? paths.dirty : transport.dirty) ? `${text} •` : text);
  return (
    <Modal open={open} onClose={close} wide title={name ? `${name} · ${t('net.pathsTransport')}` : ''}
      footer={<>
        <span className="spacer" />
        {dirty && <>
          <Button onClick={revert} disabled={busy} data-testid="member-settings-revert">{t('policy.revert')}</Button>
          <Button variant="primary" onClick={save} loading={busy} disabled={stuck === tab} data-testid="member-settings-save">{t('app.save')}</Button>
        </>}
        <Button onClick={close} data-testid="member-settings-close">{t('app.close')}</Button>
      </>}>
      <div className="pset-tabs" data-testid="member-settings-tabs">
        <Tabs variant="underline" activeKey={tab} onChange={(k) => setTab(k === 'transport' ? 'transport' : 'paths')}
          items={[
            { key: 'paths', label: label('paths', t('net.paths')) },
            { key: 'transport', label: label('transport', t('net.transport')) },
          ]} />
      </div>
      <div className="msettings-body" data-testid={`member-settings-${tab}`}>
        {tab === 'paths' ? paths.body : transport.body}
      </div>
    </Modal>
  );
}
