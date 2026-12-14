import i18n from '@/i18n';

/** Seconds → "3d 4h", "5h 12m", "4m 10s", "12s". */
export function fmtDur(sec: number): string {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${s}s`;
  return `${s}s`;
}

/** How long ago an ISO time was, as a duration ("5m 3s"). */
export function fmtSince(iso?: string): string {
  if (!iso) return '—';
  const t = Date.parse(iso);
  if (!Number.isFinite(t) || t <= 0) return '—';
  return fmtDur((Date.now() - t) / 1000);
}

/** Date with year and time to the minute, in the UI language (24 h). */
export function fmtDateTime(iso: string): string {
  return new Date(iso).toLocaleString(i18n.language, { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

/** Clock time in the UI language (24 h). */
export function fmtClock(iso: string, withDate = false): string {
  const d = new Date(iso);
  return d.toLocaleString(i18n.language, withDate
    ? { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }
    : { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}
