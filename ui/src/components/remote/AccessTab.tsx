import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Button, FormGroup, Input, SegmentedControl, toast, IconX } from '@hy2scale/ui';
import { closeForward, getForwards, openForward, type Forward, type ForwardKind } from '@/api';
import { pagePath, usePages } from '@/store/pages';
import { useClosePage, pageLabel } from '@/components/PagesHost';
import { fmtBytes } from '@/hooks/useFormat';
import { copyToClipboard } from '@/utils/clipboard';

/**
 * What this device reaches through the node, no sign-in needed (it dials
 * through the node itself, restricted access too): a site opened in the
 * pages area, and ports of this device mapped through the node (a TCP or
 * UDP target, or an HTTP proxy to any); then what is open through it.
 */
export default function AccessTab({ path, onOpened }: { path: string; onOpened: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const openWeb = usePages((s) => s.openWeb);
  const pages = usePages((s) => s.pages);
  const closePage = useClosePage();
  const [site, setSite] = useState('');
  const [kind, setKind] = useState<ForwardKind>('tcp');
  const [target, setTarget] = useState('');
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [list, setList] = useState<Forward[]>([]);

  const refresh = () => getForwards().then((all) => setList(all.filter((f) => f.path === path))).catch(() => undefined);
  useEffect(() => {
    refresh();
    const timer = window.setInterval(refresh, 2000);
    return () => window.clearInterval(timer);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps

  const fail = (e: unknown) => toast.error(String((e as Error).message || e));
  const visit = async () => {
    if (!site.trim()) return;
    setBusy('web');
    try {
      const p = await openWeb(path, site.trim());
      setSite('');
      onOpened();
      navigate(pagePath(p.id));
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const portNum = port.trim() === '' ? 0 : Number(port);
  const portOk = Number.isInteger(portNum) && portNum >= 0 && portNum <= 65535;
  const targetOk = kind === 'proxy' || /^.+:\d{1,5}$/.test(target.trim());
  const forward = async () => {
    setBusy('fwd');
    try {
      const f = await openForward(path, kind, kind === 'proxy' ? '' : target.trim(), portNum);
      setList((l) => [...l, f]);
      setTarget('');
      setPort('');
    } catch (e) { fail(e); } finally { setBusy(null); }
  };
  const copy = async (v: string) => { if (await copyToClipboard(v)) toast.success(t('app.copied')); };
  const sites = pages.filter((p) => p.kind === 'web' && p.path === path);

  return (
    <div className="rd-access" data-testid="remote-access">
      <section className="fd-sec">
        <div className="fd-label">{t('remote.site')}</div>
        <form className="rd-row" onSubmit={(e) => { e.preventDefault(); visit(); }}>
          <Input value={site} onChange={(e) => setSite(e.target.value)} placeholder="https://example.com" className="mono"
            aria-label={t('web.address')} data-testid="web-address" />
          <Button type="submit" variant="primary" loading={busy === 'web'} disabled={!site.trim()} data-testid="web-open">{t('web.open')}</Button>
        </form>
      </section>

      <section className="fd-sec">
        <div className="fd-label">{t('remote.forward')}</div>
        <SegmentedControl<ForwardKind> value={kind} onChange={setKind}
          items={[{ key: 'tcp', label: 'TCP' }, { key: 'udp', label: 'UDP' }, { key: 'proxy', label: t('fwd.proxy'), tip: t('fwd.proxyHint') }]} />
        <div className="fwd-form">
          {kind !== 'proxy' && (
            <FormGroup label={t('fwd.target')}>
              <Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="192.0.2.10:3389" className="mono" data-testid="fwd-target" />
            </FormGroup>
          )}
          <FormGroup label={t('fwd.port')}>
            <Input value={port} onChange={(e) => setPort(e.target.value.replace(/[^0-9]/g, ''))} placeholder={t('fwd.portAuto')} className="mono" data-testid="fwd-port" />
          </FormGroup>
          <Button variant="primary" onClick={forward} loading={busy === 'fwd'} disabled={!targetOk || !portOk} data-testid="fwd-create">{t('fwd.create')}</Button>
        </div>
      </section>

      <section className="fd-sec">
        <div className="fd-label">{t('remote.openNow')}</div>
        {sites.length === 0 && list.length === 0 ? <div className="rd-muted">{t('remote.noneOpen')}</div> : (
          <div className="rd-open" data-testid="fwd-list">
            {sites.map((p) => (
              <div key={p.id} className="rd-open-row">
                <span className="rd-kind">{t('remote.siteKind')}</span>
                <button type="button" className="rd-open-main" onClick={() => { onOpened(); navigate(pagePath(p.id)); }}>{pageLabel(p)}</button>
                <span className="spacer" />
                <button type="button" className="wb-icon" aria-label={t('pages.close')} title={t('pages.close')} onClick={() => closePage(p.id)}><IconX size={14} /></button>
              </div>
            ))}
            {list.map((f) => (
              <div key={f.id} className="rd-open-row">
                <span className="rd-kind">{f.kind === 'proxy' ? t('fwd.proxy') : f.kind.toUpperCase()}</span>
                <button type="button" className="rd-open-main mono" onClick={() => copy(f.listen)}>{f.listen}</button>
                {f.target && <span className="rd-open-to mono">→ {f.target}</span>}
                <span className="spacer" />
                <span className="rd-open-stat mono">{f.conns} · <span className="stat-up">↑{fmtBytes(f.up)}</span> <span className="stat-down">↓{fmtBytes(f.down)}</span></span>
                <button type="button" className="wb-icon" aria-label={t('fwd.close')} title={t('fwd.close')}
                  onClick={async () => { await closeForward(f.id).catch(fail); refresh(); }} data-testid={`fwd-close-${f.listen}`}><IconX size={14} /></button>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
