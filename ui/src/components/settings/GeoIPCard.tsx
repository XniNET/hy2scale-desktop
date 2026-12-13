import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Badge, Button, Card, DetailGrid, FileDropZone, FormStack, IconTrash, Progress, SegmentedControl, useConfirm, useToast,
} from '@hy2scale/ui';
import { getGeoStatus, removeGeoDatabase, setGeoMode, updateGeoNow, uploadGeoDatabase, type GeoDatabase, type GeoMode } from '@/api';
import { fmtBytes } from '@/hooks/useFormat';
import { clearGeoCache } from '@/components/geo/useGeo';

const KIND_ORDER = ['city', 'country', 'asn'] as const;
const SOURCE_NAME: Record<string, string> = { dbip: 'DB-IP Lite', iplocate: 'IPLocate' };
const when = (s?: string) => (s ? new Date(s).toLocaleString() : '—');

/**
 * The GeoIP databases (a public service when automatic): installed by the
 * user, or downloaded from the publishers the public-services list names.
 */
export function GeoIPCard() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const { data: status } = useQuery({
    queryKey: ['geo-status'], queryFn: getGeoStatus,
    // follow a running check
    refetchInterval: (q) => (q.state.data?.auto.state === 'checking' ? 2000 : 30000),
  });
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const mode: GeoMode = status?.mode || 'manual';
  const auto = status?.auto;
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['geo-status'] });
    clearGeoCache();
  };
  const fail = (e: unknown) => toast.error(String((e as Error).message || e));

  const switchMode = async (m: GeoMode) => {
    if (m === mode) return;
    try { await setGeoMode(m); refresh(); } catch (e) { fail(e); }
  };
  const checkNow = async () => {
    try { await updateGeoNow(); refresh(); } catch (e) { fail(e); }
  };
  const install = async () => {
    if (!file) return;
    setProgress(0);
    try {
      const db = await uploadGeoDatabase(file, setProgress);
      toast.success(t('geo.installed', { type: db.type }));
      setFile(null);
      refresh();
    } catch (e) {
      fail(e);
    } finally {
      setProgress(null);
    }
  };
  const remove = async (db: GeoDatabase) => {
    if (!await confirm({ title: t('geo.title'), message: t('geo.deleteConfirm', { type: db.type }), danger: true, confirmText: t('app.delete') })) return;
    try { await removeGeoDatabase(db.kind); refresh(); } catch (e) { fail(e); }
  };

  const state = !auto ? '—'
    : auto.reason === 'never_public' ? <span className="text-muted">{t('geo.reason.never_public')}</span>
      : auto.state === 'checking' ? t('geo.state.checking')
        : auto.reason === 'no_list' ? <span className="text-muted">{t('geo.reason.no_list')}</span>
          : auto.state === 'error' ? <span className="geo-error" title={auto.error}>{auto.error || t('geo.state.error')}</span>
            : t('geo.state.idle');
  const dbs = [...(status?.databases || [])].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind));

  return (
    <Card title={t('geo.title')} actions={
      <SegmentedControl<GeoMode> value={mode} onChange={switchMode} items={[
        { key: 'manual', label: t('geo.manual'), testId: 'geo-mode-manual' },
        { key: 'auto', label: t('geo.auto'), testId: 'geo-mode-auto' },
      ]} />
    }>
      <FormStack maxWidth={560} gap={16}>
        {mode === 'auto' && (
          <div className="geo-auto" data-testid="geo-auto">
            <DetailGrid variant="plain" columns={2} items={[
              [t('geo.source'), auto?.source
                ? <span>{SOURCE_NAME[auto.source]}<span className="text-muted"> · {t(auto.source === 'dbip' ? 'geo.primary' : 'geo.backup')}</span></span>
                : '—'],
              [t('geo.state'), <span data-testid="geo-state">{state}</span>],
              [t('geo.lastUpdate'), when(auto?.last_update)],
              [t('geo.nextCheck'), when(auto?.next_check)],
            ]} />
            <Button className="align-start" onClick={checkNow} loading={auto?.state === 'checking'}
              disabled={auto?.state === 'blocked'} data-testid="geo-check">{t('geo.checkNow')}</Button>
          </div>
        )}

        {dbs.length === 0 ? (
          <div className="text-muted" data-testid="geo-none">{t('geo.none')}</div>
        ) : (
          <div className="geo-dbs" data-testid="geo-dbs">
            {dbs.map((d) => (
              <div className="geo-db" key={d.kind} data-testid={`geo-db-${d.kind}`}>
                <Badge variant="blue">{t(`geo.kind.${d.kind}`)}</Badge>
                <span className="geo-db-type">{d.type}</span>
                <span className="text-muted geo-db-meta">
                  {[d.build ? new Date(d.build).toLocaleDateString() : '', fmtBytes(d.size),
                    SOURCE_NAME[d.source] || t('geo.uploaded')].filter(Boolean).join(' · ')}
                </span>
                {mode === 'manual' && (
                  <button type="button" className="geo-db-del" onClick={() => remove(d)} aria-label={t('app.delete')} title={t('app.delete')}>
                    <IconTrash size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}

        {mode === 'manual' && (
          <>
            <FileDropZone file={file} onFileSelected={setFile} accept=".mmdb,.gz,.tgz,.tar"
              emptyHint={t('geo.drop')} emptyAcceptHint={t('geo.accept')} disabled={progress !== null} />
            {progress !== null && <Progress value={Math.round(progress * 100)} />}
            <Button variant="primary" className="align-start" onClick={install} disabled={!file || progress !== null}
              data-testid="geo-install">{t('geo.install')}</Button>
          </>
        )}
      </FormStack>
    </Card>
  );
}
