import { buildScaleLink } from './nodeLink';

/**
 * Links that carry a node entry to another device. A node may be reached in
 * several ways: at each of its addresses, and by a punch signalled through a
 * node next to it. A hy2scale link holds any of them at once; a Hysteria 2
 * link, which other apps read too, holds one address.
 */

/** What a link is made of. */
export interface ShareSource {
  /** the node's own name: a punch's signalling path ends with it */
  name: string;
  addrs: string[];
  /** nodes the target is met through when punching */
  via: string[];
  password: string;
  sni?: string;
  insecure?: boolean;
  /** SHA-256 (hex) of the only certificate taken */
  cert?: string;
  /** Salamander password: only a Hysteria 2 link has a field for it */
  obfs?: string;
}

export type ShareFormat = 'hy2scale' | 'hysteria2';

/** The nodes next to the target on its signalling paths ("a/b/target" → "b"). */
export function viaOf(signal: string[] | undefined): string[] {
  const out: string[] = [];
  for (const path of signal ?? []) {
    const hops = path.split('/').filter(Boolean);
    const next = hops[hops.length - 2];
    if (next && !out.includes(next)) out.push(next);
  }
  return out;
}

/** The formats that can hold this entry, the fullest first. */
export function shareFormats(s: ShareSource): ShareFormat[] {
  const out: ShareFormat[] = [];
  if (!s.obfs && (s.addrs.length || s.via.length)) out.push('hy2scale');
  if (s.addrs.length) out.push('hysteria2');
  return out;
}

/** The hy2scale link with the chosen ways ('' when none is chosen). */
export function scaleLinkOf(s: ShareSource, addrs: string[], via: string[]): string {
  if (!addrs.length && !via.length) return '';
  return buildScaleLink({
    name: s.name, addrs, password: s.password, sni: s.sni, insecure: s.insecure, cert: s.cert,
    punch: via.length ? { via } : undefined,
  });
}

/**
 * hysteria2://password@host:port/?…#name for one address. A gateway hopping
 * over ports has them all in mport, with the first as the plain port for
 * apps that know no hopping.
 */
export function hy2LinkOf(s: ShareSource, addr: string): string {
  const at = addr.lastIndexOf(':');
  const bracket = addr.lastIndexOf(']');
  const host = at > bracket ? addr.slice(0, at) : addr;
  const ports = at > bracket ? addr.slice(at + 1) : '443';
  const first = ports.split(/[,-]/)[0];
  const q = new URLSearchParams();
  if (first !== ports) q.set('mport', ports);
  if (s.sni) q.set('sni', s.sni);
  if (s.insecure) q.set('insecure', '1');
  if (s.cert) q.set('pinSHA256', s.cert);
  if (s.obfs) { q.set('obfs', 'salamander'); q.set('obfs-password', s.obfs); }
  // a space as %20: not every app reads '+' as one
  const query = q.toString().replace(/\+/g, '%20');
  return `hysteria2://${encodeURIComponent(s.password)}@${host}:${first}/${query ? `?${query}` : ''}#${encodeURIComponent(s.name)}`;
}

/** The link as shown: a password in the clear is covered. */
export function coverPassword(link: string): string {
  return link.replace(/^(hysteria2:\/\/)[^@]*@/, '$1••••••@');
}
