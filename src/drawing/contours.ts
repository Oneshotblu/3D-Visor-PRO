// Section of a model on a plane -> contours -> DXF entities (lines, arcs, circles).
// Pure module: no DOM, no three.js. All lengths in mm until writeContoursDxf converts them.
import type { P2, V3 } from './project.ts';

export type Axis = 'X' | 'Y' | 'Z';
/** u, v: unit 2D axes in the plane, u x v = normal */
export interface SlicePlane { origin: V3; normal: V3; u: V3; v: V3 }

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]);
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** 'Z': XY plane at z=offset (u=X, v=Y); 'Y': XZ plane at y=offset (u=X, v=Z); 'X': YZ plane at x=offset (u=Y, v=Z) */
export function planeFor(axis: Axis, offset: number): SlicePlane {
  if (axis === 'Z') return { origin: [0, 0, offset], normal: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] };
  if (axis === 'Y') return { origin: [0, offset, 0], normal: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] };
  return { origin: [offset, 0, 0], normal: [1, 0, 0], u: [0, 1, 0], v: [0, 0, 1] };
}

/** plane through a point with a normal; u is horizontal (Z x n), so it matches planeFor for the three axis-aligned normals */
export function planeFrom(point: V3, normal: V3): SlicePlane {
  const n = unit(normal);
  const u: V3 = Math.abs(n[2]) > 0.9999 ? unit([1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]) : unit(cross([0, 0, 1], n));
  return { origin: point, normal: n, u, v: cross(n, u) };
}

/** loose triangles (9 numbers each, mm) cut by the plane -> 2D segments (u, v). Vertices on the plane count as slightly above it. */
export function sliceTriangles(pos: ArrayLike<number>, plane: SlicePlane): [P2, P2][] {
  const out: [P2, P2][] = [];
  const nTri = Math.floor(pos.length / 9);
  if (!nTri) return out;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nTri * 9; i++) {
    const a = i % 3;
    if (pos[i] < lo[a]) lo[a] = pos[i];
    if (pos[i] > hi[a]) hi[a] = pos[i];
  }
  const eps = 1e-9 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  const o = plane.origin;
  const d = [0, 0, 0];
  const to2 = (x: number, y: number, z: number): P2 => {
    const q: V3 = [x - o[0], y - o[1], z - o[2]];
    return [dot(q, plane.u), dot(q, plane.v)];
  };
  for (let t = 0; t < nTri; t++) {
    const b = t * 9;
    for (let k = 0; k < 3; k++) {
      const s = (pos[b + 3 * k] - o[0]) * plane.normal[0] + (pos[b + 3 * k + 1] - o[1]) * plane.normal[1] + (pos[b + 3 * k + 2] - o[2]) * plane.normal[2];
      d[k] = Math.abs(s) <= eps ? eps : s;
    }
    if ((d[0] > 0) === (d[1] > 0) && (d[1] > 0) === (d[2] > 0)) continue;
    const pts: P2[] = [];
    for (let k = 0; k < 3; k++) {
      const m = (k + 1) % 3;
      if (d[k] > 0 === d[m] > 0) continue;
      const w = d[k] / (d[k] - d[m]);
      const a = b + 3 * k, c = b + 3 * m;
      pts.push(to2(pos[a] + w * (pos[c] - pos[a]), pos[a + 1] + w * (pos[c + 1] - pos[a + 1]), pos[a + 2] + w * (pos[c + 2] - pos[a + 2])));
    }
    if (pts.length === 2 && (pts[0][0] !== pts[1][0] || pts[0][1] !== pts[1][1])) out.push([pts[0], pts[1]]);
  }
  return out;
}

export interface Contour { pts: P2[]; closed: boolean }

/** joins segments whose ends are within tol; closed contours have no repeated last point */
export function chainSegments(segs: [P2, P2][], tol?: number): Contour[] {
  if (!segs.length) return [];
  if (tol === undefined) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [a, b] of segs) for (const p of [a, b]) {
      x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
      y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
    }
    tol = Math.max(1e-6, 1e-6 * Math.hypot(x1 - x0, y1 - y0));
  }
  // snap the ends to shared nodes through a grid of cell = tol
  const nodes: P2[] = [];
  const grid = new Map<string, number[]>();
  const nodeOf = (p: P2) => {
    const cx = Math.floor(p[0] / tol!), cy = Math.floor(p[1] / tol!);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++) {
      for (const id of grid.get(i + ',' + j) ?? []) if (Math.hypot(nodes[id][0] - p[0], nodes[id][1] - p[1]) <= tol!) return id;
    }
    const id = nodes.push(p) - 1;
    const key = cx + ',' + cy;
    const cell = grid.get(key);
    if (cell) cell.push(id); else grid.set(key, [id]);
    return id;
  };
  const ends: [number, number][] = [];
  const adj: number[][] = [];
  for (const [a, b] of segs) {
    const na = nodeOf(a), nb = nodeOf(b);
    if (na === nb) continue; // null segment
    const i = ends.push([na, nb]) - 1;
    (adj[na] ??= []).push(i);
    (adj[nb] ??= []).push(i);
  }
  const used = new Array<boolean>(ends.length).fill(false);
  /** walks from node `cur`, consuming unused segments; returns the visited nodes */
  const walk = (cur: number, stop: number) => {
    const path: number[] = [];
    for (;;) {
      const s = (adj[cur] ?? []).find((i) => !used[i]);
      if (s === undefined) return path;
      used[s] = true;
      cur = ends[s][0] === cur ? ends[s][1] : ends[s][0];
      path.push(cur);
      if (cur === stop) return path;
    }
  };
  const out: Contour[] = [];
  for (let i = 0; i < ends.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const [a, b] = ends[i];
    const fwd = walk(b, a);
    let ids = [a, b, ...fwd];
    const closed = ids[ids.length - 1] === a;
    if (closed) {
      if (ids.length < 4) {
        out.push({ pts: [nodes[a], nodes[b]], closed: false }); // two copies of the same segment: keep one
        continue;
      }
      ids.pop();
    } else ids = [...walk(a, -1).reverse(), ...ids];
    out.push({ pts: ids.map((id) => nodes[id]), closed });
  }
  return out;
}

/** signed area: positive counter-clockwise */
export function contourArea(c: Contour): number {
  let s = 0;
  const p = c.pts;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return s / 2;
}

/** how many other closed contours enclose each one: even = outline, odd = hole (open contours: 0) */
export function nestingDepth(cs: Contour[]): number[] {
  const info = cs.map((c) => {
    const b = { area: Math.abs(contourArea(c)), x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (const p of c.pts) {
      b.x0 = Math.min(b.x0, p[0]); b.x1 = Math.max(b.x1, p[0]);
      b.y0 = Math.min(b.y0, p[1]); b.y1 = Math.max(b.y1, p[1]);
    }
    return b;
  });
  const inside = (p: P2, poly: P2[]) => {
    let in_ = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[i], b = poly[j];
      if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) in_ = !in_;
    }
    return in_;
  };
  return cs.map((c, i) => {
    if (!c.closed) return 0;
    const p = c.pts[0];
    let d = 0;
    cs.forEach((o, j) => {
      const b = info[j];
      if (j !== i && o.closed && b.area > info[i].area && p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1 && inside(p, o.pts)) d++;
    });
    return d;
  });
}

export type Ent =
  | { type: 'line'; a: P2; b: P2 }
  | { type: 'arc'; c: P2; r: number; start: number; end: number } // degrees, counter-clockwise from start to end
  | { type: 'circle'; c: P2; r: number };

/** distance from q to the entity as it is drawn (an arc only over its own angles, counter-clockwise from start to end) */
export function entDistance(e: Ent, q: P2): number {
  if (e.type === 'line') {
    const dx = e.b[0] - e.a[0], dy = e.b[1] - e.a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((q[0] - e.a[0]) * dx + (q[1] - e.a[1]) * dy) / l2)) : 0;
    return Math.hypot(q[0] - e.a[0] - t * dx, q[1] - e.a[1] - t * dy);
  }
  const d = Math.hypot(q[0] - e.c[0], q[1] - e.c[1]);
  if (e.type === 'circle') return Math.abs(d - e.r);
  const rad = (a: number) => (a * Math.PI) / 180;
  const mod = (a: number) => ((a % 360) + 360) % 360;
  const off = mod((Math.atan2(q[1] - e.c[1], q[0] - e.c[0]) * 180) / Math.PI - e.start);
  if (off <= mod(e.end - e.start)) return Math.abs(d - e.r);
  const end = (a: number) => Math.hypot(q[0] - e.c[0] - e.r * Math.cos(rad(a)), q[1] - e.c[1] - e.r * Math.sin(rad(a)));
  return Math.min(end(e.start), end(e.end));
}

// ---- fitting ----
const MAX_ARC_STEP = (45.5 * Math.PI) / 180; // a corner of a polygon is not an arc: >= 8 points per full turn
const MAX_CIRCLE_GAP = Math.PI / 3;
const SAG_K = 10; // the chords of a polygon may lie at most SAG_K * tol inside the arc that replaces them (else it is a polygon, not an arc)
const MAX_RUN = 2000; // points in one line or arc: bounds the cost on huge contours (a longer run just becomes two entities)
const wrap = (a: number) => (a > Math.PI ? a - 2 * Math.PI : a <= -Math.PI ? a + 2 * Math.PI : a);

/** how far the chord of a step of angle d lies inside a circle of radius r */
const sagitta = (r: number, d: number) => r * (1 - Math.cos(d / 2));

/** least squares circle (Kasa) on p[i..j] */
function fitCircle(p: P2[], i: number, j: number): { c: P2; r: number } | null {
  const n = j - i + 1;
  let mx = 0, my = 0;
  for (let k = i; k <= j; k++) { mx += p[k][0]; my += p[k][1]; }
  mx /= n; my /= n;
  let suu = 0, svv = 0, suv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (let k = i; k <= j; k++) {
    const u = p[k][0] - mx, v = p[k][1] - my;
    suu += u * u; svv += v * v; suv += u * v;
    suuu += u * u * u; svvv += v * v * v; suvv += u * v * v; svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) <= 1e-12 * (suu + svv) * (suu + svv)) return null; // collinear
  const uc = (0.5 * ((suuu + suvv) * svv - (svvv + svuu) * suv)) / det;
  const vc = (0.5 * ((svvv + svuu) * suu - (suuu + suvv) * suv)) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  return Number.isFinite(r) ? { c: [mx + uc, my + vc], r } : null;
}

/** p[i..j] on one circle within tol, turning always the same way with small steps */
function arcOk(p: P2[], i: number, j: number, tol: number) {
  const f = fitCircle(p, i, j);
  if (!f) return null;
  let len = 0;
  for (let k = i; k < j; k++) len += Math.hypot(p[k + 1][0] - p[k][0], p[k + 1][1] - p[k][1]);
  if (f.r >= 1000 * len) return null;
  for (let k = i; k <= j; k++) if (Math.abs(Math.hypot(p[k][0] - f.c[0], p[k][1] - f.c[1]) - f.r) > tol) return null;
  let sum = 0, prev = Math.atan2(p[i][1] - f.c[1], p[i][0] - f.c[0]);
  const a0 = prev;
  for (let k = i + 1; k <= j; k++) {
    const a = Math.atan2(p[k][1] - f.c[1], p[k][0] - f.c[0]);
    const d = wrap(a - prev);
    if (Math.abs(d) > MAX_ARC_STEP || Math.abs(d) < 1e-9 || (sum !== 0 && d * sum < 0) || sagitta(f.r, d) > SAG_K * tol) return null;
    sum += d;
    prev = a;
  }
  if (Math.abs(sum) > 2 * Math.PI) return null;
  return { ...f, ccw: sum > 0, a0, a1: prev };
}

/** p[i..j] on the chord p[i]-p[j] within tol and walked only forward: a path that doubles back (a circle seen edge-on) is not one line */
function lineOk(p: P2[], i: number, j: number, tol: number) {
  const [ax, ay] = p[i];
  const dx = p[j][0] - ax, dy = p[j][1] - ay;
  const len = Math.hypot(dx, dy);
  if (len < 1e-12) return j - i < 2; // a closed loop is not a line
  let prev = 0;
  for (let k = i + 1; k < j; k++) {
    const qx = p[k][0] - ax, qy = p[k][1] - ay;
    const s = (qx * dx + qy * dy) / len; // position along the chord
    const t = Math.min(len, Math.max(0, s));
    if (Math.hypot(qx - (t * dx) / len, qy - (t * dy) / len) > tol || s < prev - tol) return false;
    prev = Math.max(prev, s);
  }
  return true;
}

const deg = (a: number) => ((((a * 180) / Math.PI) % 360) + 360) % 360;

/** greedy split of an open polyline into maximal lines and arcs; `ends[k]` = index where entity k ends */
function split(p: P2[], tol: number) {
  const ents: Ent[] = [];
  const ends: number[] = [];
  const last = p.length - 1;
  let i = 0;
  while (i < last) {
    let le = i + 1;
    while (le < last && le - i < MAX_RUN && lineOk(p, i, le + 1, tol)) le++;
    let ae = i;
    let arc = last - i >= 3 ? arcOk(p, i, i + 3, tol) : null;
    if (arc) {
      ae = i + 3;
      while (ae < last && ae - i < MAX_RUN) {
        const next = arcOk(p, i, ae + 1, tol);
        if (!next) break;
        arc = next;
        ae++;
      }
    }
    if (arc && ae > le) {
      ents.push({ type: 'arc', c: arc.c, r: arc.r, start: deg(arc.ccw ? arc.a0 : arc.a1), end: deg(arc.ccw ? arc.a1 : arc.a0) });
      i = ae;
    } else {
      ents.push({ type: 'line', a: p[i], b: p[le] });
      i = le;
    }
    ends.push(i);
  }
  return { ents, ends };
}

/**
 * split() with a check: entity k must hold every point and every chord of its stretch of the path p[ends[k-1]..ends[k]]
 * (points within tol, chord midpoints within tol + the sagitta of the chord). One that does not is replaced by the
 * original segments of that stretch: no geometry may disappear.
 */
function segment(p: P2[], tol: number) {
  const r = split(p, tol);
  const slack = 1e-9 * (1 + tol);
  let from = 0;
  const ents: Ent[] = [];
  const ends: number[] = [];
  r.ents.forEach((e, k) => {
    const to = r.ends[k];
    let ok = true;
    for (let i = from; i <= to && ok; i++) {
      ok = entDistance(e, p[i]) <= tol + slack;
      if (ok && i < to && e.type !== 'line') {
        // the chord of an arc lies inside it: its middle may be off by the sagitta, not by more
        const l = Math.hypot(p[i + 1][0] - p[i][0], p[i + 1][1] - p[i][1]);
        const sag = e.type === 'arc' ? e.r - Math.sqrt(Math.max(0, e.r * e.r - (l * l) / 4)) : 0;
        ok = entDistance(e, [(p[i][0] + p[i + 1][0]) / 2, (p[i][1] + p[i + 1][1]) / 2]) <= tol + sag + slack;
      }
    }
    if (ok) {
      ents.push(e);
      ends.push(to);
    } else {
      for (let i = from; i < to; i++) {
        ents.push({ type: 'line', a: p[i], b: p[i + 1] });
        ends.push(i + 1);
      }
    }
    from = to;
  });
  return { ents, ends };
}

/**
 * Lines, arcs and circles that follow the contour within tol. A closed contour of >= 8 points on one circle (chords
 * within SAG_K * tol of it) is a circle; a stretch the fit does not reproduce comes out as its original segments. shortcut: greedy split (longest line or arc from each point), so a tangent line may swallow the first
 * point of an arc when it stays within tol; use a smaller tol for exact arc ends.
 */
export function fitContour(c: Contour, tol: number): Ent[] {
  const pts = c.pts;
  const n = pts.length;
  if (n < 2) return [];
  if (!c.closed) return segment(pts, tol).ents;
  if (n >= 8) {
    const f = fitCircle(pts, 0, n - 1);
    if (f && pts.every((q) => Math.abs(Math.hypot(q[0] - f.c[0], q[1] - f.c[1]) - f.r) <= tol)) {
      let sum = 0;
      let ok = true;
      for (let k = 0; k < n && ok; k++) {
        const a = pts[k], b = pts[(k + 1) % n];
        const d = wrap(Math.atan2(b[1] - f.c[1], b[0] - f.c[0]) - Math.atan2(a[1] - f.c[1], a[0] - f.c[0]));
        ok = Math.abs(d) <= MAX_CIRCLE_GAP && Math.abs(d) > 1e-9 && (sum === 0 || d * sum > 0) && sagitta(f.r, d) <= SAG_K * tol;
        sum += d;
      }
      if (ok && Math.abs(Math.abs(sum) - 2 * Math.PI) < 1e-6) return [{ type: 'circle', c: f.c, r: f.r }];
    }
  }
  let r = segment([...pts, pts[0]], tol);
  if (r.ents.length > 1 && r.ends[0] < n) {
    // the first cut fell where the path was artificially opened: start again at its end so no arc or line is split
    const s = r.ends[0];
    r = segment([...pts.slice(s), ...pts.slice(0, s), pts[s]], tol);
  }
  return r.ents;
}

// ---- DXF R12 ----
export interface DxfLayer { name: string; color: number; ents?: Ent[]; polylines?: Contour[] }

/** coordinates in mm; converted to cm (/10) or inches (/25.4) here */
export function writeContoursDxf(layers: DxfLayer[], units: 'mm' | 'cm' | 'in'): string {
  const k = units === 'cm' ? 0.1 : units === 'in' ? 1 / 25.4 : 1;
  const num = (x: number) => String(+x.toFixed(6));
  const m = (x: number) => num(x * k);
  const L: string[] = [];
  const g = (code: number, v: string | number) => L.push(String(code), String(v));
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const grow = (x: number, y: number) => {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  };
  for (const l of layers) {
    for (const e of l.ents ?? []) {
      if (e.type === 'line') { grow(...e.a); grow(...e.b); } else { grow(e.c[0] - e.r, e.c[1] - e.r); grow(e.c[0] + e.r, e.c[1] + e.r); }
    }
    for (const c of l.polylines ?? []) for (const p of c.pts) grow(...p);
  }
  if (x0 > x1) x0 = y0 = x1 = y1 = 0;
  g(0, 'SECTION'); g(2, 'HEADER');
  g(9, '$ACADVER'); g(1, 'AC1009');
  g(9, '$INSUNITS'); g(70, units === 'cm' ? 5 : units === 'in' ? 1 : 4);
  g(9, '$EXTMIN'); g(10, m(x0)); g(20, m(y0));
  g(9, '$EXTMAX'); g(10, m(x1)); g(20, m(y1));
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'TABLES');
  g(0, 'TABLE'); g(2, 'LTYPE'); g(70, 1);
  g(0, 'LTYPE'); g(2, 'CONTINUOUS'); g(70, 0); g(3, 'Solid line'); g(72, 65); g(73, 0); g(40, 0);
  g(0, 'ENDTAB');
  g(0, 'TABLE'); g(2, 'LAYER'); g(70, layers.length);
  for (const l of layers) { g(0, 'LAYER'); g(2, l.name); g(70, 0); g(62, l.color); g(6, 'CONTINUOUS'); }
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION'); g(2, 'ENTITIES');
  const at = (layer: string, c: P2) => { g(8, layer); g(10, m(c[0])); g(20, m(c[1])); g(30, 0); };
  for (const l of layers) {
    for (const e of l.ents ?? []) {
      if (e.type === 'line') {
        g(0, 'LINE'); at(l.name, e.a); g(11, m(e.b[0])); g(21, m(e.b[1])); g(31, 0);
      } else if (e.type === 'arc') {
        g(0, 'ARC'); at(l.name, e.c); g(40, m(e.r)); g(50, num(e.start)); g(51, num(e.end));
      } else {
        g(0, 'CIRCLE'); at(l.name, e.c); g(40, m(e.r));
      }
    }
    for (const c of l.polylines ?? []) {
      g(0, 'POLYLINE'); g(8, l.name); g(66, 1); g(10, 0); g(20, 0); g(30, 0); g(70, c.closed ? 1 : 0);
      for (const p of c.pts) { g(0, 'VERTEX'); at(l.name, p); }
      g(0, 'SEQEND'); g(8, l.name);
    }
  }
  g(0, 'ENDSEC');
  g(0, 'EOF');
  return L.join('\r\n') + '\r\n';
}
