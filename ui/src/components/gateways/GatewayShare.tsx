import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeCanvas } from 'qrcode.react';
import { Button, HoverCard, MenuCheck, MenuRadioItem, Modal, SegmentedControl } from '@hy2scale/ui';
import type { Gateway } from '@/api';
import { copyValue } from '@/components/nodes/detail';
import { coverPassword, hy2LinkOf, scaleLinkOf, shareFormats, viaOf, type ShareFormat, type ShareSource } from '@/utils/shareLink';
import { pathRoot, type GatewayRow } from './rows';

/** A gateway entry as a link holds it. */
export function shareSource(cfg: Gateway, name = cfg.name): ShareSource {
  return {
    name, addrs: cfg.addrs ?? [], via: viaOf(cfg.punch?.signal), password: cfg.password,
    sni: cfg.sni || undefined, insecure: cfg.insecure || undefined, cert: cfg.cert || undefined, obfs: cfg.obfs || undefined,
  };
}

/** The link holding every way to the gateway. */
function fullLink(s: ShareSource): string {
  return shareFormats(s)[0] === 'hy2scale' ? scaleLinkOf(s, s.addrs, s.via) : s.addrs.length ? hy2LinkOf(s, s.addrs[0]) : '';
}

/** A link as a QR code; a click copies the link. On a canvas: Dark Reader leaves its colours. */
function LinkCode({ link, size }: { link: string; size: number }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="share-code" onClick={() => copyValue(t, link)} title={t('share.copy')} aria-label={t('share.copy')} data-testid="share-code" data-link={link}>
      <QRCodeCanvas value={link} size={size} bgColor="#ffffff" fgColor="#000000" level={link.length > 600 ? 'L' : 'M'} marginSize={3} />
    </button>
  );
}

/** "Share" on a gateway: hovering shows its QR code, a click opens the choices. */
export function ShareButton({ row, onOpen }: { row: GatewayRow; onOpen: (anchor: { x: number; y: number }) => void }) {
  const { t } = useTranslation();
  const link = fullLink(shareSource(row.cfg, pathRoot(row)));
  if (!link) return null;
  return (
    <HoverCard side="top" className="share-card" content={<><LinkCode link={link} size={200} /><span className="share-note">{t('share.secret')}</span></>}>
      <Button data-testid="gateway-share" onClick={(ev) => {
        const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
        onOpen({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }}>{t('share.open')}</Button>
    </HoverCard>
  );
}

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  row: GatewayRow | undefined;
}

/** A gateway as a link for another device: which kind, and which ways to it the link holds. */
export function GatewayShareModal({ open, onClose, animateFrom, row }: Props) {
  const { t } = useTranslation();
  const src = useMemo(() => (row ? shareSource(row.cfg, pathRoot(row)) : undefined), [row]);
  const formats = src ? shareFormats(src) : [];
  const [format, setFormat] = useState<ShareFormat>('hy2scale');
  // the ways left out of a hy2scale link; the address of a Hysteria 2 link
  const [without, setWithout] = useState<string[]>([]);
  const [addr, setAddr] = useState('');
  useEffect(() => { if (open) { setFormat('hy2scale'); setWithout([]); setAddr(''); } }, [open]);
  if (!src || !row) return <Modal open={open} onClose={onClose} title="">{null}</Modal>;

  const kind = formats.includes(format) ? format : formats[0];
  const ways = [...src.addrs.map((a) => ({ id: `a:${a}`, text: a, punch: false })), ...src.via.map((v) => ({ id: `p:${v}`, text: v, punch: true }))];
  const one = src.addrs.includes(addr) ? addr : src.addrs[0];
  const link = kind === 'hysteria2' ? hy2LinkOf(src, one)
    : kind ? scaleLinkOf(src, src.addrs.filter((a) => !without.includes(`a:${a}`)), src.via.filter((v) => !without.includes(`p:${v}`))) : '';

  return (
    <Modal open={open} onClose={onClose} animateFrom={animateFrom} title={t('share.title', { name: src.name })}
      footer={<><span className="spacer" /><Button onClick={onClose}>{t('app.close')}</Button></>}>
      <div className="share-body" data-testid="gateway-share-dialog">
        {link ? <LinkCode link={link} size={220} /> : <div className="share-code empty">{t('share.none')}</div>}
        <div className="share-side">
          {formats.length > 1 && (
            <SegmentedControl<ShareFormat> value={kind} onChange={setFormat} aria-label={t('nodes.importKind')} items={[
              { key: 'hy2scale', label: 'hy2scale', testId: 'share-hy2scale' },
              { key: 'hysteria2', label: 'Hysteria 2', testId: 'share-hysteria2' },
            ]} />
          )}
          {kind === 'hy2scale' && ways.length > 1 && (
            <div className="share-ways" data-testid="share-ways">
              {ways.map((w) => (
                <MenuCheck key={w.id} checked={!without.includes(w.id)} testId={`share-way-${w.id}`}
                  onChange={(on) => setWithout((prev) => (on ? prev.filter((x) => x !== w.id) : [...prev, w.id]))}>
                  {w.punch ? t('share.via', { name: w.text }) : <span className="mono">{w.text}</span>}
                </MenuCheck>
              ))}
            </div>
          )}
          {kind === 'hysteria2' && src.addrs.length > 1 && (
            <div className="share-ways" role="menu" data-testid="share-ways">
              {src.addrs.map((a) => (
                <MenuRadioItem key={a} checked={a === one} onClick={() => setAddr(a)}><span className="mono">{a}</span></MenuRadioItem>
              ))}
            </div>
          )}
          {link && <button type="button" className="share-link" onClick={() => copyValue(t, link)} title={t('share.copy')} data-testid="share-link">{coverPassword(link)}</button>}
          <span className="share-note">{t('share.secret')}</span>
          {row.cfg.ca && <span className="share-note">{t('share.noCa')}</span>}
        </div>
      </div>
    </Modal>
  );
}
