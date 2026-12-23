import type { TrafficSample } from '@/api';

export interface Point { t: number; tx: number; rx: number }
/** Seconds are kept this long; what is older, by the minute. */
const SECONDS_KEPT = 12 * 60 * 60;
const CAPACITY = SECONDS_KEPT + 1;
export const HISTORY_SECONDS = 7 * 24 * 60 * 60;

const point = (s: TrafficSample): Point => ({ t: s.t, tx: s.exit_up + s.direct_up, rx: s.exit_down + s.direct_down });
const minuteOf = (t: number) => t - (t % 60);

/** The main window keeps receiving status ticks even when the overview is
 * closed. One slot per second keeps writes constant-time and deduplicates
 * overlapping history fetched on reconnect. The daemon's minutes fill in
 * what this window has not seen. */
export class TrafficHistory {
  private slots: Point[] = [];
  /** finished minutes by their start, as averages */
  private minutes = new Map<number, Point>();
  private first = Infinity;
  private last = 0;

  add(t: number, tx: number, rx: number) {
    if (t < this.last - SECONDS_KEPT) return;
    if (this.last && minuteOf(t) > minuteOf(this.last)) this.closeMinute(minuteOf(this.last));
    this.first = Math.min(this.first, t);
    this.last = Math.max(this.last, t);
    this.slots[t % CAPACITY] = { t, tx, rx };
  }

  backfill(samples: TrafficSample[]) {
    for (const s of samples) {
      const p = point(s);
      this.add(p.t, p.tx, p.rx);
    }
  }

  /** The daemon's minutes, oldest first; the last one is still being filled. */
  backfillMinutes(samples: TrafficSample[]) {
    for (const s of samples.slice(0, -1)) {
      this.minutes.set(s.t, point(s));
      this.first = Math.min(this.first, s.t);
    }
  }

  private closeMinute(start: number) {
    const p = this.seconds(start, start + 59);
    if (p && !this.minutes.has(start)) this.minutes.set(start, p);
    for (const old of this.minutes.keys()) {
      if (old < start - HISTORY_SECONDS) this.minutes.delete(old);
    }
  }

  /** Averages include only observed seconds. A missing interval is a gap. */
  private seconds(from: number, to: number): Point | undefined {
    let tx = 0, rx = 0, count = 0, last = 0;
    for (let t = from; t <= to; t++) {
      const p = this.slots[t % CAPACITY];
      if (p?.t !== t) continue;
      tx += p.tx;
      rx += p.rx;
      count++;
      last = t;
    }
    if (count) return { t: last, tx: Math.round(tx / count), rx: Math.round(rx / count) };
  }

  /** The same over whole minutes. */
  private wholeMinutes(from: number, to: number): Point | undefined {
    let tx = 0, rx = 0, count = 0, last = 0;
    for (let m = minuteOf(from); m <= to; m += 60) {
      const p = this.minutes.get(m) ?? this.seconds(m, m + 59);
      if (!p) continue;
      tx += p.tx;
      rx += p.rx;
      count++;
      last = Math.min(m + 59, to);
    }
    if (count) return { t: last, tx: Math.round(tx / count), rx: Math.round(rx / count) };
  }

  private average(from: number, to: number, step: number): Point | undefined {
    if (step >= 60) return this.wholeMinutes(from, to);
    const p = this.seconds(from, to);
    if (p) return p;
    const minute = this.minutes.get(minuteOf(to));
    return minute && { ...minute, t: to };
  }

  read(range: number, refresh: number) {
    const end = this.last;
    const start = Math.min(end, Math.max(this.first, end - range));
    const rate = this.seconds(end - refresh + 1, end);
    // Bound the SVG size even with seven days of samples.
    const steps = [1, 5, 10, 20, 30, 60, 120, 180, 360, 600, 1800, 3600];
    const step = steps.find((n) => end - start <= n * 240) ?? 3600;
    const points: Point[] = [];
    // Align short buckets with the latest reading. Keep long buckets
    // anchored to the clock so that a refresh only extends the last one.
    const origin = refresh % step === 0 ? end + 1 : 0;
    for (let t = start; t <= end;) {
      const until = Math.min(end, t + step - 1 - ((t - origin) % step + step) % step);
      const p = this.average(t, until, step);
      if (p) points.push(p);
      t = until + 1;
    }
    return { points, rate, step };
  }
}
