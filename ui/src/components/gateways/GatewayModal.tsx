import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EditableTitle,
  Modal, Button, Input, PasswordInput, Toggle, Textarea, Select, SegmentedControl, Collapsible,
  FormGroup, FormGrid, Hint, SortableList, useToast,
} from '@hy2scale/ui';
import type { BBRProfile, Gateway } from '@/api';
import { useLive } from '@/store/live';
import { useConfig, useSaveConfig } from '@/hooks/useConfig';
import { useDialogInit } from '@/hooks/useFormInit';
import { treePaths } from '@/components/nodes/model';
import { certHash } from '@/utils/nodeLink';
import { OrderedList, toListItems, fromListItems, type ListItem } from './OrderedList';
import { findGateway, nameIsValid, renamePaths, rulesReference, standInName } from './rows';

interface AddrItem { id: number; host: string; port: string }
let addrNextId = 1;
const blankAddr = (): AddrItem => ({ id: addrNextId++, host: '', port: '' });

type Family = '' | 'ipv4' | 'ipv6';

// Brutal rates: Mbps in the form, bytes/s in the configuration
const toMbps = (bytes?: number) => (bytes ? String(bytes / 125000) : '');
const toBytes = (mbps: string) => {
  const v = Math.round((parseFloat(mbps) || 0) * 125000);
  return v > 0 ? v : undefined;
};

interface Props {
  open: boolean;
  onClose: () => void;
  animateFrom?: { x: number; y: number };
  /** The gateway being edited; null adds one. */
  editing: Gateway | null;
  /** Values for a new gateway (an imported link). */
  prefill?: Partial<Gateway> | null;
}

// isIPv6Literal: an IPv6 address, optionally with a zone (link-local "%eth0")
// or an embedded IPv4 tail (an IPv4-mapped address).
function isIPv6Literal(s: string): boolean {
  const [addr, zone] = s.split('%');
  if (zone !== undefined && !/^[\w.-]+$/.test(zone)) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(addr) || !addr.includes(':')) return false;
  let head = addr;
  let groups = 8;
  const v4 = addr.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    if (!v4[2].split('.').every((o) => +o <= 255 && String(+o) === o)) return false;
    head = v4[1].endsWith('::') ? v4[1] : v4[1].slice(0, -1);
    groups = 6;
  }
  if (head.includes('.')) return false;
  const halves = head.split('::');
  if (halves.length > 2) return false;
  const parts = (h: string) => (h ? h.split(':') : []);
  const all = [...parts(halves[0]), ...(halves.length === 2 ? parts(halves[1]) : [])];
  if (!all.every((g) => /^[0-9a-fA-F]{1,4}$/.test(g))) return false;
  return halves.length === 2 ? all.length < groups : all.length === groups;
}

function parseAddr(a: string): AddrItem {
  const m = a.match(/^(.+):([\d,-]*)$/);
  return m ? { id: addrNextId++, host: m[1], port: m[2] } : { id: addrNextId++, host: a, port: '' };
}

const onePort = (p: string) => /^\d+$/.test(p) && +p >= 1 && +p <= 65535;
/** One port, or a list for port hopping: "5565,44000-45000". */
const validPort = (p: string) => p.split(',').every((part) => {
  const [a, b, ...rest] = part.split('-');
  return !rest.length && onePort(a) && (b === undefined || (onePort(b) && +a <= +b));
});

/**
 * Add / edit a gateway (hy2scale's NodeModal, with what the client has):
 * name, addresses (manual or punched), password, Brutal / BBR, TLS.
 */
export default function GatewayModal({ open, onClose, animateFrom, editing, prefill }: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const save = useSaveConfig();
  const { data: cfgDoc } = useConfig();
  const tree = useLive((s) => s.tree);
  const gwStatus = useLive((s) => s.status?.gateways);

  const [loading, setLoading] = useState(false);
  const [name, setName] = useState('');
  const [nameError, setNameError] = useState('');
  const [addrItems, setAddrItems] = useState<AddrItem[]>([blankAddr()]);
  const [addrError, setAddrError] = useState('');
  const [addrTab, setAddrTab] = useState<'manual' | 'punch'>('manual');
  const [signal, setSignal] = useState<ListItem[]>(toListItems([]));
  const [family, setFamily] = useState<Family>('');
  const [portMap, setPortMap] = useState(true);
  const [birthday, setBirthday] = useState(true);
  const [password, setPassword] = useState('');
  const [sni, setSni] = useState('');
  const [insecure, setInsecure] = useState(true);
  const [ca, setCa] = useState('');
  const [cert, setCert] = useState('');
  const [advanced, setAdvanced] = useState(false);
  // Brutal: on = fixed upload / download rates; an empty one = BBR there
  const [brutal, setBrutal] = useState(false);
  const [maxTx, setMaxTx] = useState('');
  const [maxRx, setMaxRx] = useState('');
  const [bbrProfile, setBbrProfile] = useState<BBRProfile>('');
  // Salamander password (plain Hysteria 2 servers)
  const [obfs, setObfs] = useState('');

  useDialogInit(open, editing?.name ?? prefill ?? null, () => {
    const g: Partial<Gateway> = editing ?? prefill ?? {};
    setObfs(g.obfs ?? '');
    setNameError('');
    setAddrError('');
    setName(g.name ?? '');
    const addrs = g.addrs ?? [];
    setAddrItems(addrs.length ? addrs.map(parseAddr) : g.punch ? [] : [blankAddr()]);
    setSignal(toListItems(g.punch?.signal ?? []));
    setFamily(g.punch?.family === 'ipv4' || g.punch?.family === 'ipv6' ? g.punch.family : '');
    setPortMap(!g.punch?.no_port_map);
    setBirthday(!g.punch?.no_birthday);
    setAddrTab(!addrs.length && g.punch ? 'punch' : 'manual');
    setPassword(g.password ?? '');
    setSni(g.sni ?? '');
    // a new entry skips verification (hy2scale nodes use self-signed
    // certificates); a link says what it wants
    setInsecure(editing || prefill ? !!g.insecure : true);
    setCa(g.ca ?? '');
    setCert(g.cert ?? '');
    setBrutal(!!(g.max_tx || g.max_rx));
    setMaxTx(toMbps(g.max_tx));
    setMaxRx(toMbps(g.max_rx));
    setBbrProfile(g.bbr_profile || '');
    setAdvanced(!!(g.sni || g.ca || g.cert || g.max_tx || g.max_rx || g.bbr_profile || g.obfs));
  });

  // The entry as it is now: the service renames it to the node's own name
  // when it connects, also while this dialog is open.
  const current = editing ? findGateway(cfgDoc?.config.gateways, editing) : undefined;
  const st = editing ? gwStatus?.find((s) => s.name === (current ?? editing).name) : undefined;
  const actual = st?.actual;
  // a hy2scale node names itself; only a plain Hysteria 2 server is named here
  const nameLocked = !!st?.connected && !st.native;
  const shownName = nameLocked ? actual || st.name : name;
  const target = name.trim() || editing?.name || '';
  const signalOptions = useMemo(() => treePaths(tree, gwStatus ?? [])
    .filter((p) => p.includes('/') && (!target || [target, actual].includes(p.split('/').pop()))),
  [tree, gwStatus, target, actual]);

  const manualBlank = addrItems.every((r) => !r.host.trim() && !r.port.trim());
  const signals = fromListItems(signal);
  const punchSet = signals.length > 0;
  // met over public services: no address needed
  const contact = !!prefill?.contact || !!st?.contact;

  const validateAddrs = (): string[] | null => {
    setAddrError('');
    if (manualBlank) {
      if (punchSet || contact) return [];
      setAddrTab('manual');
      setAddrError(t('gateways.needAddress'));
      return null;
    }
    const out: string[] = [];
    for (const item of addrItems) {
      const host = item.host.trim();
      const port = item.port.trim();
      if (!host) { setAddrTab('manual'); setAddrError(t('nodes.hostRequired')); return null; }
      if (!validPort(port)) { setAddrTab('manual'); setAddrError(t('gateways.invalidPort')); return null; }
      const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
      if ((bare.includes(':') || host.startsWith('[')) && !isIPv6Literal(bare)) {
        setAddrTab('manual');
        setAddrError(t('nodes.invalidIPv6'));
        return null;
      }
      // Bare IPv6 in brackets so "<host>:<port>" parses unambiguously.
      const a = `${bare.includes(':') ? `[${bare}]` : bare}:${port}`;
      if (out.includes(a)) { setAddrTab('manual'); setAddrError(t('nodes.dupAddress', { addr: a })); return null; }
      out.push(a);
    }
    return out;
  };

  const handleSubmit = async () => {
    setNameError('');
    const others = (cfgDoc?.config.gateways ?? []).filter((g) => g.name !== (current ?? editing)?.name).map((g) => g.name);
    const typed = name.trim();
    // the entry keeps its name unless another one was typed
    const keep = nameLocked || typed === editing?.name;
    if (!keep && typed) {
      if (!nameIsValid(typed)) { setNameError(t('nodes.nodeNameInvalid')); return; }
      if (others.includes(typed)) { setNameError(t('gateways.nameTaken')); return; }
    }
    const addrs = validateAddrs();
    if (!addrs) return;
    const finalName = (keep ? (current ?? editing)?.name : typed)
      || standInName(punchSet && !addrs.length ? signals[0].split('/').pop() || '' : addrs[0] ?? '', others);
    if (punchSet) {
      const ends = new Set([finalName, actual].filter(Boolean));
      const bad = signals.find((p) => !ends.has(p.split('/').pop() || ''));
      if (bad) {
        setAddrTab('punch');
        setAddrError(t('nodes.punchPathEnd', { path: bad, name: actual || finalName }));
        return;
      }
    }
    if (!password.trim()) { toast.error(t('nodes.passRequired')); return; }
    const obfsValue = punchSet ? '' : obfs.trim();
    if (obfsValue && new TextEncoder().encode(obfsValue).length < 4) { setAdvanced(true); toast.error(t('gateways.obfsShort')); return; }
    const pin = cert.trim() ? certHash(cert) : undefined;
    if (pin === null) { setAdvanced(true); toast.error(t('gateways.certBad')); return; }
    const tx = brutal ? toBytes(maxTx) : undefined;

    const entry: Gateway = {
      ...(editing ?? {}),
      name: finalName,
      addrs,
      punch: punchSet ? {
        signal: signals,
        family: family || undefined,
        no_port_map: portMap ? undefined : true,
        no_birthday: birthday ? undefined : true,
      } : undefined,
      password: password.trim(),
      sni: sni.trim() || undefined,
      insecure: insecure || undefined,
      ca: ca.trim() || undefined,
      cert: pin,
      contact: editing ? undefined : prefill?.contact,
      max_tx: tx,
      max_rx: brutal ? toBytes(maxRx) : undefined,
      // BBR sends the upload only where no Brutal rate is set
      bbr_profile: tx ? undefined : bbrProfile || undefined,
      disabled: editing?.disabled || undefined,
      obfs: obfsValue || undefined,
    };

    setLoading(true);
    // Paths start with the node's name: renaming the entry renames them
    // only while the node has not reported another name.
    let warnRules = false;
    try {
      await save((c) => {
        if (editing) {
          const now = findGateway(c.gateways, editing);
          if (!now) throw new Error(t('gateways.gone', { name: editing.name }));
          const was = now.name;
          c.gateways[c.gateways.indexOf(now)] = keep ? { ...entry, name: was } : entry;
          if (!keep && was !== finalName && (actual || was) === was) {
            renamePaths(c, was, finalName);
            warnRules = rulesReference(c, was);
          }
        } else {
          c.gateways = [...(c.gateways ?? []), entry];
        }
      });
      toast.success(t('gateways.saved', { name: finalName }));
      if (warnRules) toast.info(t('gateways.renameRules', { name: editing!.name }));
      onClose();
    } catch (e) {
      toast.error(String((e as Error).message || e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={<EditableTitle value={shownName} disabled={nameLocked} disabledHint={t('gateways.nameLocked')} onChange={(v) => { setName(v); setNameError(''); }} kicker={t(editing ? 'gateways.editTitle' : 'gateways.addTitle')}
        placeholder={t('gateways.nameHint')} editLabel={t('app.rename')} error={nameError || undefined}
        testId="gateway-name-title" />}
      animateFrom={animateFrom}
      footer={
        <>
          <Button onClick={onClose}>{t('app.cancel')}</Button>
          <Button variant="primary" onClick={handleSubmit} loading={loading} data-testid="gateway-save">
            {editing ? t('app.save') : t('nodes.connect')}
          </Button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>

        {/* Addresses: manual rows and/or a punched connection */}
        <FormGroup label={t('nodes.addresses')}>
          <>
            <SegmentedControl<'manual' | 'punch'>
              value={addrTab}
              onChange={setAddrTab}
              className="gw-addr-tabs"
              items={[
                { key: 'manual', label: t('nodes.addrManual'), count: manualBlank ? 0 : addrItems.length, testId: 'gw-addr-manual' },
                { key: 'punch', label: t('nodes.addrPunch'), count: signals.length, testId: 'gw-addr-punch' },
              ]}
            />
            {addrError && <div className="field-error">{addrError}</div>}
            {addrTab === 'punch' ? (
              <div data-testid="punch-panel" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                <div className="punch-sub">{t('nodes.punchSignal')}</div>
                <OrderedList items={signal} onChange={setSignal} options={signalOptions}
                  placeholder={t('gateways.punchSignalHint')} addLabel={t('nodes.punchAddPath')}
                  deleteTitle={t('app.delete')} testId="punch-signal" />
                <div className="punch-sub">{t('nodes.punchFamily')}</div>
                <div style={{ width: 150 }} data-testid="punch-family">
                  <Select
                    value={family}
                    onChange={(e) => setFamily(e.target.value === 'ipv4' || e.target.value === 'ipv6' ? e.target.value : '')}
                    options={[{ value: '', label: t('nodes.punchFamilyBoth') }, { value: 'ipv4', label: 'IPv4' }, { value: 'ipv6', label: 'IPv6' }]}
                  />
                </div>
                <div className="punch-sub">{t('gateways.portMap')}</div>
                <Toggle checked={portMap} onChange={(e) => setPortMap(e.target.checked)} aria-label={t('gateways.portMap')} data-testid="punch-port-map" />
                <div className="punch-sub">{t('nodes.punchBirthday')}</div>
                <Toggle checked={birthday} onChange={(e) => setBirthday(e.target.checked)} aria-label={t('nodes.punchBirthday')} data-testid="punch-birthday" />
                <Hint className="hint-gap">{t('gateways.punchHint')}</Hint>
              </div>
            ) : (
              <SortableList
                items={addrItems}
                onReorder={setAddrItems}
                removeLabel={t('app.delete')}
                onRemove={(item) => setAddrItems((prev) => prev.filter((it) => it.id !== item.id))}
                minItems={punchSet ? 0 : 1}
                addLabel={t('nodes.addAddress')}
                onAdd={() => setAddrItems((prev) => [...prev, blankAddr()])}
                renderItem={(item) => (
                  <>
                    <Input value={item.host} placeholder={t('nodes.host')}
                      onChange={(e) => setAddrItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, host: e.target.value } : it)))} />
                    <Input value={item.port} placeholder={t('gateways.port')} className="addr-port" inputMode="numeric"
                      onChange={(e) => setAddrItems((prev) => prev.map((it) => (it.id === item.id ? { ...it, port: e.target.value } : it)))} />
                  </>
                )}
              />
            )}
            {contact && <Hint className="hint-gap"><span data-testid="gateway-public-way">{t('punch.route')} · {t('settings.public')}</span></Hint>}
          </>
        </FormGroup>

        <FormGroup label={t('nodes.password')} required>
          <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} data-testid="gateway-password" />
        </FormGroup>

        <Collapsible title={t('nodes.advanced')} open={advanced} onToggle={setAdvanced} testId="gateway-advanced">
          {!punchSet && (
            <FormGroup label={t('gateways.obfs')}>
              <PasswordInput value={obfs} onChange={(e) => setObfs(e.target.value)} placeholder={t('gateways.obfsNone')} data-testid="gateway-obfs" />
            </FormGroup>
          )}
          <FormGrid>
            <FormGroup label={t('nodes.brutal')}>
              <div style={{ paddingTop: 6 }}>
                <Toggle
                  checked={brutal}
                  onChange={(e) => {
                    const on = e.target.checked;
                    setBrutal(on);
                    // rates no longer shown are not kept
                    if (!on) { setMaxTx(''); setMaxRx(''); }
                  }}
                  aria-label={t('nodes.brutal')}
                  data-testid="gateway-brutal"
                />
              </div>
            </FormGroup>
            {!(brutal && parseFloat(maxTx) > 0) && (
              <FormGroup label={t('nodes.bbrProfileUp')}>
                <Select
                  value={bbrProfile}
                  onChange={(e) => setBbrProfile(e.target.value as BBRProfile)}
                  options={[
                    { value: '', label: t('nodes.bbrDeviceDefault') },
                    { value: 'standard', label: t('nodes.bbrStandard') },
                    { value: 'conservative', label: t('nodes.bbrConservative') },
                    { value: 'aggressive', label: t('nodes.bbrAggressive') },
                  ]}
                  data-testid="gateway-bbr-profile"
                />
              </FormGroup>
            )}
          </FormGrid>
          {brutal && (
            <FormGrid>
              <FormGroup label={t('nodes.upload')}>
                <Input type="number" min={0} value={maxTx} onChange={(e) => setMaxTx(e.target.value)} placeholder="0" suffix="Mbps" data-testid="gateway-brutal-up" />
              </FormGroup>
              <FormGroup label={t('nodes.download')}>
                <Input type="number" min={0} value={maxRx} onChange={(e) => setMaxRx(e.target.value)} placeholder="0" suffix="Mbps" data-testid="gateway-brutal-down" />
              </FormGroup>
            </FormGrid>
          )}
          <FormGrid>
            <FormGroup label={t('nodes.sni')}>
              <Input value={sni} onChange={(e) => setSni(e.target.value)} placeholder="server.example.com" />
            </FormGroup>
            <FormGroup label={t('nodes.skipVerify')}>
              <div style={{ paddingTop: 6 }}>
                <Toggle checked={insecure} onChange={(e) => setInsecure(e.target.checked)} aria-label={t('nodes.skipVerify')} />
              </div>
            </FormGroup>
          </FormGrid>
          <FormGroup label={t('gateways.cert')}>
            <Input value={cert} onChange={(e) => setCert(e.target.value)} className="mono" spellCheck={false} data-testid="gateway-cert" />
          </FormGroup>
          <FormGroup label={t('nodes.caCert')}>
            <Textarea value={ca} onChange={(e) => setCa(e.target.value)} rows={3} monospace placeholder="-----BEGIN CERTIFICATE-----" />
          </FormGroup>
        </Collapsible>
      </div>
    </Modal>
  );
}
