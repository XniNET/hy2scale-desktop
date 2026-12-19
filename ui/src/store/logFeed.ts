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
    const lines = this.lines.concat(fresh);
    this.lines = lines.length > this.max ? lines.slice(lines.length - this.max) : lines;
    return true;
  }

  clear() {
    this.lines = [];
  }
}
