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

/** A line of the list: a log line, or `count` of them saying the same at the same time. */
export interface LogRow extends LogEntry { count: number }

const MERGE_MS = 2000;

/**
 * Lines that repeat within two seconds as one row with a count. Every
 * connection logs its own change of path ("1a2b: quality A → B (...)"):
 * when a path goes, dozens say the same, told apart only by the id.
 */
export function mergeRepeats(list: LogEntry[]): LogRow[] {
  const out: LogRow[] = [];
  const open = new Map<string, { row: LogRow; at: number }>();
  for (const e of list) {
    const msg = e.source === 'msess' ? e.msg.replace(/^[^\s:]+: /, '').replace(', joining)', ')') : e.msg;
    const key = `${e.source}\n${e.level}\n${msg}`;
    const at = tsOf(e);
    const cur = open.get(key);
    if (cur && at - cur.at <= MERGE_MS) { cur.row.count++; cur.row.msg = msg; continue; }
    const row = { ...e, count: 1 };
    out.push(row);
    open.set(key, { row, at });
  }
  return out;
}

/** Plain-text form of log lines, with date and time. */
export const toText = (list: LogEntry[]): string =>
  list.map((e) => `${fmtDay(tsOf(e))} ${fmtTime(tsOf(e))} ${lineText(e)}${(e as LogRow).count > 1 ? ` ×${(e as LogRow).count}` : ''}`).join('\n') + '\n';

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
