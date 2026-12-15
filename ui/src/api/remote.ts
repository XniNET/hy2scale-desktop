// A node's remote dialog (components/remote): this device's sign-in to the
// node, kept by the app's server (internal/uiserver/remote.go), the node's
// API calls made with it and a binary pushed from a local file.

export interface RemoteSession {
  path: string;
  /** how it signed in; absent: not signed in */
  via?: 'trust' | 'password';
  /** unix seconds; moves on with every use */
  expires?: number;
}

/** The node's own version and platform (its GET /api/system/arch). */
export interface RemoteInfo {
  version: string;
  os: string;
  arch: string;
  in_docker?: boolean;
  upgradable?: boolean;
  official?: boolean;
}

export class RemoteError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
    throw new RemoteError(msg, r.status);
  }
  return r.status === 204 ? (undefined as T) : r.json();
}

const q = (path: string) => `path=${encodeURIComponent(path)}`;

/** The session with the node; auto: sign in by its trust when there is none. */
export const getRemoteSession = (path: string, auto = false) =>
  req<RemoteSession>('GET', `/remote/session?${q(path)}${auto ? '&auto=1' : ''}`);
export const remoteSignIn = (path: string, username: string, password: string) =>
  req<RemoteSession>('POST', `/remote/session?${q(path)}`, { username, password });
export const remoteSignOut = (path: string) => req<void>('DELETE', `/remote/session?${q(path)}`);

/** One of the node's API calls (the server's list); the node's status and answer. */
export async function remoteCall<T>(path: string, api: string): Promise<{ status: number; data: T }> {
  const r = await fetch(`/remote/call?${q(path)}&api=${encodeURIComponent(api)}`, { method: 'POST' });
  if (!r.ok) {
    let msg = `${r.status}`;
    try { msg = (await r.json()).error || msg; } catch { /* not JSON */ }
    throw new RemoteError(msg, r.status);
  }
  return { status: Number(r.headers.get('X-Node-Status') || 200), data: await r.json() };
}

export interface PushResult { ok: boolean; status: number; message: string; unofficial?: boolean }

/** Pushes a local file (a release archive or a bare binary) to the node; progress 0..1 as it uploads. */
export function pushBinary(path: string, file: File, allow: boolean, onProgress: (p: number) => void): Promise<PushResult> {
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/remote/push?${q(path)}${allow ? '&allow=1' : ''}`);
    x.setRequestHeader('Content-Type', 'application/octet-stream');
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total); };
    x.onload = () => {
      let body: { error?: string } & Partial<PushResult> = {};
      try { body = JSON.parse(x.responseText); } catch { /* not JSON */ }
      if (x.status !== 200) reject(new RemoteError(body.error || `${x.status}`, x.status));
      else resolve(body as PushResult);
    };
    x.onerror = () => reject(new RemoteError('network error', 0));
    x.send(file);
  });
}
