// Input checks of the settings forms.

const V4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function isV6(s: string): boolean {
  if (!s.includes(':') || !/^[0-9a-fA-F:.]+$/.test(s)) return false;
  try {
    new URL(`http://[${s}]/`);
    return true;
  } catch {
    return false;
  }
}

const validPort = (p: string) => /^\d{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535;

/** A DNS server entry: IP or IP:port (IPv6 with a port as [IP]:port). */
export function validDNS(entry: string): boolean {
  const s = entry.trim();
  if (!s) return false;
  const br = /^\[([^\]]+)\](?::(\d+))?$/.exec(s);
  if (br) return isV6(br[1]) && (br[2] === undefined || validPort(br[2]));
  const colons = s.split(':').length - 1;
  if (colons === 0) return V4.test(s);
  if (colons === 1) {
    const [h, p] = s.split(':');
    return V4.test(h) && validPort(p);
  }
  return isV6(s);
}

const HOST = /^(?=.{1,253}$)([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z][a-zA-Z0-9-]{0,61}$/;

/** A remote DNS entry: as validDNS, or a host name with an optional port. */
export function validRemoteDNS(entry: string): boolean {
  const s = entry.trim();
  if (validDNS(s)) return true;
  const m = /^([^:\[\]]+)(?::(\d+))?$/.exec(s);
  return !!m && HOST.test(m[1]) && (m[2] === undefined || validPort(m[2]));
}

/** The resolvers the exit mode asks when none are set. */
export const REMOTE_DNS_DEFAULT = 'one.one.one.one, dns.google';

export const MTU_MIN = 1280;
export const MTU_MAX = 9000;
export const MTU_DEFAULT = 1400;

export function validMTU(v: string): boolean {
  if (v.trim() === '') return true; // empty = default
  const n = Number(v);
  return Number.isInteger(n) && n >= MTU_MIN && n <= MTU_MAX;
}
