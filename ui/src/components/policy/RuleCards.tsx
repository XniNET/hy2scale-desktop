import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { AnimatePresence, motion } from 'framer-motion';

export interface RuleCard {
  key: string;
  /** the rule group this card belongs to (the group's own card too): outlined while open */
  outline?: string;
  className?: string;
  title: ReactNode;
  fields: { key: string; label: ReactNode; value: ReactNode }[];
  end?: ReactNode;
  onClick?: (origin: { x: number; y: number }) => void;
  testId?: string;
}

// cards make way and come in with the same spring
const spring = { type: 'spring', stiffness: 420, damping: 36, mass: 0.8 } as const;

/**
 * Rule sets and groups as cards, the table view's card look. An open
 * group's sets follow its card in the flow (sliding in as the cards after
 * them make way); one dashed line goes round the group's cards, row by row
 * (a group can run on into the next rows).
 */
export function RuleCards({ cards, open }: { cards: RuleCard[]; open: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [paths, setPaths] = useState<{ id: string; d: string }[]>([]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // the cards' places in the grid (offsets: where they end up, whatever
    // the animation's transforms show meanwhile)
    const measure = () => {
      const gap = parseFloat(getComputedStyle(el).rowGap) || 12;
      // a little inside the gap: the outlines of two open groups next to each other stay apart
      const pad = gap / 2 - 1.5;
      const out: { id: string; d: string }[] = [];
      for (const id of open) {
        const rects = [...el.querySelectorAll<HTMLElement>(`[data-outline="${CSS.escape(id)}"]`)]
          .filter((c) => !c.dataset.leaving)
          .map((c) => ({ l: c.offsetLeft, r: c.offsetLeft + c.offsetWidth, t: c.offsetTop, b: c.offsetTop + c.offsetHeight }));
        if (!rects.length) continue;
        // rows: cards sharing a top
        const rows: { l: number; r: number; t: number; b: number }[] = [];
        for (const c of rects) {
          const row = rows.find((x) => Math.abs(x.t - c.t) < 2);
          if (row) { row.l = Math.min(row.l, c.l); row.r = Math.max(row.r, c.r); row.b = Math.max(row.b, c.b); } else rows.push({ ...c });
        }
        rows.sort((a, b) => a.t - b.t);
        const g = rows.map((x) => ({ l: x.l - pad, r: x.r + pad, t: x.t - pad, b: x.b + pad }));
        // one outline: down the right side row by row, back up the left
        const pts: [number, number][] = [[g[0].l, g[0].t], [g[0].r, g[0].t]];
        g.forEach((row, i) => {
          pts.push([row.r, row.b]);
          if (g[i + 1]) pts.push([g[i + 1].r, row.b]);
        });
        for (let i = g.length - 1; i >= 0; i--) {
          pts.push([g[i].l, g[i].b]);
          pts.push([g[i].l, g[i].t]);
          if (i > 0) pts.push([g[i - 1].l, g[i].t]);
        }
        out.push({ id, d: roundedPath(pts, 10) });
      }
      setPaths(out);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [cards, open]);

  return (
    <div className="hy-table-box cards">
      <div className="hy-cards rule-cards" ref={box}>
        <AnimatePresence initial={false} mode="popLayout">
          {cards.map((c) => (
            <motion.div key={c.key} layout="position" data-outline={c.outline} data-testid={c.testId}
              initial={{ opacity: 0, x: -14 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -14, transition: { duration: 0.12 } }}
              transition={spring}
              className={clsx('hy-row-card', c.onClick && 'hy-row-action', c.className)}
              onClick={(e) => {
                if ((e.target as HTMLElement).closest('button, a, input, [role=menu]') && e.target !== e.currentTarget) return;
                const r = e.currentTarget.getBoundingClientRect();
                c.onClick?.({ x: r.left + 24, y: r.top + 20 });
              }}>
              <div className="hy-row-card-head"><div className="hy-row-card-title">{c.title}</div></div>
              {c.fields.length > 0 && (
                <dl className="hy-row-card-fields">
                  {c.fields.map((f) => (
                    <div key={f.key} className="hy-row-card-field"><dt>{f.label}</dt><dd>{f.value}</dd></div>
                  ))}
                </dl>
              )}
              {c.end && <div className="hy-row-card-end">{c.end}</div>}
            </motion.div>
          ))}
        </AnimatePresence>
        {paths.length > 0 && (
          <svg className="rule-group-outline" aria-hidden="true">
            {paths.map((p) => <path key={p.id} d={p.d} />)}
          </svg>
        )}
      </div>
    </div>
  );
}

/** A closed polygon with its corners rounded (radius r, less where a side is short). */
function roundedPath(pts: [number, number][], r: number): string {
  // drop repeated points and points on a straight line
  const clean: [number, number][] = [];
  for (const p of pts) {
    const last = clean[clean.length - 1];
    if (!last || Math.abs(last[0] - p[0]) > 0.5 || Math.abs(last[1] - p[1]) > 0.5) clean.push(p);
  }
  // the loop's end back at its start
  while (clean.length > 1 && Math.abs(clean[0][0] - clean[clean.length - 1][0]) <= 0.5 && Math.abs(clean[0][1] - clean[clean.length - 1][1]) <= 0.5) clean.pop();
  const n = clean.length;
  const keep = clean.filter((p, i) => {
    const a = clean[(i - 1 + n) % n], b = clean[(i + 1) % n];
    return !((Math.abs(a[0] - p[0]) < 0.5 && Math.abs(b[0] - p[0]) < 0.5) || (Math.abs(a[1] - p[1]) < 0.5 && Math.abs(b[1] - p[1]) < 0.5));
  });
  const m = keep.length;
  if (m < 3) return '';
  let d = '';
  keep.forEach((p, i) => {
    const a = keep[(i - 1 + m) % m], b = keep[(i + 1) % m];
    const da = Math.hypot(p[0] - a[0], p[1] - a[1]), db = Math.hypot(b[0] - p[0], b[1] - p[1]);
    const k = Math.min(r, da / 2, db / 2);
    const s: [number, number] = [p[0] + (a[0] - p[0]) * (k / da), p[1] + (a[1] - p[1]) * (k / da)];
    const e: [number, number] = [p[0] + (b[0] - p[0]) * (k / db), p[1] + (b[1] - p[1]) * (k / db)];
    d += `${i === 0 ? 'M' : 'L'}${s[0].toFixed(1)},${s[1].toFixed(1)} Q${p[0].toFixed(1)},${p[1].toFixed(1)} ${e[0].toFixed(1)},${e[1].toFixed(1)} `;
  });
  return d + 'Z';
}
