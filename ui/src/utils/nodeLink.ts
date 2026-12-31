import { parseHy2Url, type ParsedHy2 } from './parseHy2Url';

/**
 * Node links. A hy2scale link carries what another hy2scale node needs to
 * connect to this one: every public address, the server password, TLS
 * options, and — when this node accepts punched connections — the nodes it
 * is connected to, through which an importer can signal a punch:
 *
 *   hy2scale://<base64url(JSON)>#<name>
 *
 * A node also makes access links for its users (v 2, kind "user"), with a
 * user's own password and, where the node can be met over public services,
 * the contact for that; such a link may have no address at all.
 *
 * Imports also take hysteria2:// / hy2:// links (single address, no punch).
 */

/** What a node is met with over public services (proto.PunchContact); kept as it is. */
export interface PunchContact {
  v: number;
  key: string;
  secret: string;
  cert?: string;
  relays?: string[];
}

export interface ScaleLink {
  v: 1 | 2;
  name: string;
  addrs: string[];
  password: string;
  sni?: string;
  insecure?: boolean;
  /** SHA-256 (hex) of the node's certificate, checked also when insecure. */
  cert?: string;
  contact?: PunchContact;
  /** Nodes this one is connected to and that may carry punch signalling. */
  punch?: { via: string[] };
}

export type ParsedLink =
  | { kind: 'hy2scale'; link: ScaleLink }
  | { kind: 'hy2'; hy2: ParsedHy2 };

const PREFIX = 'hy2scale://';

const b64url = (s: string) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const unb64url = (s: string) => {
  const b = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b + '='.repeat((4 - (b.length % 4)) % 4));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
};

/** A certificate's SHA-256 as written ("AB:CD:…" too) in lower-case hex; null when it is none. */
export function certHash(s: string): string | null {
  const hex = s.replace(/[:\s]/g, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function parseContact(c: any): PunchContact | undefined {
  if (!c || typeof c !== 'object' || c.v !== 1 || typeof c.key !== 'string' || typeof c.secret !== 'string') return undefined;
  const out: PunchContact = { v: 1, key: c.key, secret: c.secret };
  if (typeof c.cert === 'string') out.cert = c.cert;
  if (Array.isArray(c.relays)) out.relays = c.relays.filter((x: unknown): x is string => typeof x === 'string');
  return out;
}

export function buildScaleLink(l: Omit<ScaleLink, 'v'>): string {
  const body: ScaleLink = { v: 1, name: l.name, addrs: l.addrs, password: l.password };
  if (l.sni) body.sni = l.sni;
  if (l.insecure) body.insecure = true;
  if (l.cert) body.cert = l.cert;
  if (l.punch?.via.length) body.punch = { via: l.punch.via };
  return `${PREFIX}${b64url(JSON.stringify(body))}#${encodeURIComponent(l.name)}`;
}

function parseScaleLink(raw: string): ScaleLink | null {
  const body = raw.slice(PREFIX.length).split('#')[0].trim();
  if (!body) return null;
  let o: any;
  try { o = JSON.parse(unb64url(body)); } catch { return null; }
  if (!o || typeof o !== 'object' || !(o.v === 1 || (o.v === 2 && o.kind === 'user')) || typeof o.name !== 'string' || !o.name.trim()) return null;
  const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').map((x) => x.trim()) : []);
  const link: ScaleLink = { v: o.v, name: o.name.trim(), addrs: strs(o.addrs), password: typeof o.password === 'string' ? o.password : '' };
  if (typeof o.sni === 'string' && o.sni) link.sni = o.sni;
  if (o.insecure === true) link.insecure = true;
  if (typeof o.cert === 'string' && o.cert) {
    const cert = certHash(o.cert);
    if (!cert) return null; // never less checked than the link says
    link.cert = cert;
  }
  const contact = parseContact(o.contact);
  if (contact) link.contact = contact;
  const via = strs(o.punch?.via);
  if (via.length) link.punch = { via };
  if (!link.addrs.length && !link.punch && !link.contact) return null;
  return link;
}

/** A pasted link of either kind; null when it is neither. */
export function parseNodeLink(input: string): ParsedLink | null {
  const raw = (input || '').trim();
  if (!raw) return null;
  if (raw.toLowerCase().startsWith(PREFIX)) {
    const link = parseScaleLink(raw);
    return link ? { kind: 'hy2scale', link } : null;
  }
  const hy2 = parseHy2Url(raw);
  return hy2 ? { kind: 'hy2', hy2 } : null;
}

/** "host:port" with an IPv6 host bracketed. */
export function joinAddr(host: string, port: string): string {
  const h = host.replace(/^\[|\]$/g, '');
  return h.includes(':') ? `[${h}]:${port}` : `${h}:${port}`;
}

/**
 * Signalling paths from this node to `target` for a punch: through each of
 * the target's `via` nodes this node can reach (shortest first), and
 * directly when the target is reachable already. Paths are as a node
 * entry stores them (without this node's id).
 */
export function punchSignalPaths(target: string, via: string[], exitPaths: string[], selfId?: string, max = 4): string[] {
  const strip = (p: string) => (selfId && p.startsWith(selfId + '/') ? p.slice(selfId.length + 1) : p);
  const out: string[] = [];
  const byLen = exitPaths.map(strip).filter(Boolean).sort((a, b) => a.split('/').length - b.split('/').length);
  for (const p of byLen) {
    const hops = p.split('/');
    const last = hops[hops.length - 1];
    let sig = '';
    if (last === target && hops.length > 1) sig = p;
    else if (via.includes(last) && !hops.includes(target)) sig = `${p}/${target}`;
    if (sig && !out.includes(sig)) out.push(sig);
    if (out.length >= max) break;
  }
  return out;
}
