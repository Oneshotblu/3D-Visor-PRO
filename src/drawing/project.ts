// Orthographic projection of the model into 2D views: edges and silhouettes, split into visible
// and hidden parts with a depth map; section view with the cut outline and hatching.
export type V3 = [number, number, number];
export type P2 = [number, number];

export interface DrawingInput {
  bodies: Float32Array[]; // world triangles (mm), 9 numbers each
  faceIds?: (Int32Array | null)[]; // CAD face of each triangle, per body (when the file has them)
  circles: { c: V3; n: V3; r: number }[]; // hole / boss circles (world)
  section: { n: V3; c: number } | null; // keeps the points where n·p + c >= 0
}

export type ViewId = 'front' | 'top' | 'side' | 'iso' | 'section';

export interface Seg {
  a: P2;
  b: P2;
  kind: 'visible' | 'hidden' | 'cut' | 'hatch' | 'center' | 'tangent';
  a3?: V3;
  b3?: V3;
}

export interface View2D {
  id: ViewId;
  name: string;
  segs: Seg[];
  circles: { c: P2; r: number; c3: V3; n3: V3 }[]; // circles seen face-on (for diameters and centre marks)
  points: P2[]; // snap points (line ends, circle centres)
  points3: V3[]; // the same points in 3D (world)
  min: P2;
  max: P2;
}

const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

/** view basis in world coordinates (world Y is up): d points from the part towards the viewer */
export function viewBasis(id: ViewId, method: 'eu' | 'us', section?: { n: V3; c: number } | null) {
  let d: V3, up: V3;
  switch (id) {
    case 'front':
      d = [0, 0, 1];
      up = [0, 1, 0];
      break;
    case 'top':
      d = [0, 1, 0];
      up = [0, 0, -1];
      break;
    case 'side':
      // European: view from the left (placed on the right); American: view from the right
      d = method === 'eu' ? [-1, 0, 0] : [1, 0, 0];
      up = [0, 1, 0];
      break;
    case 'iso':
      d = norm([1, 1, 1]);
      up = [0, 1, 0];
      break;
    case 'section': {
      const n = section!.n;
      d = [-n[0], -n[1], -n[2]];
      up = Math.abs(n[1]) > 0.9 ? [0, 0, -1] : [0, 1, 0];
      break;
    }
  }
  const r = norm(cross(up, d));
  const u = cross(d, r);
  return { d, r, u };
}

interface Edge3 {
  a: V3;
  b: V3;
  n1: V3;
  n2: V3 | null; // null: free edge
  feature: boolean; // real CAD edge with a corner: always drawn (thick)
  tangent: boolean; // CAD edge between faces that meet smoothly: thin line
}

const FEATURE_COS = Math.cos((28 * Math.PI) / 180);
const SHARP_COS = Math.cos((10 * Math.PI) / 180);

/** edges of every body: sharp ones always drawn, smooth ones kept for silhouettes */
export function extractEdges(input: DrawingInput): Edge3[] {
  const out: Edge3[] = [];
  input.bodies.forEach((p, bi) => {
    const fids = input.faceIds?.[bi] ?? null;
    const nt = p.length / 9;
    let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < p.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], p[i + c]); mx[c] = Math.max(mx[c], p[i + c]); }
    const eps = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) * 1e-6 || 1e-6;
    const ids = new Map<string, number>();
    const verts: V3[] = [];
    const vid = (i: number) => {
      const k = `${Math.round(p[i] / eps)},${Math.round(p[i + 1] / eps)},${Math.round(p[i + 2] / eps)}`;
      let v = ids.get(k);
      if (v === undefined) {
        v = verts.length;
        ids.set(k, v);
        verts.push([p[i], p[i + 1], p[i + 2]]);
      }
      return v;
    };
    const map = new Map<string, { a: number; b: number; ns: V3[]; fs: number[] }>();
    for (let t = 0; t < nt; t++) {
      const v = [vid(t * 9), vid(t * 9 + 3), vid(t * 9 + 6)];
      const A = verts[v[0]], B = verts[v[1]], C = verts[v[2]];
      const n = cross([B[0] - A[0], B[1] - A[1], B[2] - A[2]], [C[0] - A[0], C[1] - A[1], C[2] - A[2]]);
      if (Math.hypot(n[0], n[1], n[2]) === 0) continue;
      const nn = norm(n);
      for (let k = 0; k < 3; k++) {
        const a = v[k], b = v[(k + 1) % 3];
        if (a === b) continue;
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        const f = fids ? fids[t] : -1;
        const e = map.get(key);
        if (e) {
          e.ns.push(nn);
          e.fs.push(f);
        } else map.set(key, { a, b, ns: [nn], fs: [f] });
      }
    }
    for (const e of map.values()) {
      const n1 = e.ns[0];
      const n2 = e.ns.length >= 2 ? e.ns[1] : null;
      let feature: boolean, tangent = false;
      if (fids && n2) {
        // the file says where its faces are: every face boundary is a real edge
        const boundary = e.fs.some((f) => f !== e.fs[0]);
        feature = boundary && dot(n1, n2) < SHARP_COS;
        tangent = boundary && !feature;
      } else feature = !n2 || dot(n1, n2) < FEATURE_COS;
      out.push({ a: verts[e.a], b: verts[e.b], n1, n2, feature, tangent });
    }
  });
  return out;
}

class DepthMap {
  w: number;
  h: number;
  buf: Float32Array;
  x0: number;
  y0: number;
  px: number;
  constructor(x0: number, y0: number, px: number, w: number, h: number) {
    this.x0 = x0;
    this.y0 = y0;
    this.px = px;
    this.w = w;
    this.h = h;
    this.buf = new Float32Array(w * h).fill(-Infinity);
  }
  tri(a: V3, b: V3, c: V3) {
    // a,b,c: [x, y, depth] in view units
    const toP = (q: V3) => [(q[0] - this.x0) / this.px, (q[1] - this.y0) / this.px, q[2]];
    const A = toP(a), B = toP(b), C = toP(c);
    const minX = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]))), maxX = Math.min(this.w - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
    const minY = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]))), maxY = Math.min(this.h - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
    const d = (B[1] - C[1]) * (A[0] - C[0]) + (C[0] - B[0]) * (A[1] - C[1]);
    if (Math.abs(d) < 1e-12) return;
    for (let y = minY; y <= maxY; y++)
      for (let x = minX; x <= maxX; x++) {
        const px = x + 0.5, py = y + 0.5;
        const l1 = ((B[1] - C[1]) * (px - C[0]) + (C[0] - B[0]) * (py - C[1])) / d;
        const l2 = ((C[1] - A[1]) * (px - C[0]) + (A[0] - C[0]) * (py - C[1])) / d;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const z = l1 * A[2] + l2 * B[2] + l3 * C[2];
        const i = y * this.w + x;
        if (z > this.buf[i]) this.buf[i] = z;
      }
  }
  /** depth of the least-occluding surface around a point (3x3 pixels) */
  around(x: number, y: number) {
    const cx = Math.floor((x - this.x0) / this.px), cy = Math.floor((y - this.y0) / this.px);
    let m = Infinity;
    for (let j = -1; j <= 1; j++)
      for (let i = -1; i <= 1; i++) {
        const xx = cx + i, yy = cy + j;
        if (xx < 0 || yy < 0 || xx >= this.w || yy >= this.h) {
          m = Math.min(m, -Infinity);
          continue;
        }
        m = Math.min(m, this.buf[yy * this.w + xx]);
      }
    return m;
  }
}

function inKept(p: V3, s: { n: V3; c: number } | null) {
  return !s || dot(s.n, p) + s.c >= -1e-9;
}

/** cut a 3D segment to the kept side of the section plane */
function clipSeg(a: V3, b: V3, s: { n: V3; c: number } | null): [V3, V3] | null {
  if (!s) return [a, b];
  const da = dot(s.n, a) + s.c, db = dot(s.n, b) + s.c;
  if (da < 0 && db < 0) return null;
  if (da >= 0 && db >= 0) return [a, b];
  const t = da / (da - db);
  const m: V3 = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  return da >= 0 ? [a, m] : [m, b];
}

export function projectView(id: ViewId, input: DrawingInput, edges: Edge3[], method: 'eu' | 'us', hiddenLines: boolean, tangentLines = true): View2D {
  const sec = id === 'section' ? input.section : null;
  const { d, r, u } = viewBasis(id, method, input.section);
  const P = (p: V3): V3 => [dot(p, r), dot(p, u), dot(p, d)];
  // extents
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of input.bodies)
    for (let i = 0; i < p.length; i += 3) {
      const q: V3 = [p[i], p[i + 1], p[i + 2]];
      if (!inKept(q, sec)) continue;
      const x = dot(q, r), y = dot(q, u);
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  if (!isFinite(x0)) {
    x0 = y0 = 0;
    x1 = y1 = 1;
  }
  const span = Math.max(x1 - x0, y1 - y0) || 1;
  const px = span / 2000;
  const pad = px * 4;
  const W = Math.ceil((x1 - x0 + pad * 2) / px) + 1, H = Math.ceil((y1 - y0 + pad * 2) / px) + 1;
  const dm = new DepthMap(x0 - pad, y0 - pad, px, W, H);
  for (const p of input.bodies)
    for (let i = 0; i < p.length; i += 9) {
      const a: V3 = [p[i], p[i + 1], p[i + 2]], b: V3 = [p[i + 3], p[i + 4], p[i + 5]], c: V3 = [p[i + 6], p[i + 7], p[i + 8]];
      if (sec && !inKept(a, sec) && !inKept(b, sec) && !inKept(c, sec)) continue;
      dm.tri(P(a), P(b), P(c));
    }

  const segs: Seg[] = [];
  // ---- section: cut outline, solid fill in the depth map, hatching ----
  let cut2: [P2, P2][] = [];
  let planeDepth = 0;
  if (sec) {
    const cut3: [V3, V3][] = [];
    for (const p of input.bodies)
      for (let i = 0; i < p.length; i += 9) {
        const v: V3[] = [[p[i], p[i + 1], p[i + 2]], [p[i + 3], p[i + 4], p[i + 5]], [p[i + 6], p[i + 7], p[i + 8]]];
        const s = v.map((q) => dot(sec.n, q) + sec.c);
        const pts: V3[] = [];
        for (let k = 0; k < 3; k++) {
          const a = v[k], b = v[(k + 1) % 3], sa = s[k], sb = s[(k + 1) % 3];
          if ((sa < 0 && sb >= 0) || (sa >= 0 && sb < 0)) {
            const t = sa / (sa - sb);
            pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
          }
        }
        if (pts.length === 2) cut3.push([pts[0], pts[1]]);
      }
    cut2 = cut3.map(([a, b]) => [[dot(a, r), dot(a, u)], [dot(b, r), dot(b, u)]]);
    planeDepth = cut3.length ? dot(cut3[0][0], d) : 0;
    // cut region is solid material at the plane: fill it in the depth map (even-odd per pixel row)
    for (let yy = 0; yy < H; yy++) {
      const y = dm.y0 + (yy + 0.5) * px;
      const xs: number[] = [];
      for (const [a, b] of cut2) {
        if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
      }
      xs.sort((p1, p2) => p1 - p2);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.floor((xs[k] - dm.x0) / px)), xb = Math.min(W - 1, Math.floor((xs[k + 1] - dm.x0) / px));
        for (let xx = xa; xx <= xb; xx++) {
          const i = yy * W + xx;
          if (planeDepth > dm.buf[i]) dm.buf[i] = planeDepth;
        }
      }
    }
    cut2.forEach(([a, b], k) => segs.push({ a, b, kind: 'cut', a3: cut3[k][0], b3: cut3[k][1] }));
  }

  // ---- edges and silhouettes, split into visible / hidden runs ----
  const tol = px * 2.5 + span * 2e-4;
  for (const e of edges) {
    let draw = e.feature;
    let thin = false;
    if (!draw && e.n2) {
      // silhouette: one side faces the viewer, the other does not (a side exactly edge-on counts as "not")
      const s1 = dot(e.n1, d), s2 = dot(e.n2, d);
      draw = s1 > 1e-6 !== s2 > 1e-6;
    }
    if (!draw && e.tangent && tangentLines && id !== 'iso') {
      draw = true;
      thin = true;
    }
    if (!draw) continue;
    const cl = clipSeg(e.a, e.b, sec);
    if (!cl) continue;
    const A = P(cl[0]), B = P(cl[1]);
    const lenPx = Math.hypot(B[0] - A[0], B[1] - A[1]) / px;
    if (lenPx < 0.05) continue;
    const n = Math.min(4000, Math.max(2, Math.ceil(lenPx)));
    let runStart = 0;
    let runVis: boolean | null = null;
    const visAt = (t: number) => {
      const x = A[0] + (B[0] - A[0]) * t, y = A[1] + (B[1] - A[1]) * t, z = A[2] + (B[2] - A[2]) * t;
      return z >= dm.around(x, y) - tol;
    };
    const emit = (t0: number, t1: number, vis: boolean) => {
      if (!vis && (thin || !hiddenLines || id === 'iso' || id === 'section')) return;
      if (t1 - t0 <= 1e-9) return;
      const L3 = (t: number): V3 => [cl[0][0] + (cl[1][0] - cl[0][0]) * t, cl[0][1] + (cl[1][1] - cl[0][1]) * t, cl[0][2] + (cl[1][2] - cl[0][2]) * t];
      segs.push({
        a: [A[0] + (B[0] - A[0]) * t0, A[1] + (B[1] - A[1]) * t0],
        b: [A[0] + (B[0] - A[0]) * t1, A[1] + (B[1] - A[1]) * t1],
        kind: vis ? (thin ? 'tangent' : 'visible') : 'hidden',
        a3: L3(t0),
        b3: L3(t1),
      });
    };
    for (let k = 0; k <= n; k++) {
      const t = k / n;
      const v = visAt(t);
      if (runVis === null) runVis = v;
      else if (v !== runVis) {
        const tm = (k - 0.5) / n;
        emit(runStart, tm, runVis);
        runStart = tm;
        runVis = v;
      }
    }
    emit(runStart, 1, runVis ?? true);
  }

  // ---- circles seen face-on: centre lines and diameter candidates ----
  const circles: { c: P2; r: number; c3: V3; n3: V3 }[] = [];
  for (const ci of input.circles) {
    if (Math.abs(dot(norm(ci.n), d)) < 0.999) continue;
    if (sec && !inKept(ci.c, sec)) continue;
    const c: P2 = [dot(ci.c, r), dot(ci.c, u)];
    if (circles.some((q) => Math.hypot(q.c[0] - c[0], q.c[1] - c[1]) < 1e-3 && Math.abs(q.r - ci.r) < 1e-3)) continue;
    circles.push({ c, r: ci.r, c3: ci.c, n3: norm(ci.n) });
  }
  // keep only the outer circle of concentric ones for centre marks
  for (const ci of circles) {
    if (circles.some((q) => q !== ci && q.r > ci.r && Math.hypot(q.c[0] - ci.c[0], q.c[1] - ci.c[1]) < 1e-3)) continue;
    const L = ci.r * 1.25;
    segs.push({ a: [ci.c[0] - L, ci.c[1]], b: [ci.c[0] + L, ci.c[1]], kind: 'center' });
    segs.push({ a: [ci.c[0], ci.c[1] - L], b: [ci.c[0], ci.c[1] + L], kind: 'center' });
  }

  // ---- extents of what is drawn ----
  let mn: P2 = [Infinity, Infinity], mx: P2 = [-Infinity, -Infinity];
  for (const s of segs)
    if (s.kind !== 'center')
      for (const q of [s.a, s.b]) {
        mn = [Math.min(mn[0], q[0]), Math.min(mn[1], q[1])];
        mx = [Math.max(mx[0], q[0]), Math.max(mx[1], q[1])];
      }
  if (!isFinite(mn[0])) {
    mn = [x0, y0];
    mx = [x1, y1];
  }

  // ---- hatching of the cut region (45°, spacing set later in paper units) ----
  const view: View2D = { id, name: '', segs, circles, points: [], points3: [], min: mn, max: mx };
  if (sec) (view as View2D & { cut?: [P2, P2][] }).cut = cut2;

  // ---- snap points ----
  const seen = new Set<string>();
  const add = (q: P2, q3: V3 | undefined) => {
    const k = `${Math.round(q[0] * 1000)},${Math.round(q[1] * 1000)}`;
    if (seen.has(k) || !q3) return;
    seen.add(k);
    view.points.push(q);
    view.points3.push(q3);
  };
  for (const s of segs) if (s.kind === 'visible' || s.kind === 'cut' || s.kind === 'tangent') {
    add(s.a, s.a3);
    add(s.b, s.b3);
  }
  for (const ci of circles) add(ci.c, ci.c3);
  return view;
}

/** 45° hatch lines inside the cut outline (even-odd), spacing in view units */
export function hatchLines(cut: [P2, P2][], spacing: number): Seg[] {
  if (!cut.length || spacing <= 0) return [];
  // rotate by -45° so hatch lines become horizontal
  const c = Math.SQRT1_2;
  const rot = (p: P2): P2 => [p[0] * c + p[1] * c, -p[0] * c + p[1] * c];
  const back = (p: P2): P2 => [p[0] * c - p[1] * c, p[0] * c + p[1] * c];
  const rs = cut.map(([a, b]) => [rot(a), rot(b)] as [P2, P2]);
  let y0 = Infinity, y1 = -Infinity;
  for (const [a, b] of rs) {
    y0 = Math.min(y0, a[1], b[1]);
    y1 = Math.max(y1, a[1], b[1]);
  }
  const out: Seg[] = [];
  const count = Math.min(4000, Math.ceil((y1 - y0) / spacing));
  for (let k = 0; k < count; k++) {
    const y = y0 + spacing * (k + 0.5);
    const xs: number[] = [];
    for (const [a, b] of rs) if ((a[1] > y) !== (b[1] > y)) xs.push(a[0] + ((y - a[1]) * (b[0] - a[0])) / (b[1] - a[1]));
    xs.sort((p1, p2) => p1 - p2);
    for (let i = 0; i + 1 < xs.length; i += 2) out.push({ a: back([xs[i], y]), b: back([xs[i + 1], y]), kind: 'hatch' });
  }
  return out;
}

/** turn the whole input around the vertical (world Y) axis by k quarter turns */
export function rotateInput(input: DrawingInput, k: number): DrawingInput {
  const q = ((k % 4) + 4) % 4;
  if (!q) return input;
  const R = (p: V3): V3 => rotY(p, q);
  return {
    bodies: input.bodies.map((b) => {
      const o = new Float32Array(b.length);
      for (let i = 0; i < b.length; i += 3) {
        const r = R([b[i], b[i + 1], b[i + 2]]);
        o[i] = r[0];
        o[i + 1] = r[1];
        o[i + 2] = r[2];
      }
      return o;
    }),
    faceIds: input.faceIds,
    circles: input.circles.map((c) => ({ c: R(c.c), n: R(c.n), r: c.r })),
    section: input.section ? { n: R(input.section.n), c: input.section.c } : null,
  };
}

/** quarter-turn rotation about Y (exact, no rounding errors) */
export function rotY(p: V3, k: number): V3 {
  const q = ((k % 4) + 4) % 4;
  const [x, y, z] = p;
  if (q === 1) return [z, y, -x];
  if (q === 2) return [-x, y, -z];
  if (q === 3) return [-z, y, x];
  return [x, y, z];
}
