import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Button, Textarea, FormGroup, FormStack, Hint, KeyValueList, KeyValue } from '@hy2scale/ui';
import type { Gateway } from '@/api';
import { useLive } from '@/store/live';
import { certHash, joinAddr, parseNodeLink, punchSignalPaths, type ParsedLink } from '@/utils/nodeLink';
import { treePaths } from '@/components/nodes/model';

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  /** The link was read: open the gateway dialog with these values. */
  onImport: (prefill: Partial<Gateway>, anchor?: { x: number; y: number }) => void;
}

/** What the link gives a new gateway, and what it leaves out. */
interface Plan {
  kind: ParsedLink['kind'];
  entry: Partial<Gateway> & { name: string; addrs: string[] };
  /** the link offers punching but no signalling path is reachable from here */
  punchUnreachable: boolean;
  ignored: string[];
}

/**
 * Import a link (hy2scale's NodeImportModal): a hy2scale:// link (every
 * public address, punch signalling through nodes both sides reach) or a
 * hysteria2:// / hy2:// link; the preview leads to the gateway dialog.
 */
export default function GatewayImportModal({ open, onClose, animateFrom, onImport }: Props) {
  const { t } = useTranslation();
  const tree = useLive((s) => s.tree);
  const gateways = useLive((s) => s.status?.gateways);
  const paths = useMemo(() => treePaths(tree, gateways ?? []), [tree, gateways]);
  const [url, setUrl] = useState('');

  useEffect(() => { if (!open) setUrl(''); }, [open]);

  const plan = useMemo<Plan | null>(() => {
    const p = parseNodeLink(url);
    if (!p) return null;
    if (p.kind === 'hy2') {
      const h = p.hy2;
      const addr = joinAddr(h.host, h.port);
      // what a gateway entry has no field for
      const ignored = [...h.unsupportedNotes];
      if (h.fastOpen) ignored.push('fastopen');
      const cert = h.pinSHA256 ? certHash(h.pinSHA256) : null;
      if (h.pinSHA256 && !cert) ignored.push('pinSHA256');
      return {
        kind: 'hy2', punchUnreachable: false, ignored,
        entry: {
          name: cleanName(h.name) || cleanName(h.host.replace(/^\[|\]$/g, '')), addrs: [addr], password: h.password, sni: h.sni || undefined, insecure: h.insecure || undefined, cert: cert || undefined,
          obfs: h.obfs,
          max_tx: h.upMbps ? Math.round(h.upMbps * 125000) : undefined,
          max_rx: h.downMbps ? Math.round(h.downMbps * 125000) : undefined,
        },
      };
    }
    const l = p.link;
    const signal = l.punch ? punchSignalPaths(l.name, l.punch.via, paths) : [];
    const entry: Plan['entry'] = { name: cleanName(l.name), addrs: l.addrs, password: l.password, sni: l.sni || undefined, insecure: l.insecure || undefined, cert: l.cert, contact: l.contact };
    if (signal.length) entry.punch = { signal };
    return { kind: 'hy2scale', entry, punchUnreachable: !!l.punch && !signal.length && !l.contact, ignored: [] };
  }, [url, paths]);

  const usable = !!plan && (plan.entry.addrs.length > 0 || !!plan.entry.punch || !!plan.entry.contact);
  const e = plan?.entry;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('gateways.importTitle')}
      animateFrom={animateFrom}
      footer={
        <>
          <Button onClick={onClose}>{t('app.cancel')}</Button>
          <Button
            variant="primary"
            disabled={!usable}
            data-testid="gateway-import-btn"
            onClick={(ev) => {
              if (!plan || !usable) return;
              const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
              onImport(plan.entry, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
            }}
          >
            {t('gateways.next')}
          </Button>
        </>
      }
    >
      <FormStack>
        <FormGroup label={t('nodes.importHint')} required>
          <Textarea
            value={url}
            onChange={(ev) => setUrl(ev.target.value)}
            placeholder={t('nodes.importPlaceholder')}
            rows={4}
            monospace
            data-testid="gateway-import-url"
          />
        </FormGroup>

        {url.trim() && !plan && <div className="hy-warn-banner">{t('nodes.importParseFail')}</div>}

        {plan && e && (
          <FormGroup label={t('nodes.importPreview')}>
            <KeyValueList variant="compact" className="import-preview" testId="gateway-import-preview">
              <KeyValue label={t('nodes.importKind')}>{plan.kind === 'hy2scale' ? 'hy2scale' : 'Hysteria 2'}</KeyValue>
              <KeyValue label={t('nodes.importLabel')}>{e.name}</KeyValue>
              <KeyValue label={t('nodes.address')} mono>{e.addrs.join(', ') || '—'}</KeyValue>
              <KeyValue label={t('nodes.password')} mono>{e.password ? mask(e.password) : '—'}</KeyValue>
              {e.obfs && <KeyValue label={t('gateways.obfs')} mono>{mask(e.obfs)}</KeyValue>}
              {e.sni && <KeyValue label={t('nodes.sni')} mono>{e.sni}</KeyValue>}
              {e.cert ? <KeyValue label={t('gateways.cert')} mono>{e.cert.slice(0, 16)}…</KeyValue>
                : <KeyValue label={t('nodes.skipVerify')}>{e.insecure ? '✓' : '—'}</KeyValue>}
              {e.max_tx !== undefined && <KeyValue label={t('nodes.upload')}>{`${Math.round(e.max_tx / 125000)} Mbps`}</KeyValue>}
              {e.max_rx !== undefined && <KeyValue label={t('nodes.download')}>{`${Math.round(e.max_rx / 125000)} Mbps`}</KeyValue>}
              {e.contact && <KeyValue label={t('settings.public')}>✓</KeyValue>}
              {e.punch && <KeyValue label={t('nodes.addrPunch')} mono>{e.punch.signal.join(', ')}</KeyValue>}
            </KeyValueList>
            {plan.punchUnreachable && <Hint className="hint-gap">{t('nodes.importPunchUnreachable')}</Hint>}
            {plan.ignored.length > 0 && <Hint className="hint-gap">{t('gateways.importIgnored', { fields: plan.ignored.join(', ') })}</Hint>}
          </FormGroup>
        )}
      </FormStack>
    </Modal>
  );
}

/** A link's label as a gateway name (no '/', whitespace or control characters). */
function cleanName(s: string): string {
  return s.trim().replace(/[/\\\s\x00-\x1f\x7f]+/g, '-');
}

function mask(s: string): string {
  if (s.length <= 4) return '••••';
  return s.slice(0, 2) + '•'.repeat(Math.max(4, s.length - 4)) + s.slice(-2);
}
