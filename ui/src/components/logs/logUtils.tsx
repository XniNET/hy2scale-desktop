import type { ReactNode } from 'react';
import type { LogEntry } from '@/api';

export const pad = (n: number) => String(n).padStart(2, '0');
export const fmtTime = (ms: number) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
export const fmtDay = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
export const dayOf = (ms: number) => new Date(ms).toDateString();
export const stamp = (d = new Date()) =>
  `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;

/** A log line's time in ms. */
export const tsOf = (e: LogEntry): number => Date.parse(e.time) || 0;

/** The line as the daemon wrote it: "[source] message". */
export const lineText = (e: LogEntry): string => (e.source ? `[${e.source}] ${e.msg}` : e.msg);

/** Plain-text form of log lines, with date and time. */
export const toText = (list: LogEntry[]): string =>
  list.map((e) => `${fmtDay(tsOf(e))} ${fmtTime(tsOf(e))} ${lineText(e)}`).join('\n') + '\n';

export function highlight(text: string, q: string): ReactNode {
  if (!q) return text;
  const lower = text.toLowerCase();
  const out: ReactNode[] = [];
  let i = 0;
  for (;;) {
    const j = lower.indexOf(q, i);
    if (j < 0) break;
    if (j > i) out.push(text.slice(i, j));
    out.push(<mark key={j}>{text.slice(j, j + q.length)}</mark>);
    i = j + q.length;
  }
  out.push(text.slice(i));
  return out;
}
