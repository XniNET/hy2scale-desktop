// Requests to the app's loopback server: /api/v1/* is the daemon's
// control API, /shell/* the app's native actions. The session cookie the
// server set when the window opened travels with every request.

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(url: string, method: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: 'same-origin', headers: {} };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
    (init.headers as Record<string, string>)['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text();
    let msg = text || `HTTP ${res.status}`;
    try {
      const j = JSON.parse(text);
      if (j && typeof j.error === 'string') msg = j.error;
    } catch { /* plain text */ }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') || '';
  return (ct.includes('application/json') ? res.json() : res.text()) as Promise<T>;
}

/** The daemon's API: path is relative to /v1 ("/status"). */
export const daemon = {
  get: <T>(path: string) => request<T>(`/api/v1${path}`, 'GET'),
  post: <T>(path: string, body?: unknown) => request<T>(`/api/v1${path}`, 'POST', body),
  put: <T>(path: string, body?: unknown) => request<T>(`/api/v1${path}`, 'PUT', body),
  del: <T>(path: string) => request<T>(`/api/v1${path}`, 'DELETE'),
  patch: <T>(path: string, body?: unknown) => request<T>(`/api/v1${path}`, 'PATCH', body),
  /** POSTs a file as the raw body, reporting progress (0..1). */
  upload: <T>(path: string, file: Blob, onProgress?: (p: number) => void) => new Promise<T>((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open('POST', `/api/v1${path}`);
    x.withCredentials = true;
    x.upload.onprogress = (e) => { if (e.lengthComputable) onProgress?.(e.loaded / e.total); };
    x.onerror = () => reject(new ApiError(0, 'upload failed'));
    x.onload = () => {
      let body: unknown = x.responseText;
      try { body = JSON.parse(x.responseText); } catch { /* text */ }
      if (x.status >= 200 && x.status < 300) resolve(body as T);
      else reject(new ApiError(x.status, (body as { error?: string })?.error || x.responseText || `HTTP ${x.status}`));
    };
    x.send(file);
  }),
};

/** The app's native actions. */
export const shell = {
  info: <T>() => request<T>('/shell/info', 'GET'),
  act: <T = unknown>(action: string, args?: unknown) => request<T>(`/shell/${action}`, 'POST', args ?? null),
};

/** An error that means the daemon cannot be reached (not installed, not running). */
export const isDaemonDown = (e: unknown) => e instanceof ApiError && e.status === 502;
