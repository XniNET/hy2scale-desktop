import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Badge, Button, Card, DetailGrid, FieldLabel, IconButton, IconCopy, IconRotateCw, Input, Table, toast, type Column } from '@hy2scale/ui';
import { getCapture, type Cause } from '@/api';
import { useConfig } from '@/hooks/useConfig';
import { useLive } from '@/store/live';
import { copyToClipboard } from '@/utils/clipboard';
import { policyName, ruleName } from './ruleNames';

const PREFIX_SHOWN = 500;

export default function CaptureCard() {
  const { t } = useTranslation();
  const { data: doc } = useConfig();
  const q = useQuery({ queryKey: ['capture'], queryFn: getCapture });
  const [filter, setFilter] = useState('');
  const cap = q.data;
  const policy = doc?.config.policy;

  // the capture set changed: read it again
  const live = useLive((s) => {
    const c = s.status?.capture;
    return c ? `${c.mode}|${c.full4 ? 1 : 0}|${c.full6 ? 1 : 0}|${c.prefixes}|${c.host_routes}` : '';
  });
  const { refetch } = q;
  useEffect(() => { if (live) refetch(); }, [live, refetch]);

  const prefixes = useMemo(() => {
    const f = filter.trim().toLowerCase();
    return f ? (cap?.list || []).filter((p) => p.toLowerCase().includes(f)) : cap?.list || [];
  }, [cap, filter]);

  const copyAll = async () => {
    if (await copyToClipboard((cap?.list || []).join('\n'))) toast.success(t('app.copied'));
  };

  const columns: Column<Cause>[] = [
    { key: 'policy', title: t('tools.causePolicy'), render: (c) => policyName(policy, c.policy) || (c.policy === 'direct' ? t('policy.direct') : c.policy) || '—' },
    {
      key: 'rule', title: t('tools.causeRule'),
      render: (c) => {
        const n = ruleName(policy, c.policy, c.rule);
        return <span>{n}{n && ' '}<span className="tool-pos">{c.path}</span></span>;
      },
    },
    { key: 'reason', title: t('tools.reason'), render: (c) => t(`tools.reason.${c.reason}`, { defaultValue: c.reason }) },
    { key: 'full', title: t('tools.causeFull'), width: '1%', render: (c) => (c.full ? <Badge variant="orange">{t('tools.causeFull')}</Badge> : null) },
  ];

  const families = [cap?.full4 && 'IPv4', cap?.full6 && 'IPv6'].filter(Boolean).join(', ');
  const dash = '—';

  return (
    <Card title={t('tools.capture')}
      actions={<IconButton icon={IconRotateCw} label={t('tools.refresh')} variant="outline" onClick={() => refetch()} data-testid="capture-refresh" />}>
      {!cap ? <div className="tool-note">{q.isError ? String((q.error as Error).message) : t('app.loading')}</div> : (
        <div className="tool-sections">
          <DetailGrid variant="plain" items={[
            [t('tools.captureMode'), t(cap.mode === 'full' ? 'conn.mode.full' : 'conn.mode.selective')],
            [t('tools.full'), families || dash],
            [t('tools.prefixes'), cap.prefixes],
            [t('tools.hostRoutes'), cap.host_routes],
          ]} />
          <div>
            <FieldLabel>{t('tools.causes')}</FieldLabel>
            <div className="tool-causes">
              <Table columns={columns} data={cap.causes || []} rowKey={(c, i) => `${c.policy}|${c.path}|${i}`}
                paginate={false} id="tools-causes" emptyText={t('tools.noCauses')} />
            </div>
          </div>
          <div>
            <div className="tool-list-head">
              <FieldLabel>{t('tools.prefixes')}</FieldLabel>
              <Input className="tool-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t('tools.filter')} spellCheck={false} />
              <Button size="sm" icon={<IconCopy size={14} />} disabled={!cap.list?.length} onClick={copyAll}>{t('tools.copyAll')}</Button>
            </div>
            <div className="tool-listbox mono">
              {prefixes.length === 0 ? <span className="muted">{dash}</span>
                : prefixes.slice(0, PREFIX_SHOWN).map((p) => <div key={p}>{p}</div>)}
              {prefixes.length > PREFIX_SHOWN && <div className="muted">+{prefixes.length - PREFIX_SHOWN}</div>}
            </div>
            {cap.truncated && <div className="tool-note">{t('tools.truncated')}</div>}
          </div>
          {(cap.host_list?.length ?? 0) > 0 && (
            <div>
              <FieldLabel>{t('tools.hostRoutes')}</FieldLabel>
              <div className="tool-listbox mono">
                {cap.host_list.slice(0, PREFIX_SHOWN).map((p) => <div key={p}>{p}</div>)}
              </div>
            </div>
          )}
          <div>
            <FieldLabel>{t('tools.dnsServers')}</FieldLabel>
            <div className="tool-listbox mono">
              {(cap.dns_servers?.length ?? 0) === 0 ? <span className="muted">{dash}</span> : cap.dns_servers.map((p) => <div key={p}>{p}</div>)}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
