import type { TrafficSample } from '@/api';

export interface Point { t: number; tx: number; rx: number }
export const HISTORY_SECONDS = 12 * 60 * 60;
const CAPACITY = HISTORY_SECONDS + 1;

/** The main window keeps receiving status ticks even when the overview is
 * closed. One slot per second keeps writes constant-time and deduplicates
 * overlapping history fetched on reconnect. */
export class TrafficHistory {
  private slots: Point[] = [];
  private first = Infinity;
  private last = 0;

  add(t: number, tx: number, rx: number) {
    if (t < this.last - HISTORY_SECONDS) return;
    this.first = Math.min(this.first, t);
    this.last = Math.max(this.last, t);
    this.slots[t % CAPACITY] = { t, tx, rx };
  }

  backfill(samples: TrafficSample[]) {
    for (const s of samples) this.add(s.t, s.exit_up + s.direct_up, s.exit_down + s.direct_down);
  }

  /** Averages include only observed seconds. A missing interval is a gap. */
  private average(from: number, to: number): Point | undefined {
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

  read(range: number, refresh: number) {
    const end = this.last;
    const start = Math.min(end, Math.max(this.first, end - range));
    const rate = this.average(end - refresh + 1, end);
    // Bound the SVG size even with twelve hours of one-second samples.
    const steps = [1, 5, 10, 20, 30, 60, 120, 180];
    const step = steps.find((n) => end - start <= n * 240) ?? 180;
    const points: Point[] = [];
    // Align short buckets with the latest reading. Keep long buckets
    // anchored to the clock so that a refresh only extends the last one.
    const origin = refresh % step === 0 ? end + 1 : 0;
    for (let t = start; t <= end;) {
      const until = Math.min(end, t + step - 1 - ((t - origin) % step + step) % step);
      const p = this.average(t, until);
      if (p) points.push(p);
      t = until + 1;
    }
    return { points, rate, step };
  }
}
