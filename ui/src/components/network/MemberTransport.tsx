import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Hint, Input, Select } from '@hy2scale/ui';
import {
  getMemberCongestion, getMemberPathsOf, setMemberCongestion,
  type BBRProfile, type ClientMember, type ClientNetwork, type MemberCongestionMode, type MemberCongestionSetting,
} from '@/api';

const MAX_MBPS = 100_000;

/** One direction in the form: the rate as typed. */
interface Dir { mode: MemberCongestionMode; profile: BBRProfile; mbps: string }
interface Draft { send: Dir; receive: Dir }

const fromSetting = (s: MemberCongestionSetting): Dir => ({ mode: s.mode || '', profile: s.profile || '', mbps: s.mbps ? String(s.mbps) : '' });
const toSetting = (d: Dir): MemberCongestionSetting => (
  d.mode === 'bbr' ? { mode: 'bbr', profile: d.profile, mbps: 0 }
    : d.mode === 'brutal' ? { mode: 'brutal', profile: '', mbps: Number(d.mbps) }
      : { mode: '', profile: '', mbps: 0 });
const same = (a: Dir, b: Dir) => JSON.stringify(toSetting(a)) === JSON.stringify(toSetting(b));
const badRate = (d: Dir) => {
  if (d.mode !== 'brutal') return false;
  const v = Number(d.mbps);
  return !d.mbps.trim() || !Number.isInteger(v) || v < 1 || v > MAX_MBPS;
};

const congestionKey = (n: ClientNetwork, device: string) => ['member-cc', n.id, device];

/** The pair's setting, while shown. */
function useCongestion(n: ClientNetwork, device: string | null) {
  return useQuery({
    queryKey: congestionKey(n, device ?? ''), enabled: !!device, refetchInterval: device ? 3000 : false,
    queryFn: () => getMemberCongestion(n.id, device!),
  });
}

/** Members, profiles and send modes as the dialogs name them. */
function useNames(n: ClientNetwork) {
  const { t } = useTranslation();
  const profile = (p: string) => t(p === 'conservative' ? 'nodes.bbrConservative' : p === 'aggressive' ? 'nodes.bbrAggressive' : 'nodes.bbrStandard');
  const member = (dev: string) => {
    const m = n.members.find((x) => x.device === dev);
    return m?.name ? `@${m.name}` : dev.slice(0, 12);
  };
  // a setting: "默认", "BBR（跟随本机）", "BBR（温和）", "Brutal 20 Mbps"
  const setting = (s: MemberCongestionSetting, follow: string) => (
    s.mode === 'brutal' ? `${t('nodes.brutal')} ${s.mbps} Mbps`
      : s.mode === 'bbr' ? t('net.cc.bbrWith', { profile: s.profile ? profile(s.profile) : follow })
        : t('net.cc.default'));
  // how a connection sends now: "bbr", "bbr (conservative)", "brutal 20 Mbps"
  const mode = (text: string) => {
    const brutal = text.match(/^brutal\s+(\d+)\s*Mbps$/i);
    if (brutal) return `${t('nodes.brutal')} ${brutal[1]} Mbps`;
    const bbr = text.match(/^bbr(?:\s*\((\w+)\))?$/i);
    if (bbr) return bbr[1] && bbr[1] !== 'standard' ? t('net.cc.bbrWith', { profile: profile(bbr[1]) }) : 'BBR';
    return text;
  };
  return { profile, member, setting, mode };
}

/**
 * The transport to one member in its details: what is set each way and how
 * this device sends now, per live connection. Read only; the member's
 * settings dialog changes it.
 */
export function MemberTransportInfo({ n, device }: { n: ClientNetwork; device: string }) {
  const { t } = useTranslation();
  const names = useNames(n);
  const { data: view } = useCongestion(n, device);
  const { data: paths } = useQuery({
    queryKey: ['member-paths-of', n.id, device],
    queryFn: () => getMemberPathsOf(n.id, device),
  });
  if (!view) return <div className="text-muted mcc-empty">{t('net.live.loading')}</div>;
  const route = (id: string) => {
    if (id === 'direct') return t('net.direct');
    const cut = id.indexOf(':');
    const kind = cut < 0 ? id : id.slice(0, cut);
    const rest = cut < 0 ? '' : id.slice(cut + 1);
    let via = kind === 'member' ? names.member(rest) : rest;
    // a path's text ends at the member: what comes before it is the way
    const p = paths?.paths.find((x) => x.id === id);
    if (p?.path) via = p.path.replace(/\/@[^/]*$/, '') || via;
    return t('net.cc.via', { name: via });
  };
  const relay = (r?: string) => (r === 'terminate' ? t('net.cc.relayTerminate') : r === 'forward' ? t('net.cc.relayForward') : '');
  const active = [...new Set(view.active.map((a) => [
    a.route ? route(a.route) : '',
    names.mode(a.mode),
    relay(a.relay),
    a.hop ? t('net.cc.hop', { mode: names.mode(a.hop) }) : '',
  ].filter(Boolean).join(' · ')))];
  return (
    <div className="mcc-info" data-testid="member-cc-info">
      <div className="mcc-line"><span>{t('net.cc.upload')}</span><b>{names.setting(view.send, t('nodes.bbrDeviceDefault'))}</b></div>
      <div className="mcc-line"><span>{t('net.cc.download')}</span><b>{names.setting(view.receive, t('net.cc.followMember'))}</b></div>
      {active.length > 0 && (
        <div className="mcc-line" data-testid="member-cc-active"><span>{t('net.cc.now')}</span>
          <span className="mcc-now">{active.map((x) => <code key={x}>{x}</code>)}</span>
        </div>
      )}
    </div>
  );
}

export interface MemberTransportEditor {
  body: React.ReactNode;
  dirty: boolean;
  /** a Brutal rate out of range */
  invalid: boolean;
  save: () => Promise<void>;
  revert: () => void;
}

/**
 * How this device and a member send to each other on a direct route: upload
 * (this device → member) and download (member → this device), each default,
 * BBR (a profile) or Brutal (a rate). Either side may change it; the other
 * side receives it. The member's settings dialog shows it on its Transport tab.
 */
export function useMemberTransportEditor(n: ClientNetwork, m: ClientMember | null): MemberTransportEditor {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const names = useNames(n);
  const device = m?.device ?? null;
  const { data: view } = useCongestion(n, device);
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => { setDraft(null); }, [device]);

  const saved: Draft | null = view ? { send: fromSetting(view.send), receive: fromSetting(view.receive) } : null;
  const shown = draft ?? saved;
  const dirty = !!draft && !!saved && !(same(draft.send, saved.send) && same(draft.receive, saved.receive));
  const invalid = dirty && !!shown && (badRate(shown.send) || badRate(shown.receive));

  const edit = (dir: keyof Draft, patch: Partial<Dir>) => {
    if (!shown) return;
    setDraft({ ...shown, [dir]: { ...shown[dir], ...patch } });
  };
  /** Saves the setting; throws on a refusal. */
  const save = async () => {
    if (!device || !draft || !dirty || invalid) return;
    await setMemberCongestion(n.id, device, toSetting(draft.send), toSetting(draft.receive));
    await qc.invalidateQueries({ queryKey: congestionKey(n, device) });
    setDraft(null);
  };

  const profiles = (follow: string) => [
    { value: '', label: follow },
    { value: 'standard', label: t('nodes.bbrStandard') },
    { value: 'conservative', label: t('nodes.bbrConservative') },
    { value: 'aggressive', label: t('nodes.bbrAggressive') },
  ];
  const row = (dir: keyof Draft, label: string, follow: string) => {
    const d = shown![dir];
    return (
      <div className="mcc-row" data-testid={`member-cc-${dir}`}>
        <span className="mcc-dir">{label}</span>
        <Select className="mcc-mode" value={d.mode} testId={`member-cc-${dir}-mode`}
          onChange={(e) => edit(dir, { mode: e.target.value as MemberCongestionMode })}
          options={[
            { value: '', label: t('net.cc.default') },
            { value: 'bbr', label: 'BBR' },
            { value: 'brutal', label: t('nodes.brutal') },
          ]} />
        {d.mode === 'bbr' && (
          <Select className="mcc-value" value={d.profile} testId={`member-cc-${dir}-profile`}
            onChange={(e) => edit(dir, { profile: e.target.value as BBRProfile })} options={profiles(follow)} />
        )}
        {d.mode === 'brutal' && (
          <Input wrapClassName={badRate(d) ? 'mcc-value bad' : 'mcc-value'} type="number" min={1} max={MAX_MBPS} step={1} value={d.mbps}
            placeholder="0" suffix="Mbps" onChange={(e) => edit(dir, { mbps: e.target.value })} data-testid={`member-cc-${dir}-mbps`} />
        )}
      </div>
    );
  };

  const by = view && (view.updated_by === n.device ? t('net.thisDevice') : names.member(view.updated_by));
  const body = (
    <div className="mcc" data-testid="member-cc">
      {!shown ? <div className="text-muted mcc-empty">{t('net.live.loading')}</div> : (
        <div className="mcc-rows">
          {row('send', t('net.cc.upload'), t('nodes.bbrDeviceDefault'))}
          {row('receive', t('net.cc.download'), t('net.cc.followMember'))}
        </div>
      )}
      <Hint>{t('net.cc.note')}</Hint>
      {view && view.version > 0 && view.updated_at && (
        <div className="mcc-changed text-muted" data-testid="member-cc-changed">
          {t('net.cc.changed', { by, time: new Date(view.updated_at).toLocaleString() })}
        </div>
      )}
    </div>
  );

  return { body, dirty, invalid, save, revert: () => setDraft(null) };
}
