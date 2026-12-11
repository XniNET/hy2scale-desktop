// Form state of the settings tabs lives in the page, so switching tabs
// keeps unsaved edits. Each form is seeded once from the first fetch after
// mount (useServerFormInit) and re-seeded only after its own save.
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from '@hy2scale/ui';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { useServerFormInit } from '@/hooks/useFormInit';
import { MTU_DEFAULT, validDNS, validMTU } from './validate';

type ConfigQuery = ReturnType<typeof useConfig>;

export interface Row { id: number; value: string }

const split = (s?: string) => (s || '').split(',').map((x) => x.trim()).filter(Boolean);

function useRows() {
  const next = useRef(1);
  const [rows, setRows] = useState<Row[]>([]);
  return {
    rows,
    seed: (values: string[]) => setRows(values.map((value) => ({ id: next.current++, value }))),
    add: () => setRows((r) => [...r, { id: next.current++, value: '' }]),
    remove: (row: Row) => setRows((r) => r.filter((x) => x.id !== row.id)),
    edit: (row: Row, value: string) => setRows((r) => r.map((x) => (x.id === row.id ? { ...x, value } : x))),
    set: setRows,
  };
}

export function useGeneralForm(q: ConfigQuery) {
  const { t } = useTranslation();
  const save = useSaveConfig();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const resync = useServerFormInit(q, (d) => setName(d.config.name || ''));
  const submit = async () => {
    setBusy(true);
    try {
      await save((c) => { c.name = name.trim(); });
      resync();
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return { name, setName, busy, submit };
}

export function useNetworkForm(q: ConfigQuery) {
  const { t } = useTranslation();
  const save = useSaveConfig();
  const dns = useRows();
  const geo = useRows();
  const [mtu, setMtu] = useState('');
  const [adapter, setAdapter] = useState('');
  const [onLoss, setOnLoss] = useState<'block' | 'open'>('block');
  const [busy, setBusy] = useState(false);
  const resync = useServerFormInit(q, (d) => {
    dns.seed(split(d.config.dns_upstreams));
    geo.seed(d.config.geoip || []);
    setMtu(String(d.config.tun?.mtu || MTU_DEFAULT));
    setAdapter(d.config.tun?.name || '');
    setOnLoss(d.config.tun?.on_loss === 'open' ? 'open' : 'block');
  });
  const dnsBad = dns.rows.some((r) => r.value.trim() !== '' && !validDNS(r.value));
  const mtuBad = !validMTU(mtu);
  const submit = async () => {
    setBusy(true);
    try {
      await save((c) => {
        c.dns_upstreams = dns.rows.map((r) => r.value.trim()).filter(Boolean).join(',');
        c.geoip = geo.rows.map((r) => r.value.trim()).filter(Boolean);
        c.tun = { ...c.tun, mtu: mtu.trim() === '' ? MTU_DEFAULT : Number(mtu), name: adapter.trim(), on_loss: onLoss };
      });
      resync();
      toast.success(t('settings.saved'));
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setBusy(false);
    }
  };
  return { dns, geo, mtu, setMtu, adapter, setAdapter, onLoss, setOnLoss, busy, submit, dnsBad, mtuBad };
}

export type GeneralForm = ReturnType<typeof useGeneralForm>;
export type NetworkForm = ReturnType<typeof useNetworkForm>;
