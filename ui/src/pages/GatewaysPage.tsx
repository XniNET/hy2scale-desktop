import { useMemo, useRef, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Card, Button, Badge, Tooltip, Table, ExpandButton, IconLink, IconPlus, useToast, useConfirm, useSelection, useModalState,
  type Column,
} from '@hy2scale/ui';
import { retryGateway, type Gateway } from '@/api';
import { useLive } from '@/store/live';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { fmtRate } from '@/hooks/useFormat';
import { useNavSelect } from '@/hooks/useNavSelect';
import { useDeselectOnBlankClick } from '@/hooks/useDeselectOnBlankClick';
import { boldMarkup } from '@/utils/richText';
import { fmtSince } from '@/utils/time';
import ResponsiveActions from '@/components/ResponsiveActions';
import { AreaList, Dot } from '@/shell/area';
import { EgressCell } from '@/components/nodes/cells';
import { BulkButtons, EditSelectedButton, pickSelected } from '@/components/SelectionActions';
import GatewayModal from '@/components/gateways/GatewayModal';
import GatewayImportModal from '@/components/gateways/GatewayImportModal';
import GatewayDetailModal from '@/components/gateways/GatewayDetailModal';
import {
  addressInUse, addressLines, dropPaths, gatewayRows, gatewayStatusCell, isConnected, lastError, pathRoot,
  type GatewayRow,
} from '@/components/gateways/rows';

interface EditTarget { editing: Gateway | null; prefill?: Partial<Gateway> | null }

/** Gateways: the nodes this device signs in to, with their live state. */
export default function GatewaysPage() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const status = useLive((s) => s.status);
  const { data: cfgDoc } = useConfig();
  const save = useSaveConfig();

  const rows = useMemo(() => gatewayRows(cfgDoc?.config, status?.gateways), [cfgDoc, status]);
  const keys = useMemo(() => rows.map((r) => r.cfg.name), [rows]);
  const selection = useSelection(keys);
  useNavSelect(keys, selection);
  const scopeRef = useRef<HTMLDivElement | null>(null);
  useDeselectOnBlankClick(selection, scopeRef);
  const selected = pickSelected(rows, selection.selected, (r) => r.cfg.name);

  const edit = useModalState<EditTarget>();
  const importer = useModalState();
  const detail = useModalState<string>();
  const detailRow = rows.find((r) => r.cfg.name === detail.data);

  const err = (e: unknown) => toast.error(String((e as Error).message || e));

  const toggle = async (enabled: boolean) => {
    const names = new Set(selected.filter((r) => !r.cfg.disabled !== enabled).map((r) => r.cfg.name));
    try {
      await save((c) => {
        c.gateways = c.gateways.map((g) => (names.has(g.name) ? { ...g, disabled: enabled ? undefined : true } : g));
      });
      toast.success(`${enabled ? t('app.bulkEnable') : t('app.bulkDisable')}: ${names.size}`);
    } catch (e) { err(e); }
  };

  const remove = async () => {
    const ok = await confirm({
      title: t('app.bulkDelete'), message: t('app.bulkDeleteConfirm', { count: selected.length }),
      danger: true, confirmText: t('app.delete'), cancelText: t('app.cancel'),
    });
    if (!ok) return;
    const gone = new Set(selected.map((r) => r.cfg.name));
    const roots = selected.map(pathRoot);
    try {
      await save((c) => {
        c.gateways = c.gateways.filter((g) => !gone.has(g.name));
        // their path settings go too, unless another gateway is that node
        const kept = new Set(rows.filter((r) => !gone.has(r.cfg.name)).flatMap((r) => [r.cfg.name, pathRoot(r)]));
        for (const root of roots) if (!kept.has(root)) dropPaths(c, root);
      });
      selection.clear();
      toast.success(`${t('app.bulkDelete')}: ${gone.size}`);
    } catch (e) { err(e); }
  };

  const retry = async (list: GatewayRow[]) => {
    try {
      await Promise.all(list.map((r) => retryGateway(r.cfg.name)));
      toast.success(`${t('gateways.retry')}: ${list.length}`);
    } catch (e) { err(e); }
  };
  const retryable = selected.filter((r) => !r.cfg.disabled && !r.st?.connected);

  const columns: Column<GatewayRow>[] = [
    {
      key: 'status', title: t('nodes.status'), width: '75px', className: 'col-status',
      sortValue: (r) => (isConnected(r) && (r.st?.latency_ms ?? 0) > 0 ? r.st!.latency_ms! : null),
      render: (r) => gatewayStatusCell(t, r),
    },
    {
      key: 'name', title: t('gateways.name'), className: 'col-name',
      sortValue: (r) => r.cfg.name,
      render: (r) => {
        const up = isConnected(r);
        const actual = r.st?.actual;
        const e = lastError(r);
        return (
          <span className="sub-name-wrap gw-name">
            <span className="peer-name-cell">{r.cfg.name}</span>
            {actual && actual !== r.cfg.name && <span className="gw-actual" title={t('gateways.nodeName')}>{actual}</span>}
            {up && r.st?.mode === 'restricted' && (
              <> <span title={t('nodes.restrictedTitle')}><Badge variant="muted" className="badge-restricted">{t('nodes.restricted')}</Badge></span></>
            )}
            {up && r.st?.mode === 'full' && <> <span title={t('nodes.invisibleTitle')}><Badge variant="muted">{t('nodes.full')}</Badge></span></>}
            {up && r.st?.punched && <> <Badge variant="blue">{t('punch.state.connected')}</Badge></>}
            {r.cfg.disabled && <> <Badge variant="muted">{t('gateways.disabled')}</Badge></>}
            {e && (
              <span className="gw-error-line">
                <Tooltip content={<div className="gw-error-tip">{e}</div>}><span className="gw-error">{e}</span></Tooltip>
              </span>
            )}
          </span>
        );
      },
    },
    {
      key: 'addr', title: t('nodes.address'), className: 'gw-addr-col',
      sortValue: (r) => addressInUse(r) || null,
      render: (r) => {
        // the address in use (else the first configured); every address,
        // with its round trip, behind +N
        const lines = addressLines(t, r, 'tip');
        const shown = addressInUse(r) || (r.cfg.punch?.signal?.length ? `${t('punch.route')} · ${r.cfg.punch.signal[0]}` : '—');
        return (
          <span className="gw-addr">
            <span className={isConnected(r) ? 'gw-addr-main' : 'gw-addr-main text-muted'} title={shown}>{shown}</span>
            {lines.length > 1 && (
              <> <Tooltip content={<div className="gw-addr-tip">{lines.map((l, i) => <div key={i} className="cell-small">{l}</div>)}</div>}>
                <Badge variant="muted">+{lines.length - 1}</Badge>
              </Tooltip></>
            )}
          </span>
        );
      },
    },
    {
      key: 'egress', title: t('nodes.egressIp'), className: 'col-egress-ip',
      sortValue: (r) => {
        const e = isConnected(r) ? r.st?.egress : undefined;
        return (e?.ipv4?.ok && e.ipv4.ip ? String(e.ipv4.ip) : '') || (e?.ipv6?.ok && e.ipv6.ip ? String(e.ipv6.ip) : '') || null;
      },
      render: (r) => (isConnected(r) ? <EgressCell t={t} egress={r.st?.egress} /> : <span className="text-muted">—</span>),
    },
    {
      key: 'conns', title: t('gateways.conns'), className: 'gw-narrow',
      sortValue: (r) => (isConnected(r) ? r.st?.conns_up ?? 0 : null),
      render: (r) => (isConnected(r) && r.st?.conns
        ? <span className="gw-mono"><span className={r.st.conns_up === r.st.conns ? undefined : 'text-bad'}>{r.st.conns_up ?? 0}</span>/{r.st.conns}</span>
        : <span className="text-muted">—</span>),
    },
    {
      key: 'traffic', title: t('nodes.traffic'), width: '160px', className: 'col-traffic',
      sortValue: (r) => (r.st?.tx_rate || 0) + (r.st?.rx_rate || 0),
      render: (r) => (isConnected(r) ? (
        <>
          <span className="stat-up">{fmtRate(r.st?.tx_rate || 0)}</span>
          {' '}<span className="text-muted">/</span>{' '}
          <span className="stat-down">{fmtRate(r.st?.rx_rate || 0)}</span>
        </>
      ) : <span className="text-muted">—</span>),
    },
    {
      key: 'since', title: t('gateways.since'), className: 'gw-narrow',
      sortValue: (r) => (isConnected(r) && r.st?.since ? -Date.parse(r.st.since) : null),
      render: (r) => (isConnected(r) && r.st?.since ? <span className="gw-mono">{fmtSince(r.st.since)}</span> : <span className="text-muted">—</span>),
    },
  ];

  const openEdit = (row: GatewayRow, from: Parameters<typeof edit.show>[1]) => edit.show({ editing: row.cfg }, from);

  const actions = (
    <ResponsiveActions selectedCount={selection.count} onClearSelection={selection.clear}>
      <BulkButtons selected={selected} isEnabled={(r) => !r.cfg.disabled} onToggle={toggle} onDelete={remove}>
        {retryable.length > 0 && <Button size="sm" onClick={() => retry(retryable)}>{t('gateways.retry')}</Button>}
      </BulkButtons>
      <EditSelectedButton selected={selected} onEdit={(r, e: MouseEvent) => openEdit(r, e.currentTarget)} />
      <ExpandButton
        variant="primary"
        label={t('gateways.add')}
        testId="add-gateway-btn"
        moreLabel={t('app.moreActions')}
        onClick={(e) => edit.show({ editing: null, prefill: null }, e)}
        actions={[
          { key: 'link', label: t('gateways.importTitle'), icon: IconLink, onClick: (e) => importer.show(undefined, e), testId: 'add-gateway-link' },
        ]}
      />
    </ResponsiveActions>
  );

  // console layout: the gateways beside the page; a click opens one
  const panel = (
    <AreaList title={t('gateways.title')} count={rows.length}
      tools={<button type="button" className="wb-icon" title={t('panel.add')} onClick={(e) => edit.show({ editing: null, prefill: null }, e)}><IconPlus size={15} /></button>}
      empty={t('gateways.none')}
      groups={[{ key: 'gw', items: rows.map((r) => ({
        key: r.cfg.name,
        label: r.cfg.name,
        lead: <Dot tone={r.cfg.disabled ? 'gray' : isConnected(r) ? 'green' : r.st?.phase === 'connecting' ? 'orange' : 'red'} />,
        meta: r.cfg.disabled ? t('gateways.disabled') : isConnected(r) ? (r.st?.latency_ms !== undefined ? `${r.st.latency_ms} ms` : '') : t('overview.offline'),
        muted: r.cfg.disabled,
        active: detail.modalProps.open && detail.data === r.cfg.name,
        onClick: (el) => detail.show(r.cfg.name, el),
        testId: `panel-gw-${r.cfg.name}`,
      })) }]} />
  );

  return (
    <div className="hy-page">
      {panel}
      <Card fill={1} title={t('gateways.title')} count={rows.length} actions={actions} noPadding>
        <div ref={scopeRef} className="list-scope gw-table">
          <Table
            id="gateways"
            columns={columns}
            data={rows}
            rowKey={(r) => r.cfg.name}
            rowClassName={(r) => (r.cfg.disabled ? 'disabled-row' : undefined)}
            emptyText={boldMarkup(t('gateways.empty'))}
            selection={selection}
            paginate={false}
            onRowClick={(r, _i, origin) => detail.show(r.cfg.name, origin)}
          />
        </div>
      </Card>

      <GatewayModal
        {...edit.modalProps}
        editing={edit.data?.editing ?? null}
        prefill={edit.data?.prefill ?? null}
      />
      <GatewayImportModal
        {...importer.modalProps}
        onImport={(prefill, anchor) => {
          importer.close();
          edit.show({ editing: null, prefill }, anchor);
        }}
      />
      <GatewayDetailModal
        {...detail.modalProps}
        row={detailRow}
        onRetry={(r) => retry([r])}
        onEdit={(r, anchor) => { detail.close(); openEdit(r, anchor); }}
      />
    </div>
  );
}
