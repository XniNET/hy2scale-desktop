import type { LogEntry } from '@/api';

/**
 * The log lines shown, as the daemon numbers them. A daemon's numbers start
 * from 1 when it starts, so another daemon (an update, a restart) begins a
 * log of its own: what the old one wrote is dropped, and none of the new
 * one's lines is taken for one already seen.
 */
export class LogFeed {
  lines: LogEntry[] = [];
  /** the highest number taken from the daemon in use */
  last = 0;
  private started = '';

  constructor(private max: number) {}

  /** The daemon in use reports when it started; true when it is another one. */
  daemon(started: string | undefined): boolean {
    if (!started) return false;
    const other = this.started !== '' && started !== this.started;
    this.started = started;
    if (other) {
      this.lines = [];
      this.last = 0;
    }
    return other;
  }

  /** Takes the lines not taken yet; false when there were none. */
  add(entries: LogEntry[]): boolean {
    const fresh = entries.filter((e) => e.seq > this.last);
    if (!fresh.length) return false;
    this.last = fresh[fresh.length - 1].seq;
    this.lines = trim(this.lines.concat(fresh), this.max);
    return true;
  }

  clear() {
    this.lines = [];
  }
}

/**
 * At most max lines, as the daemon keeps them: the oldest lines of the
 * source with the most go first, so a flood takes only its own place.
 */
function trim(lines: LogEntry[], max: number): LogEntry[] {
  if (lines.length <= max) return lines;
  const counts = new Map<string, number>();
  for (const e of lines) counts.set(e.source ?? '', (counts.get(e.source ?? '') ?? 0) + 1);
  const drop = new Map<string, number>();
  for (let over = lines.length - max; over > 0; over--) {
    const [source, n] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
    counts.set(source, n - 1);
    drop.set(source, (drop.get(source) ?? 0) + 1);
  }
  return lines.filter((e) => {
    const n = drop.get(e.source ?? '') ?? 0;
    if (n) drop.set(e.source ?? '', n - 1);
    return !n;
  });
}
