import {
  useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent, type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import clsx from 'clsx';
import {
  useToast, readStored, writeStored,
  IconCopy, IconMaximize2, IconChevronLeft, IconChevronRight, IconScan, IconZoomIn, IconZoomOut,
} from '@hy2scale/ui';
import { fmtRate } from '@/hooks/useFormat';
import { usePanZoom, type View } from '@/hooks/usePanZoom';
import { copyToClipboard } from '@/utils/clipboard';
import { latencyTier, pathLatencyClass } from '@/utils/latency';
import {
  buildGraph, findPaths, fmtLatency, isTransit, nodeRadiusFor, R_HUB_INNER, R_HUB_OUTER, R_SINGLE,
  type GraphEdge, type GraphNode, type GraphPath, type Pos,
} from '@/components/topo/graphModel';
import {
  presetLayout, graphSignature, routeEdges, placeLabels, pointAt, contentBounds, type PresetId, type EdgeGeom,
} from '@/components/topo/layouts';
import LayoutMenu, { LAYOUTS } from '@/components/topo/LayoutMenu';
import { SELF_KEY, type NodeEntry } from './model';

/*
 * The Nodes topology: hy2scale's NodesGraphView in reduced form — automatic
 * layouts only (no custom canvases, no map), this device at the root and
 * the gateways as its children. Dots, edges, labels, flow chevrons, the
 * route draw and the path panel are hy2scale's, colours included.
 */

interface Props {
  /** This device's entry first, then the gateways. */
  topology: NodeEntry[];
  selfName?: string;
  /** Details: `qpath` is the list-view row key (SELF_KEY for this device). */
  onOpenDetails?: (qpath: string, anchor?: { x: number; y: number }) => void;
  selectedQPath?: string | null;
  /** Every selected row key when several are (marked, no route shown). */
  selectedQPaths?: string[];
  onSelectQPath?: (qpath: string | null) => void;
  /** Whether every hop down to a row key is up. */
  isReachableAt: (qpath: string) => boolean;
  /** Page actions at the top-right. */
  actions?: ReactNode;
  /** Shown over the canvas (no gateway connected). */
  empty?: ReactNode;
}

const TOP_RESERVE = 48;
const FIT_PAD = 40;
const CLAMP_VISIBLE = 60;
const MORPH_MS = 360;
const REF_MBPS_1000 = 125_000_000;
const PATH_TOTAL_MS = 260;
const CHEV_HALF_LEN = 3;
const CHEV_HALF_WID = 2.4;
const CHEV_SPACING = 18;
const NODE_PADDING = 8;

const LAYOUT_STORE = 'hy2.topo.layout';
const ALT_STORE = 'hy2.topo.altPaths';
const EDGE_MAX_STORE = 'hy2.edgeMax';

/** Pushes `pos` out of any rendered dot it overlaps. */
function resolveOverlap(key: string, pos: Pos, others: Record<string, Pos>, nodes: Map<string, GraphNode>): Pos {
  let { x, y } = pos;
  const rSelf = nodeRadiusFor(nodes.get(key));
  for (let iter = 0; iter < 8; iter++) {
    let moved = false;
    for (const k in others) {
      if (k === key || !nodes.has(k)) continue;
      const o = others[k];
      const minDist = rSelf + nodeRadiusFor(nodes.get(k)) + NODE_PADDING;
      let dx = x - o.x, dy = y - o.y;
      let dist = Math.hypot(dx, dy);
      if (dist < 0.001) {
        const ang = ((key.charCodeAt(0) * 37 + key.length * 11) % 360) * (Math.PI / 180);
        dx = Math.cos(ang); dy = Math.sin(ang); dist = 1;
      }
      if (dist < minDist) {
        const push = minDist - dist + 0.1;
        x += (dx / dist) * push; y += (dy / dist) * push;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return { x, y };
}

const storedLayout = (): PresetId => {
  const v = readStored(LAYOUT_STORE);
  return LAYOUTS.includes(v as PresetId) ? (v as PresetId) : 'layered';
};

export default function NodesGraphView({
  topology, selfName, onOpenDetails, selectedQPath, selectedQPaths, onSelectQPath, isReachableAt, actions, empty,
}: Props) {
  const { t } = useTranslation();
  const toast = useToast();
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const selfId = SELF_KEY;

  const { nodes, edges } = useMemo(() => buildGraph(topology, selfId, selfName), [topology, selfId, selfName]);
  const graph = useMemo(() => ({ nodes, edges }), [nodes, edges]);
  const sig = useMemo(() => graphSignature(graph), [graph]);
  /** The node set alone: auto layouts follow it, not edge changes. */
  const nodeSet = useMemo(() => [...nodes.keys()].sort().join('|'), [nodes]);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  // ---------------------------------------------------------------- edge peaks
  // Per-edge running max: sizes the stroke and normalises the flow speed.
  const maxByEdgeRef = useRef<Map<string, number>>((() => {
    try {
      const raw = readStored(EDGE_MAX_STORE);
      return raw ? new Map(Object.entries(JSON.parse(raw) as Record<string, number>)) : new Map();
    } catch { return new Map(); }
  })());
  const edgeMaxSaveTimer = useRef<number | null>(null);
  useMemo(() => {
    let dirty = false;
    edges.forEach((e) => {
      const peak = Math.max(e.txRate, e.rxRate);
      if (peak > (maxByEdgeRef.current.get(e.key) || 0)) { maxByEdgeRef.current.set(e.key, peak); dirty = true; }
    });
    if (dirty) {
      if (edgeMaxSaveTimer.current) window.clearTimeout(edgeMaxSaveTimer.current);
      edgeMaxSaveTimer.current = window.setTimeout(() => {
        const obj: Record<string, number> = {};
        maxByEdgeRef.current.forEach((v, k) => { obj[k] = v; });
        writeStored(EDGE_MAX_STORE, JSON.stringify(obj));
      }, 1000);
    }
  }, [edges]);

  // ---------------------------------------------------------------- layout
  const [presetId, setPresetId] = useState<PresetId>(storedLayout);
  const selectLayout = (id: PresetId) => { writeStored(LAYOUT_STORE, id); setPresetId(id); };

  // Layouts stay put while the view is open: edges coming and going (or
  // flapping) never move a dot. A layout is computed again only when a node
  // appears that it has never placed; a known node coming back takes its
  // old spot (or one next to a neighbour if it had none).
  const frozenRef = useRef(new Map<PresetId, { pos: Record<string, Pos>; known: Set<string>; keys: string; out: Record<string, Pos> }>());
  const layoutFor = useCallback((id: PresetId): Record<string, Pos> => {
    const g = graphRef.current;
    const keys = [...g.nodes.keys()];
    let f = frozenRef.current.get(id);
    if (!f || keys.some((k) => !f!.known.has(k))) {
      const pos = presetLayout(id, g);
      f = { pos: { ...pos }, known: new Set([...(f?.known || []), ...keys]), keys: '', out: {} };
      frozenRef.current.set(id, f);
    }
    if (f.keys === nodeSet) return f.out;
    const out: Record<string, Pos> = {};
    for (const k of keys) if (f.pos[k]) out[k] = f.pos[k];
    for (const k of keys) {
      if (out[k]) continue;
      let near: Pos | undefined;
      for (const e of g.edges.values()) {
        const o = e.from === k ? e.to : e.to === k ? e.from : '';
        if (o && out[o]) { near = { x: out[o].x + 60, y: out[o].y + 60 }; break; }
      }
      out[k] = resolveOverlap(k, near || { x: 0, y: 0 }, out, g.nodes);
      f.pos[k] = out[k];
    }
    f.keys = nodeSet;
    f.out = out;
    return out;
  }, [nodeSet]);
  const targetPos = useMemo(() => layoutFor(presetId), [layoutFor, presetId]);

  // ---------------------------------------------------------------- view
  const [size, setSize] = useState({ w: 0, h: 0 });
  const sizeRef = useRef(size);
  sizeRef.current = size;
  const userMoved = useRef(false);
  const positionsRef = useRef<Record<string, Pos>>({});
  const clampView = useCallback((v: View): View => {
    const el = wrapRef.current;
    if (!el) return v;
    const r = el.getBoundingClientRect();
    const b = contentBounds(positionsRef.current);
    if (!b || r.width <= 0 || r.height <= 0) return v;
    const minX = b.minX - R_HUB_OUTER, maxX = b.maxX + R_HUB_OUTER, minY = b.minY - R_HUB_OUTER, maxY = b.maxY + R_HUB_OUTER;
    const x = Math.min(r.width - CLAMP_VISIBLE - minX * v.k, Math.max(CLAMP_VISIBLE - maxX * v.k, v.x));
    const y = Math.min(r.height - CLAMP_VISIBLE - minY * v.k, Math.max(CLAMP_VISIBLE - maxY * v.k, v.y));
    return { ...v, x, y };
  }, []);

  const { view, viewRef, setView, animateTo, zoomBy, consumeClick, clampK } = usePanZoom({
    ref: wrapRef,
    minK: 0.2,
    maxK: 3,
    initial: { x: 400, y: 80, k: 1 },
    isOverlay: (el) => !!el.closest('[data-overlay]'),
    clamp: clampView,
    onUserMove: () => { userMoved.current = true; },
  });

  // Layout switch: dots glide from where they were to the new layout.
  const [morph, setMorph] = useState<{ from: Record<string, Pos>; p: number } | null>(null);
  const shownRef = useRef<Record<string, Pos>>({});
  const positions = useMemo<Record<string, Pos>>(() => {
    if (!morph) return targetPos;
    const e = 1 - Math.pow(1 - morph.p, 3);
    const m: Record<string, Pos> = {};
    for (const k in targetPos) {
      const a = morph.from[k], b = targetPos[k];
      m[k] = a ? { x: a.x + (b.x - a.x) * e, y: a.y + (b.y - a.y) * e } : b;
    }
    return m;
  }, [morph, targetPos]);
  positionsRef.current = positions;
  useEffect(() => { shownRef.current = positions; }, [positions]);

  // Routing and label placement depend on the graph's shape only, so they
  // are keyed on `sig`, not on every tree update.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const geoms = useMemo(() => routeEdges(graphRef.current, positions, { avoid: true }), [sig, positions]);
  const geomsRef = useRef(geoms);
  geomsRef.current = geoms;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const labelSpots = useMemo(() => placeLabels(graphRef.current, positions, geoms, {}), [sig, positions, geoms]);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitFor = useCallback((pos: Record<string, Pos>, bends: Pos[] = []): View | null => {
    if (!size.w || !size.h) return null;
    const b = contentBounds(pos);
    if (!b) return null;
    for (const p of bends) { b.minX = Math.min(b.minX, p.x); b.maxX = Math.max(b.maxX, p.x); b.minY = Math.min(b.minY, p.y); b.maxY = Math.max(b.maxY, p.y); }
    const minX = b.minX - R_HUB_OUTER - FIT_PAD, maxX = b.maxX + R_HUB_OUTER + FIT_PAD;
    const minY = b.minY - R_HUB_OUTER - FIT_PAD / 2, maxY = b.maxY + R_HUB_OUTER + FIT_PAD;
    const availH = Math.max(40, size.h - TOP_RESERVE);
    const k = clampK(Math.min(size.w / (maxX - minX), availH / (maxY - minY), 1.2));
    return { k, x: size.w / 2 - ((minX + maxX) / 2) * k, y: TOP_RESERVE + availH / 2 - ((minY + maxY) / 2) * k };
  }, [size.w, size.h, clampK]);
  const bendsOf = (gs: Map<string, EdgeGeom>) => { const out: Pos[] = []; gs.forEach((g) => out.push(...g.bends)); return out; };

  // Stay fitted until the user pans or zooms.
  useLayoutEffect(() => {
    if (userMoved.current || morph) return;
    const v = fitFor(targetPos, bendsOf(geomsRef.current));
    if (v) setView(v);
    // targetPos is read on purpose only when the node set or size changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodeSet, size.w, size.h, fitFor, setView, morph]);

  const fitView = () => {
    userMoved.current = false;
    const v = fitFor(positionsRef.current, bendsOf(geomsRef.current));
    if (v) animateTo(v);
  };

  // Layout switch → morph + animated fit to the new layout.
  const prevLayoutRef = useRef<PresetId | null>(null);
  useLayoutEffect(() => {
    const prev = prevLayoutRef.current;
    prevLayoutRef.current = presetId;
    if (!prev || prev === presetId) return;
    const from = shownRef.current;
    const target = layoutFor(presetId);
    const bends = bendsOf(routeEdges(graphRef.current, target, { avoid: true }));
    userMoved.current = false;
    if (Object.keys(from).length) {
      const t0 = performance.now();
      setMorph({ from, p: 0 });
      const step = (now: number) => {
        const p = Math.min(1, (now - t0) / MORPH_MS);
        setMorph(p < 1 ? { from, p } : null);
        if (p < 1) requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    const v = fitFor(target, bends);
    if (v) animateTo(v, MORPH_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetId]);

  // ---------------------------------------------------------------- selection
  const [currentQPath, setCurrentQPath] = useState<string | null>(selectedQPath ?? null);
  const prevSelectedPropRef = useRef<string | null>(selectedQPath ?? null);
  useEffect(() => {
    const next = selectedQPath ?? null;
    if (next !== prevSelectedPropRef.current) {
      prevSelectedPropRef.current = next;
      setCurrentQPath(next);
    }
  }, [selectedQPath]);

  const selectedKey = useMemo(() => {
    if (!currentQPath) return null;
    const segs = currentQPath.split('/');
    return segs[segs.length - 1];
  }, [currentQPath]);
  // several rows selected: their nodes marked, no route drawn
  const multiKeys = useMemo(() => new Set((selectedQPaths && selectedQPaths.length > 1 ? selectedQPaths : [])
    .map((q) => q.split('/').pop() || '')), [selectedQPaths]);
  const selectedPaths = useMemo<GraphPath[]>(() => (selectedKey ? findPaths(topology, selectedKey, selfId, selfName) : []), [selectedKey, topology, selfId, selfName]);
  const pathIdx = useMemo(() => {
    if (!currentQPath || selectedPaths.length === 0) return 0;
    const i = selectedPaths.findIndex((p) => p.segs.join('/') === currentQPath);
    return i >= 0 ? i : 0;
  }, [currentQPath, selectedPaths]);
  const curPath = selectedPaths[pathIdx] || null;

  /** Direction-aware edge for hop i of a route. */
  const edgeKeyFor = useCallback((p: GraphPath, i: number): string | null => {
    const a = p.keys[i], b = p.keys[i + 1];
    const cands = [`${a}→${b}`, `${b}→${a}`, `?${a < b ? a : b}|${a < b ? b : a}`];
    for (const c of cands) if (edges.has(c)) return c;
    return null;
  }, [edges]);

  const activePathOrder = useMemo(() => {
    const m = new Map<string, number>();
    if (!curPath) return m;
    for (let i = 0; i < curPath.keys.length - 1; i++) { const k = edgeKeyFor(curPath, i); if (k) m.set(k, i); }
    return m;
  }, [curPath, edgeKeyFor]);

  const [showAlt, setShowAlt] = useState(() => readStored(ALT_STORE) === '1');
  const altEdges = useMemo(() => {
    const s = new Set<string>();
    if (!showAlt || selectedPaths.length < 2) return s;
    selectedPaths.forEach((p, j) => {
      if (j === pathIdx) return;
      for (let i = 0; i < p.keys.length - 1; i++) { const k = edgeKeyFor(p, i); if (k && !activePathOrder.has(k)) s.add(k); }
    });
    return s;
  }, [showAlt, selectedPaths, pathIdx, edgeKeyFor, activePathOrder]);

  // One continuous sweep from self to the target at constant speed.
  const pathEdgeSchedule = useMemo(() => {
    const map = new Map<string, { delayMs: number; durationMs: number }>();
    if (!curPath) return map;
    const segs: Array<{ key: string; len: number }> = [];
    for (let i = 0; i < curPath.keys.length - 1; i++) {
      const key = edgeKeyFor(curPath, i);
      const g = key ? geoms.get(key) : undefined;
      if (key && g) segs.push({ key, len: g.len });
    }
    const total = segs.reduce((a, s) => a + s.len, 0) || 1;
    let cum = 0;
    for (const s of segs) {
      map.set(s.key, { delayMs: (cum / total) * PATH_TOTAL_MS, durationMs: Math.max(60, (s.len / total) * PATH_TOTAL_MS) });
      cum += s.len;
    }
    return map;
  }, [curPath, edgeKeyFor, geoms]);

  const selectPath = useCallback((p: GraphPath) => {
    const q = p.segs.join('/');
    setCurrentQPath(q);
    onSelectQPath?.(q);
  }, [onSelectQPath]);

  const handleNodeClick = useCallback((key: string) => {
    const ps = findPaths(topology, key, selfId, selfName);
    if (ps.length === 0) return;
    if (selectedKey === key) {
      selectPath(ps[(pathIdx + 1) % ps.length]);
      return;
    }
    // Clicking deeper into the selected route keeps extending it.
    let chosen = ps[0];
    if (currentQPath) {
      const prevSegs = currentQPath.split('/');
      const ext = ps.find((p) => p.segs.length > prevSegs.length && prevSegs.every((s, i) => p.segs[i] === s));
      if (ext) chosen = ext;
    }
    selectPath(chosen);
  }, [topology, selfId, selfName, selectedKey, pathIdx, currentQPath, selectPath]);

  // Portalled dialogs bubble React events through this tree: only clicks
  // that really land on the canvas count.
  const onCanvas = (e: ReactMouseEvent) => !!wrapRef.current?.contains(e.target as Node) && !(e.target as Element).closest('[data-overlay]');
  const onCanvasClick = (e: ReactMouseEvent) => {
    if (consumeClick() || !onCanvas(e)) return;
    const nd = (e.target as Element).closest('[data-node-key]');
    if (nd) {
      if (e.detail > 1) return;
      handleNodeClick(nd.getAttribute('data-node-key') || '');
      return;
    }
    if (currentQPath || multiKeys.size) { setCurrentQPath(null); onSelectQPath?.(null); }
  };

  // Dark Reader rewrites SVG stroke colours as text colours, which turns a
  // background-coloured halo into a light box; under it, labels go
  // without a halo (they already sit beside their line).
  const [darkReader, setDarkReader] = useState(false);
  useEffect(() => {
    const html = document.documentElement;
    const check = () => setDarkReader(html.hasAttribute('data-darkreader-mode') || html.hasAttribute('data-darkreader-scheme'));
    check();
    const mo = new MutationObserver(check);
    mo.observe(html, { attributes: true, attributeFilter: ['data-darkreader-mode', 'data-darkreader-scheme'] });
    return () => mo.disconnect();
  }, []);

  // ---------------------------------------------------------------- flow chevrons
  const flowPathRefs = useRef(new Map<string, SVGPathElement>());
  const flowStateRef = useRef(new Map<string, { phase: number; speed: number }>());
  const flowRefCbs = useRef(new Map<string, (el: SVGPathElement | null) => void>());
  const getFlowRefCb = useCallback((key: string) => {
    let cb = flowRefCbs.current.get(key);
    if (!cb) {
      cb = (el: SVGPathElement | null) => { if (el) flowPathRefs.current.set(key, el); else flowPathRefs.current.delete(key); };
      flowRefCbs.current.set(key, cb);
    }
    return cb;
  }, []);
  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const BASE_SPEED = 24, MAX_SPEED = 180, IDLE_SPEED = 12, LERP = 0.08;
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      let globalPeak = 0;
      maxByEdgeRef.current.forEach((v) => { if (v > globalPeak) globalPeak = v; });
      const denom = Math.max(globalPeak, 10 * 1024 * 1024);
      // Chevrons are drawn only inside the viewport (world units).
      const v = viewRef.current, sz = sizeRef.current, pad = 20;
      const culled = sz.w > 0 && sz.h > 0;
      const rx0 = (-pad - v.x) / v.k, rx1 = (sz.w + pad - v.x) / v.k, ry0 = (-pad - v.y) / v.k, ry1 = (sz.h + pad - v.y) / v.k;
      edgesRef.current.forEach((e) => {
        // no chevrons where the rate is unknown or idle
        if (!e.directionKnown || Math.max(e.txRate, e.rxRate) <= 0) return;
        const peak = Math.max(e.txRate, e.rxRate);
        const target = peak > 0 ? BASE_SPEED + Math.min(1, peak / denom) * (MAX_SPEED - BASE_SPEED) : IDLE_SPEED;
        const st = flowStateRef.current.get(e.key) || { phase: 0, speed: IDLE_SPEED };
        st.speed += (target - st.speed) * LERP;
        st.phase = ((st.phase + st.speed * dt) % CHEV_SPACING + CHEV_SPACING) % CHEV_SPACING;
        flowStateRef.current.set(e.key, st);
        const g = geomsRef.current.get(e.key);
        const el = flowPathRefs.current.get(e.key);
        if (!g || !el) return;
        let d = '';
        const chev = (s: number) => {
          const at = pointAt(g, s);
          const bx = at.x - at.tx * CHEV_HALF_LEN, by = at.y - at.ty * CHEV_HALF_LEN;
          const nx = -at.ty, ny = at.tx;
          d += `M${(bx + nx * CHEV_HALF_WID).toFixed(1)} ${(by + ny * CHEV_HALF_WID).toFixed(1)}L${at.x.toFixed(1)} ${at.y.toFixed(1)}L${(bx - nx * CHEV_HALF_WID).toFixed(1)} ${(by - ny * CHEV_HALF_WID).toFixed(1)}`;
        };
        const end = g.len - CHEV_HALF_LEN;
        // the chevron positions phase + n·spacing within [from, to]
        let next = st.phase;
        const run = (from: number, to: number) => {
          let s = Math.max(next, st.phase + Math.ceil((from - st.phase) / CHEV_SPACING) * CHEV_SPACING);
          for (; s <= Math.min(to, end); s += CHEV_SPACING) if (s >= CHEV_HALF_LEN) chev(s);
          next = Math.max(next, s);
        };
        if (!culled) run(0, end);
        else {
          const { poly, cum } = g;
          for (let i = 0; i < poly.length - 1; i++) {
            // the part of this (straight) piece inside the viewport
            const a = poly[i], b = poly[i + 1], dx = b.x - a.x, dy = b.y - a.y;
            let t0 = 0, t1 = 1;
            for (const [p, q] of [[-dx, a.x - rx0], [dx, rx1 - a.x], [-dy, a.y - ry0], [dy, ry1 - a.y]]) {
              if (p === 0) { if (q < 0) t1 = -1; continue; }
              const tt = q / p;
              if (p < 0) t0 = Math.max(t0, tt); else t1 = Math.min(t1, tt);
            }
            if (t0 > t1) continue;
            const L = cum[i + 1] - cum[i];
            run(cum[i] + t0 * L, cum[i] + t1 * L);
          }
        }
        el.setAttribute('d', d);
      });
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [viewRef]);

  function edgeWidth(e: GraphEdge): number {
    const ref = e.configuredMaxRate > 0 ? e.configuredMaxRate : maxByEdgeRef.current.get(e.key) || 0;
    return 1.5 + Math.min(1, ref / REF_MBPS_1000) * 5.5;
  }

  // ---------------------------------------------------------------- render
  const k = view.k;
  const edgeEls: ReactNode[] = [];
  const labelEls: ReactNode[] = [];
  edges.forEach((e) => {
    const g = geoms.get(e.key);
    if (!g) return;
    const fromN = nodes.get(e.from), toN = nodes.get(e.to);
    const offline = e.disabled || !!fromN?.offline || !!toN?.offline || e.segmentLatencyMs < 0;
    const idx = activePathOrder.get(e.key);
    const onPath = idx !== undefined;
    const sched = pathEdgeSchedule.get(e.key);
    const touchesNative = !!fromN?.native || !!toN?.native;
    // into a tree reached by node access by user: dashed entry, tinted inside
    const restrictedEntry = !!toN?.restricted && !fromN?.restricted;
    // into a gateway reached by node access (full use): dashed, untinted
    const invisibleEntry = !!toN?.invisible && !toN?.restricted && !!fromN?.isSelf;
    const restrictedIn = !!toN?.restricted && !!fromN?.restricted;
    const flip = onPath && curPath ? curPath.keys[idx!] === e.to : false;
    const mid = pointAt(g, g.len / 2);
    const peer = fromN?.isSelf ? toN : toN?.isSelf ? fromN : undefined;
    const moving = Math.max(e.txRate, e.rxRate) > 0;
    edgeEls.push(
      <g key={e.key} className={clsx('hy-topo-edge', offline && 'offline', onPath && !offline && 'on-path', touchesNative && 'to-native', restrictedEntry && 'restricted-entry', invisibleEntry && 'invisible-entry', restrictedIn && 'restricted', altEdges.has(e.key) && 'alt')}>
        <path d={g.d} className="hy-topo-edge-base" strokeWidth={edgeWidth(e)} strokeDasharray={offline ? '4 3' : undefined} />
        {altEdges.has(e.key) && <path d={g.d} className="hy-topo-edge-alt" />}
        {onPath && (
          <path
            key={(curPath ? curPath.segs.join('/') : '') + ':' + idx}
            d={flip ? g.dRev : g.d}
            pathLength={1}
            className={clsx('hy-topo-edge-draw', offline && 'offline')}
            style={{
              ['--hy-path-len' as string]: 1,
              ['--hy-path-draw-ms' as string]: `${sched?.durationMs ?? PATH_TOTAL_MS}ms`,
              ['--hy-path-draw-delay' as string]: `${sched?.delayMs ?? 0}ms`,
            }}
          />
        )}
        {e.directionKnown && !offline && moving && <path className="hy-topo-edge-flow" ref={getFlowRefCb(e.key)} />}
        {!offline && peer?.punched && (
          <g transform={`translate(${mid.x},${mid.y})`} className="hy-topo-edge-punch" data-punched={peer.name}>
            <title>{t('punch.ringTitle', { names: peer.punched.join(', ') })}</title>
            <circle r={4} />
          </g>
        )}
        {offline && (
          <g transform={`translate(${mid.x},${mid.y})`} className="hy-topo-edge-x"><path d="M -4 -4 L 4 4 M -4 4 L 4 -4" /></g>
        )}
      </g>,
    );

    // Labels: segment latency above, dominant rate (with direction arrow)
    // below; hidden on broken hops and on lines too short to hold them.
    const spot = labelSpots.get(e.key);
    const screenLen = g.len * k;
    const showLatency = !offline && e.segmentLatencyMs > 0 && screenLen > 60;
    // a rate only where one is known (core reports none below the gateways)
    const showRate = !offline && moving && screenLen > 110;
    if (spot && (showLatency || showRate)) {
      const latCls = ({ good: 'lat-ok', med: 'lat-mid', bad: 'lat-bad' } as const)[latencyTier(e.segmentLatencyMs)];
      const tx = e.txRate || 0, rx = e.rxRate || 0, value = Math.max(tx, rx);
      const arrow = value > 0 ? (tx >= rx ? '↓' : '↑') : '';
      const rateChildren = arrow
        ? <><tspan className={tx >= rx ? 'rate-arrow-down' : 'rate-arrow-up'}>{arrow}</tspan>{fmtRate(value)}</>
        : <>{fmtRate(value)}</>;
      const lines: Array<{ y: number; cls: string; body: ReactNode }> = [];
      if (showLatency) lines.push({ y: showRate ? -5 : 3, cls: latCls, body: fmtLatency(e.segmentLatencyMs) });
      if (showRate) lines.push({ y: showLatency ? 11 : 3, cls: 'rate', body: rateChildren });
      labelEls.push(
        <g key={e.key} className="hy-topo-edge-label-group" style={{ transform: `translate(${spot.x}px, ${spot.y}px)` }}>
          {lines.map((l, i) => (
            <g key={i}>
              {!darkReader && <text x={0} y={l.y} textAnchor={spot.anchor} className="hy-topo-edge-label-halo">{l.body}</text>}
              <text x={0} y={l.y} textAnchor={spot.anchor} className={`hy-topo-edge-label ${l.cls}`}>{l.body}</text>
            </g>
          ))}
        </g>,
      );
    }
  });

  const nodeEls = Array.from(nodes.values()).map((n) => {
    const p = positions[n.key];
    if (!p) return null;
    const transit = isTransit(n);
    const rOuter = transit ? R_HUB_OUTER : R_SINGLE;
    return (
      <g
        key={n.key}
        data-node-key={n.key}
        transform={`translate(${p.x},${p.y})`}
        className={clsx(
          'hy-topo-dot', n.isSelf && 'self', n.disabled && 'disabled', n.offline && !n.disabled && 'offline',
          n.nested && 'nested', n.native && 'native', n.restricted && 'restricted', n.incompatible && 'bad',
          (selectedKey === n.key || multiKeys.has(n.key)) && 'selected',
        )}
      >
        <circle r={rOuter} className="hy-topo-dot-outer" />
        {transit && <circle r={R_HUB_INNER} className="hy-topo-dot-inner" />}
        <text y={rOuter + 14} textAnchor="middle" className="hy-topo-dot-name">{n.name}</text>
        {n.restricted && <title>{t('nodes.restrictedTitle')}</title>}
      </g>
    );
  });

  // ---------------------------------------------------------------- path panel
  const pathPanel = (() => {
    if (!curPath) return null;
    const p = curPath;
    const selNode = nodes.get(p.keys[p.keys.length - 1]);
    const hops = p.segs.map((key) => ({ key, name: nodes.get(key)?.name || key }));
    const offline = !!selNode?.offline || p.offline;
    const total = p.total;
    const latClass = (ms: number, off: boolean) => (ms <= 0 && !off ? 'lat-na' : pathLatencyClass(ms, off));
    const copyPath = hops.filter((h) => h.key !== selfId).map((h) => h.name).join('/');
    const detailKey = p.segs.join('/');
    const n = selectedPaths.length;
    const step = (d: number) => selectPath(selectedPaths[(pathIdx + d + n) % n]);
    const nameOf = (key: string) => nodes.get(key)?.name || key;
    return (
      <div className="hy-topo-graph-pathinfo" role="status" aria-live="polite" data-overlay="" data-testid="path-panel">
        <div className="hy-topo-pathinfo-row">
          <span className="hy-topo-pathinfo-chain">
            {hops.map((hop, i) => {
              const isSelfHop = hop.key === selfId;
              const reach = isSelfHop || isReachableAt(hops.slice(0, i + 1).map((h) => h.name).join('/'));
              return (
                <span key={i}>
                  {i > 0 && <span className="hy-topo-pathinfo-sep">/</span>}
                  <span className="hy-topo-pathinfo-hop" style={{ color: reach ? 'var(--green)' : 'var(--red)' }}>{hop.name}</span>
                </span>
              );
            })}
          </span>
          <span className={`hy-topo-pathinfo-lat ${latClass(total, offline)}`}>{offline ? t('nodes.offline') : fmtLatency(total)}</span>
          {copyPath && (
            <button
              type="button"
              className="hy-topo-pathinfo-copy"
              aria-label={t('nodes.graph.copyPath')}
              title={t('nodes.graph.copyPath')}
              onClick={async () => {
                if (await copyToClipboard(copyPath)) toast.success(t('app.copied'));
                else toast.error(t('nodes.copyFailed'));
              }}
            >
              <IconCopy size={12} />
            </button>
          )}
          {onOpenDetails && (
            <button
              type="button"
              className="hy-topo-pathinfo-toggle"
              aria-label={t('nodes.detail.open')}
              title={t('nodes.detail.open')}
              data-testid="path-panel-details"
              onClick={(ev) => {
                const r = (ev.currentTarget as HTMLElement).getBoundingClientRect();
                onOpenDetails(detailKey, { x: r.left + r.width / 2, y: r.top + r.height / 2 });
              }}
            >
              <IconMaximize2 size={12} />
            </button>
          )}
        </div>
        {n > 1 && (
          <>
            <div className="hy-topo-pathinfo-nav">
              <button type="button" aria-label={t('nodes.graph.prevPath')} title={t('nodes.graph.prevPath')} onClick={() => step(-1)} data-testid="path-prev">
                <IconChevronLeft size={12} />
              </button>
              <span className="hy-topo-pathinfo-count" data-testid="path-count">{t('nodes.graph.pathCount', { i: pathIdx + 1, n })}</span>
              <button type="button" aria-label={t('nodes.graph.nextPath')} title={t('nodes.graph.nextPath')} onClick={() => step(1)} data-testid="path-next">
                <IconChevronRight size={12} />
              </button>
              <label className="hy-topo-pathinfo-alt">
                <input type="checkbox" checked={showAlt} onChange={(ev) => { setShowAlt(ev.target.checked); writeStored(ALT_STORE, ev.target.checked ? '1' : '0'); }} data-testid="path-show-alt" />
                <span>{t('nodes.graph.showOtherPaths')}</span>
              </label>
            </div>
            <div className="hy-topo-pathinfo-list" role="listbox">
              {selectedPaths.map((sp, j) => (
                <button
                  key={sp.segs.join('/')}
                  type="button"
                  role="option"
                  aria-selected={j === pathIdx}
                  className={clsx('hy-topo-pathinfo-item', j === pathIdx && 'on')}
                  onClick={() => selectPath(sp)}
                  data-testid={`path-item-${j}`}
                >
                  <span className="hy-topo-pathinfo-item-chain">{sp.segs.map(nameOf).join(' / ')}</span>
                  <span className={`hy-topo-pathinfo-item-lat ${latClass(sp.total, sp.offline)}`}>{sp.offline ? t('nodes.offline') : fmtLatency(sp.total)}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    );
  })();

  return (
    <div
      ref={wrapRef}
      className={clsx('hy-topo-graph is-full is-preset', !!morph && 'is-busy', darkReader && 'is-dr')}
      data-testid="nodes-topo"
      data-canvas={`p:${presetId}`}
      onClick={onCanvasClick}
    >
      <svg className="hy-topo-graph-svg" aria-hidden="true">
        <g transform={`translate(${view.x},${view.y}) scale(${k})`}>
          <g className="hy-topo-edges">{edgeEls}</g>
          <g className="hy-topo-labels">{labelEls}</g>
          <g className="hy-topo-nodes">{nodeEls}</g>
        </g>
      </svg>

      <div className="hy-topo-graph-topbar" data-overlay="">
        <div className="iface-topo-tools">
          <button type="button" className="iface-topo-tool" onClick={fitView} title={t('nodes.graph.fit')} data-testid="topo-fit">
            <IconScan size={14} />
          </button>
          <button type="button" className="iface-topo-tool" onClick={() => zoomBy(1 / 1.2)} title={t('nodes.graph.zoomOut')} data-testid="topo-zoom-out">
            <IconZoomOut size={14} />
          </button>
          <button type="button" className="iface-topo-tool" onClick={() => zoomBy(1.2)} title={t('nodes.graph.zoomIn')} data-testid="topo-zoom-in">
            <IconZoomIn size={14} />
          </button>
          <LayoutMenu value={presetId} onChange={selectLayout} />
        </div>
        {actions && <div className="hy-topo-graph-actions" data-testid="topo-actions">{actions}</div>}
      </div>

      {empty && <div className="nodes-topo-empty" data-overlay="">{empty}</div>}
      {pathPanel}
    </div>
  );
}
