import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, FormGroup, FormStack, Input, Modal, SegmentedControl, toast, IconX } from '@hy2scale/ui';
import { closeForward, getForwards, openForward, type Forward, type ForwardKind } from '@/api';
import { useForwardDialog } from '@/store/forwardDialog';
import { fmtBytes } from '@/hooks/useFormat';
import { copyToClipboard } from '@/utils/clipboard';

/**
 * Ports this device opens through a node: a TCP or UDP port to one target,
 * or an HTTP proxy to any. Opened for the node the dialog came from; the
 * list shows every forward open.
 */
export default function ForwardDialog() {
  const { t } = useTranslation();
  const path = useForwardDialog((s) => s.path);
  const show = useForwardDialog((s) => s.show);
  const [kind, setKind] = useState<ForwardKind>('tcp');
  const [target, setTarget] = useState('');
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [list, setList] = useState<Forward[]>([]);

  const refresh = () => getForwards().then(setList).catch(() => undefined);
  useEffect(() => {
    if (!path) return;
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [path]);

  const portNum = port.trim() === '' ? 0 : Number(port);
  const portOk = Number.isInteger(portNum) && portNum >= 0 && portNum <= 65535;
  const targetOk = kind === 'proxy' || /^.+:\d{1,5}$/.test(target.trim());
  const create = async () => {
    if (!path) return;
    setBusy(true);
    try {
      const f = await openForward(path, kind, kind === 'proxy' ? '' : target.trim(), portNum);
      setList((l) => [...l, f]);
      setTarget('');
      setPort('');
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  const close = async (id: string) => {
    await closeForward(id).catch((e) => toast.error(String((e as Error).message || e)));
    refresh();
  };

  return (
    <Modal open={!!path} onClose={() => show(null)} title={t('fwd.title', { node: path ?? '' })} wide
      footer={<><span className="spacer" /><Button onClick={() => show(null)}>{t('app.close')}</Button></>}>
      <FormStack>
        <FormGroup label={t('fwd.kind')} hint={kind === 'proxy' ? t('fwd.proxyHint') : undefined}>
          <SegmentedControl<ForwardKind> full value={kind} onChange={setKind}
            items={[{ key: 'tcp', label: 'TCP' }, { key: 'udp', label: 'UDP' }, { key: 'proxy', label: t('fwd.proxy') }]} />
        </FormGroup>
        <div className="fwd-form">
          {kind !== 'proxy' && (
            <FormGroup label={t('fwd.target')}>
              <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="192.0.2.10:3389" className="mono" data-testid="fwd-target" />
            </FormGroup>
          )}
          <FormGroup label={t('fwd.port')}>
            <Input value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} placeholder={t('fwd.portAuto')} className="mono" data-testid="fwd-port" />
          </FormGroup>
          <Button variant="primary" onClick={create} disabled={busy || !targetOk || !portOk} data-testid="fwd-create">{t('fwd.create')}</Button>
        </div>
      </FormStack>
      <div className="fwd-list" data-testid="fwd-list">
        {list.length === 0 ? <div className="fwd-none">{t('fwd.none')}</div> : (
          <table>
            <thead><tr>
              <th>{t('fwd.listen')}</th><th>{t('fwd.kind')}</th><th>{t('fwd.target')}</th><th>{t('fwd.via')}</th>
              <th>{t('fwd.conns')}</th><th>{t('fwd.traffic')}</th><th />
            </tr></thead>
            <tbody>
              {list.map((f) => (
                <tr key={f.id} className={f.path === path ? 'here' : undefined}>
                  <td><button type="button" className="fwd-listen mono"
                    onClick={async () => { if (await copyToClipboard(f.listen)) toast.success(t('app.copied')); }}>{f.listen}</button></td>
                  <td>{f.kind === 'proxy' ? t('fwd.proxy') : f.kind.toUpperCase()}</td>
                  <td className="mono" title={f.error}>{f.target || '—'}</td>
                  <td className="mono">{f.path}</td>
                  <td>{f.conns}</td>
                  <td className="mono"><span className="stat-up">↑{fmtBytes(f.up)}</span> <span className="stat-down">↓{fmtBytes(f.down)}</span></td>
                  <td><button type="button" className="wb-icon" aria-label={t('fwd.close')} title={t('fwd.close')} onClick={() => close(f.id)}
                    data-testid={`fwd-close-${f.listen}`}><IconX size={14} /></button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Modal>
  );
}
