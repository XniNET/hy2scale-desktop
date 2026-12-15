import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import { Button, Input, PasswordInput, Progress, useConfirm } from '@hy2scale/ui';
import {
  getRemoteSession, pushBinary, remoteCall, remoteSignIn, remoteSignOut, RemoteError,
  type RemoteInfo, type RemoteSession,
} from '@/api/remote';
import { fmtBytes } from '@/hooks/useFormat';

const RESTART_WAIT = 180_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mmss = (s: number) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.max(0, s) % 60).padStart(2, '0')}`;

type Op =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'checked'; latest: string; available: boolean }
  | { kind: 'downloading'; progress: number }
  | { kind: 'pushing'; progress: number }
  | { kind: 'restarting' }
  | { kind: 'done'; from: string; to: string }
  | { kind: 'restarted' }
  | { kind: 'error'; message: string };

/**
 * The node's management, as hy2scale's remote dialog: the sign-in (its
 * trust in this device, else a password; kept by the app, it lasts while
 * in use), then its version and platform, its panel, a restart, and an
 * upgrade: downloaded by the node from GitHub, or a file of this device
 * (a release archive or a bare binary) pushed to it. Greyed out until
 * signed in.
 */
export default function ManageTab({ path, name, restricted, onOpenPanel }: {
  path: string; name: string; restricted: boolean; onOpenPanel: () => void;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  const [session, setSession] = useState<RemoteSession | null>(null);
  const [phase, setPhase] = useState<'checking' | 'out' | 'signing' | 'in'>('checking');
  const [user, setUser] = useState('admin');
  const [pass, setPass] = useState('');
  const [authError, setAuthError] = useState('');
  const [info, setInfo] = useState<RemoteInfo | null>(null);
  const [op, setOp] = useState<Op>({ kind: 'idle' });
  const [file, setFile] = useState<File | null>(null);
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  const fileRef = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => () => { alive.current = false; }, []);

  const signedIn = phase === 'in' && !!session?.via;
  const fail = (e: unknown) => setOp({ kind: 'error', message: String((e as Error).message || e) });

  const take = useCallback((s: RemoteSession | null) => {
    setSession(s);
    setPhase(s?.via ? 'in' : 'out');
  }, []);

  const loadInfo = useCallback(async () => {
    try {
      const r = await remoteCall<RemoteInfo>(path, 'system/arch');
      // a node that says nothing of itself (an old one): no figures
      if (r.status === 200 && alive.current) setInfo(r.data?.version ? r.data : null);
      else if (r.status === 401) take(null);
    } catch (e) {
      if (e instanceof RemoteError && e.status === 403) take(null);
    }
  }, [path, take]);

  // on opening: a live session, else the node's trust
  useEffect(() => {
    setPhase('checking'); setInfo(null); setOp({ kind: 'idle' }); setAuthError(''); setPass('');
    if (restricted) { setPhase('out'); return; }
    getRemoteSession(path, true).then(take).catch(() => take(null));
  }, [path, restricted, take]);
  useEffect(() => { if (signedIn) loadInfo(); }, [signedIn, loadInfo]);
  // the time left, and the session as the server has it (each use moves its end on)
  useEffect(() => {
    if (!signedIn) return;
    const tick = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    const poll = window.setInterval(() => getRemoteSession(path).then(take).catch(() => undefined), 15000);
    return () => { window.clearInterval(tick); window.clearInterval(poll); };
  }, [signedIn, path, take]);
  useEffect(() => { if (signedIn && session?.expires && now >= session.expires) take(null); }, [now]); // eslint-disable-line react-hooks/exhaustive-deps

  const signIn = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setPhase('signing');
    setAuthError('');
    try {
      take(await remoteSignIn(path, user, pass));
      setPass('');
    } catch (err) {
      setAuthError(err instanceof RemoteError && err.status === 401 ? t('pages.badCredentials') : String((err as Error).message || err));
      setPhase('out');
    }
  };
  const retryAuto = async () => {
    setPhase('checking');
    setAuthError('');
    const s = await getRemoteSession(path, true).catch(() => null);
    take(s);
    if (!s?.via) setAuthError(t('remote.autoFailed'));
  };
  const signOut = async () => {
    await remoteSignOut(path).catch(() => undefined);
    take(null);
    setInfo(null);
    setOp({ kind: 'idle' });
  };

  /** After a restart: back once the node answers again (the app signs in again by itself). */
  const awaitBack = async (from: string, upgraded: boolean) => {
    setOp({ kind: 'restarting' });
    const t0 = Date.now();
    await sleep(3000);
    while (Date.now() - t0 < RESTART_WAIT && alive.current) {
      try {
        const r = await remoteCall<RemoteInfo>(path, 'system/arch');
        if (r.status === 200) {
          setInfo(r.data);
          setOp(upgraded ? { kind: 'done', from, to: r.data.version } : { kind: 'restarted' });
          return;
        }
      } catch { /* not back yet */ }
      await sleep(2000);
    }
    if (alive.current) setOp({ kind: 'error', message: t('remote.restartTimeout') });
  };

  const restart = async () => {
    if (!info || !await confirm({ title: t('remote.restartTitle', { name }), message: t('remote.restartConfirm', { name }), confirmText: t('remote.restart'), danger: true })) return;
    try {
      const r = await remoteCall(path, 'system/restart');
      if (r.status !== 200) throw new Error(`HTTP ${r.status}`);
      await awaitBack(info.version, false);
    } catch (e) { fail(e); }
  };

  const check = async () => {
    setOp({ kind: 'checking' });
    try {
      const r = await remoteCall<{ latest?: string; update_available?: boolean; error?: string }>(path, 'upgrade/check');
      if (r.status !== 200) throw new Error(r.data?.error || `HTTP ${r.status}`);
      setOp({ kind: 'checked', latest: r.data.latest || '', available: !!r.data.update_available });
    } catch (e) { fail(e); }
  };
  const upgradeGithub = async (latest: string) => {
    if (!info || !await confirm({ title: t('remote.upgradeTitle', { name }), message: t('remote.githubConfirm', { from: info.version, to: latest }), confirmText: t('remote.upgrade') })) return;
    const from = info.version;
    setOp({ kind: 'downloading', progress: 0 });
    try {
      let r = await remoteCall<{ error?: string }>(path, 'upgrade/download');
      if (r.status !== 200) throw new Error(r.data?.error || `HTTP ${r.status}`);
      for (;;) {
        await sleep(1000);
        if (!alive.current) return;
        const s = await remoteCall<{ state?: string; progress?: number; error?: string }>(path, 'upgrade/status');
        if (s.status !== 200) throw new Error(`HTTP ${s.status}`);
        if (s.data.state === 'error') throw new Error(s.data.error || 'download failed');
        if (s.data.state === 'ready') break;
        setOp({ kind: 'downloading', progress: s.data.progress || 0 });
      }
      r = await remoteCall<{ error?: string }>(path, 'upgrade/apply');
      if (r.status !== 200) throw new Error(r.data?.error || `HTTP ${r.status}`);
      await awaitBack(from, true);
    } catch (e) { fail(e); }
  };

  const push = async () => {
    if (!file || !info || !await confirm({ title: t('remote.upgradeTitle', { name }), message: t('remote.pushConfirm', { file: file.name, name }), confirmText: t('remote.push') })) return;
    const from = info.version;
    const send = (allow: boolean) => pushBinary(path, file, allow, (p) => setOp({ kind: 'pushing', progress: p * 100 }));
    setOp({ kind: 'pushing', progress: 0 });
    try {
      let res = await send(false);
      if (!res.ok && res.unofficial) {
        setOp({ kind: 'idle' });
        if (!await confirm({ title: t('remote.unofficialTitle'), message: t('remote.unofficialConfirm', { name, reason: res.message }), confirmText: t('remote.installAnyway'), danger: true })) return;
        setOp({ kind: 'pushing', progress: 0 });
        res = await send(true);
      }
      if (!res.ok) throw new Error(res.message || `HTTP ${res.status}`);
      setFile(null);
      await awaitBack(from, true);
    } catch (e) { fail(e); }
  };

  const busy = ['checking', 'downloading', 'pushing', 'restarting'].includes(op.kind);
  const upgradable = !!info && (info.upgradable ?? info.in_docker);
  // a figure in the mono face, a word in the text's
  const row = (label: string, value: React.ReactNode, word = false) => (
    <div className="fd-meta-row"><span>{label}</span>{word ? <b className="rd-word">{value}</b> : <code>{value}</code>}</div>
  );

  const status = (() => {
    switch (op.kind) {
      case 'checking': return <div className="rd-muted">{t('remote.checking')}</div>;
      case 'downloading': return <div className="rd-progress"><span className="rd-muted">{t('remote.downloading', { pct: Math.round(op.progress) })}</span><Progress value={op.progress} /></div>;
      case 'pushing': return <div className="rd-progress"><span className="rd-muted">{t('remote.pushing', { pct: Math.round(op.progress) })}</span><Progress value={op.progress} /></div>;
      case 'restarting': return <div className="rd-muted">{t('remote.restarting')}</div>;
      case 'done': return <div className={op.to && op.to !== op.from ? 'rd-ok' : 'rd-warn'} data-testid="remote-done">
        {op.to && op.to !== op.from ? t('remote.upgraded', { from: op.from, to: op.to }) : t('remote.unchanged', { version: op.to || op.from })}</div>;
      case 'restarted': return <div className="rd-ok" data-testid="remote-done">{t('remote.restarted')}</div>;
      case 'error': return <div className="fd-error" data-testid="remote-op-error">{op.message}</div>;
      default: return null;
    }
  })();

  return (
    <div className="rd-manage" data-testid="remote-manage">
      <section className="fd-sec">
        <div className="fd-label">{t('remote.signIn')}</div>
        {restricted ? <div className="rd-muted">{t('nodes.manageRestricted')}</div>
          : phase === 'checking' ? <div className="rd-muted">{t('remote.connecting')}</div>
          : signedIn ? (
            <div className="rd-signed" data-testid="remote-signed-in">
              <span className="net-dot on" />
              <b>{t('remote.signedIn')}</b>
              <span className="rd-muted">{t(session!.via === 'trust' ? 'remote.viaTrust' : 'remote.viaPassword')}</span>
              {session!.expires && <span className="rd-muted" data-testid="remote-expiry">{t('remote.expiresIn', { time: mmss(session!.expires - now) })}</span>}
              <span className="spacer" />
              <Button size="sm" onClick={signOut} disabled={busy} data-testid="remote-signout">{t('remote.signOut')}</Button>
            </div>
          ) : (
            <form className="rd-signin" onSubmit={signIn} data-testid="remote-signin-form">
              <Input value={user} onChange={(e) => setUser(e.target.value)} aria-label={t('app.username')} placeholder={t('app.username')} autoComplete="off" />
              <PasswordInput value={pass} onChange={(e) => setPass(e.target.value)} aria-label={t('app.password')} placeholder={t('app.password')} autoFocus data-testid="remote-password" />
              <Button type="submit" variant="primary" loading={phase === 'signing'} disabled={!user || !pass} data-testid="remote-signin">{t('remote.signInAction')}</Button>
              <Button type="button" onClick={retryAuto}>{t('remote.retryAuto')}</Button>
              {authError && <div className="rd-auth-error">{authError}</div>}
            </form>
          )}
      </section>

      <div className={clsx('rd-locked', !signedIn && 'off')} aria-disabled={!signedIn}>
        <section className="fd-sec">
          <div className="fd-label">{t('remote.node')}</div>
          <div className="fd-meta" data-testid="remote-info">
            {row(t('nodes.detail.version'), info?.version || '—')}
            {row(t('remote.platform'), info?.os ? `${info.os}/${info.arch}` : '—')}
            {row(t('remote.deployment'), info ? t(info.in_docker ? 'remote.container' : 'remote.native') : '—', true)}
            {row(t('remote.origin'), info?.official === undefined ? '—' : t(info.official ? 'remote.official' : 'remote.selfBuilt'), true)}
          </div>
          <div className="rd-actions">
            <Button variant="primary" onClick={onOpenPanel} disabled={!signedIn} data-testid="remote-open-panel">{t('remote.openPanel')}</Button>
            <Button onClick={restart} disabled={!signedIn || busy || !info} data-testid="remote-restart">{t('remote.restart')}</Button>
          </div>
        </section>

        <section className="fd-sec">
          <div className="fd-label">{t('remote.upgrade')}</div>
          {info && !upgradable && <div className="rd-muted">{t('remote.notUpgradable')}</div>}
          <div className="rd-upg">
            <div className="rd-upg-item">
              <b>{t('remote.fromGithub')}</b>
              <span className="rd-muted">{op.kind === 'checked'
                ? (op.available ? t('remote.latestAvailable', { version: op.latest }) : t('remote.upToDate', { version: op.latest || info?.version || '' }))
                : t('remote.fromGithubHint')}</span>
              {op.kind === 'checked' && op.available ? (
                <Button size="sm" variant="primary" disabled={!signedIn || busy || !upgradable} onClick={() => upgradeGithub(op.latest)} data-testid="remote-github-upgrade">
                  {t('remote.upgradeTo', { version: op.latest })}</Button>
              ) : (
                <Button size="sm" disabled={!signedIn || busy || !upgradable} loading={op.kind === 'checking'} onClick={check} data-testid="remote-github-check">{t('remote.checkUpdate')}</Button>
              )}
            </div>
            <div className="rd-upg-item">
              <b>{t('remote.fromFile')}</b>
              <span className="rd-muted">{file ? `${file.name} · ${fmtBytes(file.size)}` : t('remote.fromFileHint')}</span>
              <div className="rd-actions">
                <input ref={fileRef} type="file" hidden onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} data-testid="remote-file" />
                <Button size="sm" disabled={!signedIn || busy || !upgradable} onClick={() => fileRef.current?.click()} data-testid="remote-choose">{t('remote.chooseFile')}</Button>
                {file && <Button size="sm" variant="primary" disabled={!signedIn || busy || !upgradable} onClick={push} data-testid="remote-push">{t('remote.push')}</Button>}
              </div>
            </div>
          </div>
          {status}
        </section>
      </div>
    </div>
  );
}
