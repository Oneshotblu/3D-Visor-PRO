// Geometry helpers for measuring: CAD-like faces (regions bounded by sharp edges),
// edges (chains of sharp edges), vertices, and the distances/angles between them.
import * as THREE from 'three';

export const FEATURE_ANGLE = 28; // degrees; same as the edges drawn in the viewer
const COS_FEATURE = Math.cos(THREE.MathUtils.degToRad(FEATURE_ANGLE));
const COS_PLANAR = Math.cos(THREE.MathUtils.degToRad(0.6));
export const MAX_TOPO_TRIANGLES = 1_500_000;

export interface Region {
  tris: number[];
  planar: boolean;
  normal: THREE.Vector3; // local, area-weighted
  point: THREE.Vector3; // local centroid
  area: number; // local units²
}

export interface Topo {
  pos: Float32Array; // welded vertex positions (local)
  tri: Uint32Array; // welded vertex ids per triangle
  orig: Uint32Array; // original vertex index per triangle corner
  normals: Float32Array; // per triangle
  edgeTris: Map<number, number[]>;
  nv: number;
  region: Int32Array;
  regions: Region[];
  featureNbrs: Map<number, number[]> | null;
}

const topoCache = new WeakMap<THREE.BufferGeometry, Topo | null>();

const ekey = (a: number, b: number, nv: number) => (a < b ? a * nv + b : b * nv + a);

export function topology(geom: THREE.BufferGeometry): Topo | null {
  if (topoCache.has(geom)) return topoCache.get(geom)!;
  const pa = geom.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!pa) return null;
  const idx = geom.index;
  const nCorners = idx ? idx.count : pa.count;
  const nt = Math.floor(nCorners / 3);
  if (nt === 0 || nt > MAX_TOPO_TRIANGLES) {
    topoCache.set(geom, null);
    return null;
  }
  if (!geom.boundingBox) geom.computeBoundingBox();
  const diag = geom.boundingBox!.getSize(new THREE.Vector3()).length() || 1;
  const eps = diag * 1e-6;
  const map = new Map<string, number>();
  const welded = new Uint32Array(pa.count);
  const pos: number[] = [];
  for (let i = 0; i < pa.count; i++) {
    const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
    const k = `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`;
    let id = map.get(k);
    if (id === undefined) {
      id = pos.length / 3;
      map.set(k, id);
      pos.push(x, y, z);
    }
    welded[i] = id;
  }
  const nv = pos.length / 3;
  const tri = new Uint32Array(nt * 3);
  const orig = new Uint32Array(nt * 3);
  const normals = new Float32Array(nt * 3);
  const edgeTris = new Map<number, number[]>();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const o = idx ? idx.getX(t * 3 + k) : t * 3 + k;
      orig[t * 3 + k] = o;
      tri[t * 3 + k] = welded[o];
    }
    a.fromArray(pos, tri[t * 3] * 3);
    b.fromArray(pos, tri[t * 3 + 1] * 3);
    c.fromArray(pos, tri[t * 3 + 2] * 3);
    b.sub(a);
    c.sub(a);
    b.cross(c);
    const len = b.length();
    if (len > 0) b.divideScalar(len);
    normals[t * 3] = b.x;
    normals[t * 3 + 1] = b.y;
    normals[t * 3 + 2] = b.z;
    for (let k = 0; k < 3; k++) {
      const v0 = tri[t * 3 + k], v1 = tri[t * 3 + ((k + 1) % 3)];
      if (v0 === v1) continue;
      const key = ekey(v0, v1, nv);
      const l = edgeTris.get(key);
      if (l) l.push(t);
      else edgeTris.set(key, [t]);
    }
  }
  const topo: Topo = { pos: new Float32Array(pos), tri, orig, normals, edgeTris, nv, region: new Int32Array(nt).fill(-1), regions: [], featureNbrs: null };
  topoCache.set(geom, topo);
  return topo;
}

function triDot(t: Topo, a: number, b: number) {
  const n = t.normals;
  return n[a * 3] * n[b * 3] + n[a * 3 + 1] * n[b * 3 + 1] + n[a * 3 + 2] * n[b * 3 + 2];
}

/** True when the edge between welded vertices is a sharp (drawn) edge or a boundary. */
export function isFeatureEdge(t: Topo, v0: number, v1: number) {
  const l = t.edgeTris.get(ekey(v0, v1, t.nv));
  if (!l || l.length !== 2) return true;
  return triDot(t, l[0], l[1]) < COS_FEATURE;
}

function coplanarSet(t: Topo, seed: number): number[] {
  const out = [seed];
  const seen = new Set<number>([seed]);
  const stack = [seed];
  while (stack.length) {
    const cur = stack.pop()!;
    for (let k = 0; k < 3; k++) {
      const v0 = t.tri[cur * 3 + k], v1 = t.tri[cur * 3 + ((k + 1) % 3)];
      const l = t.edgeTris.get(ekey(v0, v1, t.nv));
      if (!l || l.length !== 2) continue;
      const other = l[0] === cur ? l[1] : l[0];
      if (seen.has(other) || t.region[other] >= 0) continue;
      if (triDot(t, seed, other) < COS_PLANAR) continue;
      seen.add(other);
      out.push(other);
      stack.push(other);
    }
  }
  return out;
}

/**
 * CAD-like face under a triangle: a flat face is the set of coplanar triangles; a curved face
 * grows over smooth edges but stops at flat faces (3+ coplanar triangles) and at sharp edges.
 */
export function regionOf(t: Topo, seed: number): Region {
  const existing = t.region[seed];
  if (existing >= 0) return t.regions[existing];
  const id = t.regions.length;
  let tris: number[];
  const flat = coplanarSet(t, seed);
  let smoothNeighbour = false;
  for (const cur of flat) {
    for (let k = 0; k < 3 && !smoothNeighbour; k++) {
      const v0 = t.tri[cur * 3 + k], v1 = t.tri[cur * 3 + ((k + 1) % 3)];
      const l = t.edgeTris.get(ekey(v0, v1, t.nv));
      if (!l || l.length !== 2) continue;
      const other = l[0] === cur ? l[1] : l[0];
      if (!flat.includes(other) && triDot(t, cur, other) >= COS_FEATURE) smoothNeighbour = true;
    }
    if (smoothNeighbour) break;
  }
  if (flat.length >= 3 || !smoothNeighbour) {
    tris = flat;
    for (const tr of tris) t.region[tr] = id;
  } else {
    tris = [];
    const stack = [seed];
    t.region[seed] = id;
    while (stack.length) {
      const cur = stack.pop()!;
      tris.push(cur);
      for (let k = 0; k < 3; k++) {
        const v0 = t.tri[cur * 3 + k], v1 = t.tri[cur * 3 + ((k + 1) % 3)];
        const l = t.edgeTris.get(ekey(v0, v1, t.nv));
        if (!l || l.length !== 2) continue;
        const other = l[0] === cur ? l[1] : l[0];
        if (t.region[other] >= 0) continue;
        if (triDot(t, cur, other) < COS_FEATURE) continue;
        if (coplanarSet(t, other).length >= 3) continue; // a flat face starts here
        t.region[other] = id;
        stack.push(other);
      }
    }
  }
  // area-weighted normal, centroid, planarity
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const point = new THREE.Vector3();
  let area = 0;
  let planar = true;
  for (const tr of tris) {
    a.fromArray(t.pos, t.tri[tr * 3] * 3);
    b.fromArray(t.pos, t.tri[tr * 3 + 1] * 3);
    c.fromArray(t.pos, t.tri[tr * 3 + 2] * 3);
    n.subVectors(b, a).cross(c.clone().sub(a));
    const ar = n.length() / 2;
    area += ar;
    normal.addScaledVector(n, 0.5);
    point.addScaledVector(a.add(b).add(c).divideScalar(3), ar);
    if (planar && triDot(t, tr, seed) < COS_PLANAR) planar = false;
  }
  if (area > 0) point.divideScalar(area);
  if (normal.lengthSq() > 0) normal.normalize();
  else normal.fromArray(t.normals, seed * 3);
  const r: Region = { tris, planar, normal, point, area };
  t.regions.push(r);
  return r;
}

function featureNeighbours(t: Topo) {
  if (t.featureNbrs) return t.featureNbrs;
  const m = new Map<number, number[]>();
  const add = (x: number, y: number) => {
    const l = m.get(x);
    if (l) l.push(y);
    else m.set(x, [y]);
  };
  for (const [key, l] of t.edgeTris) {
    const lo = Math.floor(key / t.nv), hi = key - lo * t.nv;
    if (l.length !== 2 || triDot(t, l[0], l[1]) < COS_FEATURE) {
      add(lo, hi);
      add(hi, lo);
    }
  }
  t.featureNbrs = m;
  return m;
}

/** A real corner: where sharp edges end, meet in 3+ or turn sharply. */
export function isCorner(t: Topo, v: number) {
  const nb = featureNeighbours(t).get(v);
  if (!nb || nb.length === 0) return false;
  if (nb.length !== 2) return true;
  const p = (id: number) => new THREE.Vector3().fromArray(t.pos, id * 3);
  const c = p(v);
  const a = p(nb[0]).sub(c).normalize();
  const b = p(nb[1]).sub(c).normalize();
  return a.dot(b) > -Math.cos(THREE.MathUtils.degToRad(25));
}

export function onFeature(t: Topo, v: number) {
  const nb = featureNeighbours(t).get(v);
  return !!nb && nb.length > 0;
}

/** Chain of sharp edges through the vertices v0-v1, continuing through simple joints. */
export function edgeChain(t: Topo, v0: number, v1: number): { verts: number[]; closed: boolean } {
  const nb = featureNeighbours(t);
  const walk = (from: number, to: number, stopAt: number) => {
    const out: number[] = [];
    let prev = from, cur = to;
    let guard = 0;
    while (guard++ < 200000) {
      const l = nb.get(cur) || [];
      if (cur === stopAt) return { out, closed: true };
      out.push(cur);
      if (l.length !== 2) break;
      const next = l[0] === prev ? l[1] : l[0];
      prev = cur;
      cur = next;
    }
    return { out, closed: false };
  };
  const fwd = walk(v0, v1, v0);
  if (fwd.closed) return { verts: [v0, ...fwd.out], closed: true };
  const back = walk(v1, v0, v1);
  return { verts: [...back.out.reverse(), ...fwd.out], closed: false };
}

// ---------- entities in world space ----------
export type EntityKind = 'vertex' | 'edge' | 'face' | 'point' | 'axis' | 'centre';

/** centre of a circle or semicircle (local coordinates of its mesh) */
export interface CentreFeature {
  c: THREE.Vector3;
  n: THREE.Vector3;
  r: number;
  span: number; // degrees
}
/** axis of a hole/boss or of a lone circle (local coordinates) */
export interface AxisFeature {
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
  centres: CentreFeature[];
}

const axesCache = new WeakMap<THREE.BufferGeometry, AxisFeature[]>();
const MAX_AXES_TRIANGLES = 600_000;

/** Circles and semicircles among the sharp edges, grouped into axes (coaxial circles share one). */
export function holeAxes(geom: THREE.BufferGeometry): AxisFeature[] {
  const cached = axesCache.get(geom);
  if (cached) return cached;
  const out: AxisFeature[] = [];
  axesCache.set(geom, out);
  const pa = geom.getAttribute('position');
  const nt = geom.index ? geom.index.count / 3 : pa ? pa.count / 3 : 0;
  if (!pa || nt > MAX_AXES_TRIANGLES) return out;
  const t = topology(geom);
  if (!t) return out;
  const nb = featureNeighbours(t);
  const done = new Set<number>();
  const circles: CentreFeature[] = [];
  const P = (id: number) => new THREE.Vector3().fromArray(t.pos, id * 3);
  for (const [v, list] of nb) {
    for (const w of list) {
      if (done.has(ekey(v, w, t.nv))) continue;
      const ch = edgeChain(t, v, w);
      for (let i = 0; i + 1 < ch.verts.length; i++) done.add(ekey(ch.verts[i], ch.verts[i + 1], t.nv));
      if (ch.closed) done.add(ekey(ch.verts[ch.verts.length - 1], ch.verts[0], t.nv));
      done.add(ekey(v, w, t.nv));
      if (ch.verts.length < 6) continue;
      const pts = ch.verts.map(P);
      if (ch.closed) pts.push(pts[0].clone());
      const circ = fitCircle(pts);
      if (!circ) continue;
      let span = 360;
      if (!ch.closed) {
        span = 0;
        for (let i = 1; i < pts.length; i++) {
          const a = pts[i - 1].clone().sub(circ.c), b = pts[i].clone().sub(circ.c);
          span += Math.acos(THREE.MathUtils.clamp(a.dot(b) / (a.length() * b.length() || 1), -1, 1)) * (180 / Math.PI);
        }
      }
      if (span < 150) continue;
      circles.push({ c: circ.c, n: circ.n, r: circ.r, span: Math.min(span, 360) });
    }
  }
  // merge duplicates (same circle found twice) and group coaxial circles
  const used = new Array(circles.length).fill(false);
  for (let i = 0; i < circles.length; i++) {
    if (used[i]) continue;
    used[i] = true;
    const base = circles[i];
    const group = [base];
    for (let j = i + 1; j < circles.length; j++) {
      if (used[j]) continue;
      const c = circles[j];
      if (Math.abs(base.n.dot(c.n)) < 0.999) continue;
      const off = c.c.clone().sub(base.c);
      const radial = off.clone().addScaledVector(base.n, -off.dot(base.n)).length();
      if (radial > Math.max(base.r, c.r) * 0.01 + 1e-9) continue;
      used[j] = true;
      if (group.some((g) => g.c.distanceTo(c.c) < base.r * 1e-3 && Math.abs(g.r - c.r) < base.r * 1e-3)) continue;
      group.push(c);
    }
    let tmin = Infinity, tmax = -Infinity, rmax = 0;
    for (const g of group) {
      const tt = g.c.clone().sub(base.c).dot(base.n);
      tmin = Math.min(tmin, tt);
      tmax = Math.max(tmax, tt);
      rmax = Math.max(rmax, g.r);
    }
    const ext = rmax * 0.6;
    const a = base.c.clone().addScaledVector(base.n, tmin - ext);
    const b = base.c.clone().addScaledVector(base.n, tmax + ext);
    out.push({ a, b, r: rmax, centres: group });
  }
  return out;
}

export interface Entity {
  kind: EntityKind;
  mesh: THREE.Mesh;
  // local data (kept so results follow parts when they move)
  vertex?: number; // welded id
  local?: THREE.Vector3; // free point
  chain?: { verts: number[]; closed: boolean };
  region?: Region;
  axis?: AxisFeature;
  centre?: CentreFeature;
}

export interface WorldEntity {
  kind: EntityKind;
  points: THREE.Vector3[]; // vertex: 1; edge: polyline; face: region vertices (sampled); point: 1
  line?: { p: THREE.Vector3; d: THREE.Vector3; len: number };
  arc?: { c: THREE.Vector3; n: THREE.Vector3; r: number; full: boolean };
  plane?: { p: THREE.Vector3; n: THREE.Vector3 };
  length?: number;
  area?: number;
  center: THREE.Vector3;
  triangles?: Float32Array; // face triangles (world) for highlighting
  radius?: number; // axis: hole radius
  circle?: { c: THREE.Vector3; n: THREE.Vector3; r: number }; // axis: its largest circle
}

export function sameEntity(a: Entity | null, b: Entity | null) {
  if (!a || !b || a.kind !== b.kind || a.mesh !== b.mesh) return false;
  if (a.kind === 'vertex') return a.vertex === b.vertex;
  if (a.kind === 'face') return a.region === b.region;
  if (a.kind === 'edge') return a.chain!.verts[0] === b.chain!.verts[0] && a.chain!.verts.length === b.chain!.verts.length;
  if (a.kind === 'axis') return a.axis === b.axis;
  if (a.kind === 'centre') return a.centre === b.centre;
  return false;
}

export function toWorld(e: Entity): WorldEntity {
  const m = e.mesh.matrixWorld;
  const geom = e.mesh.geometry;
  const t = topology(geom);
  const P = (id: number) => new THREE.Vector3().fromArray(t!.pos, id * 3).applyMatrix4(m);
  if (e.kind === 'point') {
    const p = e.local!.clone().applyMatrix4(m);
    return { kind: 'point', points: [p], center: p };
  }
  const worldRadius = (c: THREE.Vector3, n: THREE.Vector3, r: number) => {
    const u = new THREE.Vector3(1, 0, 0);
    if (Math.abs(u.dot(n)) > 0.9) u.set(0, 1, 0);
    u.addScaledVector(n, -u.dot(n)).normalize();
    return c.clone().applyMatrix4(m).distanceTo(c.clone().addScaledVector(u, r).applyMatrix4(m));
  };
  if (e.kind === 'centre') {
    const ce = e.centre!;
    const c = ce.c.clone().applyMatrix4(m);
    const n = ce.n.clone().transformDirection(m);
    const r = worldRadius(ce.c, ce.n, ce.r);
    return { kind: 'centre', points: [c], center: c, arc: { c: c.clone(), n, r, full: ce.span >= 359 } };
  }
  if (e.kind === 'axis') {
    const ax = e.axis!;
    const a = ax.a.clone().applyMatrix4(m), b = ax.b.clone().applyMatrix4(m);
    const d = b.clone().sub(a);
    const len = d.length();
    const r = worldRadius(ax.centres[0].c, ax.centres[0].n, ax.r);
    const big = ax.centres.reduce((x, y) => (y.r > x.r ? y : x), ax.centres[0]);
    const circle = { c: big.c.clone().applyMatrix4(m), n: big.n.clone().transformDirection(m), r: worldRadius(big.c, big.n, big.r) };
    return { kind: 'axis', points: [a, b], center: a.clone().add(b).multiplyScalar(0.5), line: { p: a, d: d.normalize(), len }, length: len, radius: circle.r, circle };
  }
  if (e.kind === 'vertex') {
    const p = P(e.vertex!);
    return { kind: 'vertex', points: [p], center: p };
  }
  if (e.kind === 'edge') {
    const pts = e.chain!.verts.map(P);
    if (e.chain!.closed) pts.push(pts[0].clone());
    let length = 0;
    for (let i = 1; i < pts.length; i++) length += pts[i].distanceTo(pts[i - 1]);
    const w: WorldEntity = { kind: 'edge', points: pts, length, center: pts[Math.floor(pts.length / 2)].clone() };
    const first = pts[0], last = pts[pts.length - 1];
    const span = first.distanceTo(last);
    const d = last.clone().sub(first);
    const straight = !e.chain!.closed && span > 0 && pts.every((p) => distToLine(p, first, d) <= Math.max(span * 1e-4, 1e-6));
    if (straight) {
      w.line = { p: first.clone(), d: d.clone().normalize(), len: span };
      w.center = first.clone().add(last).multiplyScalar(0.5);
    } else if (pts.length >= 4) {
      const circ = fitCircle(pts);
      if (circ) {
        w.arc = { ...circ, full: e.chain!.closed };
        w.center = circ.c.clone();
      }
    }
    return w;
  }
  // face
  const r = e.region!;
  const nm = new THREE.Matrix3().getNormalMatrix(m);
  const seen = new Set<number>();
  const pts: THREE.Vector3[] = [];
  const tris = new Float32Array(r.tris.length * 9);
  const step = Math.max(1, Math.floor(r.tris.length / 6000));
  r.tris.forEach((tr, i) => {
    for (let k = 0; k < 3; k++) {
      const id = t!.tri[tr * 3 + k];
      const p = P(id);
      tris[i * 9 + k * 3] = p.x;
      tris[i * 9 + k * 3 + 1] = p.y;
      tris[i * 9 + k * 3 + 2] = p.z;
      if (i % step === 0 && !seen.has(id)) {
        seen.add(id);
        pts.push(p);
      }
    }
  });
  const center = r.point.clone().applyMatrix4(m);
  const scale = new THREE.Vector3().setFromMatrixScale(m);
  const area = r.area * Math.abs(scale.x * scale.y * scale.z) ** (2 / 3);
  const w: WorldEntity = { kind: 'face', points: pts, center, area, triangles: tris };
  if (r.planar) w.plane = { p: center.clone(), n: r.normal.clone().applyMatrix3(nm).normalize() };
  return w;
}

function distToLine(p: THREE.Vector3, a: THREE.Vector3, d: THREE.Vector3) {
  const dd = d.lengthSq();
  if (dd === 0) return p.distanceTo(a);
  const t = p.clone().sub(a).dot(d) / dd;
  return p.distanceTo(a.clone().addScaledVector(d, t));
}

function fitCircle(pts: THREE.Vector3[]) {
  const n = pts.length;
  const a = pts[0], b = pts[Math.floor(n / 3)], c = pts[Math.floor((2 * n) / 3)];
  const ab = b.clone().sub(a), ac = c.clone().sub(a);
  const nrm = ab.clone().cross(ac);
  const l2 = nrm.lengthSq();
  if (l2 < 1e-18) return null;
  const center = a
    .clone()
    .add(nrm.clone().cross(ab).multiplyScalar(ac.lengthSq()).add(ac.clone().cross(nrm).multiplyScalar(ab.lengthSq())).divideScalar(2 * l2));
  const r = center.distanceTo(a);
  const unit = nrm.normalize();
  const ok = pts.every((p) => Math.abs(p.distanceTo(center) - r) <= r * 0.015 && Math.abs(p.clone().sub(center).dot(unit)) <= r * 0.015);
  return ok ? { c: center, n: unit, r } : null;
}

// ---------- results ----------
export interface ResultLine {
  label: string;
  value: string;
}
export interface AngleArc {
  center: THREE.Vector3;
  u: THREE.Vector3; // unit, start direction
  v: THREE.Vector3; // unit, end direction
  angle: number; // radians between u and v
  radius: number;
}
export interface MeasureOutcome {
  main: string | null; // headline (distance or angle)
  lines: ResultLine[];
  from?: THREE.Vector3; // dimension line ends (world), drawn with arrows
  to?: THREE.Vector3;
  arc?: AngleArc; // angle dimension
  ortho?: { a: THREE.Vector3; b: THREE.Vector3 }; // draw the X/Y/Z legs between two points
  circle?: { c: THREE.Vector3; n: THREE.Vector3; r: number }; // diameter/radius: label leader starts on the circle
  labelAt?: THREE.Vector3;
}

const DEG = 180 / Math.PI;
const PARALLEL_DEG = 0.5;
const fmtDeg = (v: number) => `${new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 }).format(v)}°`;

const _tri = new THREE.Triangle();
const _q = new THREE.Vector3();

/** Closest point on a set of world triangles (9 floats each), sampled when very large. */
function closestOnTriangles(p: THREE.Vector3, tris: Float32Array) {
  const n = tris.length / 9;
  const step = Math.max(1, Math.floor(n / 20000));
  let best = Infinity;
  const out = new THREE.Vector3();
  for (let i = 0; i < n; i += step) {
    const o = i * 9;
    _tri.a.set(tris[o], tris[o + 1], tris[o + 2]);
    _tri.b.set(tris[o + 3], tris[o + 4], tris[o + 5]);
    _tri.c.set(tris[o + 6], tris[o + 7], tris[o + 8]);
    _tri.closestPointToPoint(p, _q);
    const d = _q.distanceToSquared(p);
    if (d < best) {
      best = d;
      out.copy(_q);
    }
  }
  return { q: out, d: Math.sqrt(best), sampled: step > 1 };
}

function closestOnPolyline(p: THREE.Vector3, pts: THREE.Vector3[]) {
  if (pts.length === 1) return { q: pts[0].clone(), d: p.distanceTo(pts[0]) };
  let best = Infinity;
  let q = pts[0].clone();
  const seg = new THREE.Line3();
  const tmp = new THREE.Vector3();
  for (let i = 1; i < pts.length; i++) {
    seg.set(pts[i - 1], pts[i]);
    seg.closestPointToPoint(p, true, tmp);
    const d = tmp.distanceTo(p);
    if (d < best) {
      best = d;
      q = tmp.clone();
    }
  }
  return { q, d: best };
}

/** Closest point on an entity's actual geometry. */
function closestOn(w: WorldEntity, p: THREE.Vector3) {
  if (w.triangles) return closestOnTriangles(p, w.triangles);
  if (w.kind === 'edge') return { ...closestOnPolyline(p, w.points), sampled: false };
  return { q: w.points[0].clone(), d: p.distanceTo(w.points[0]), sampled: false };
}

function samplePoints(w: WorldEntity, max: number) {
  if (w.kind === 'edge' && w.points.length > 1) {
    // include segment midpoints so straight edges are covered along their length
    const out: THREE.Vector3[] = [];
    const step = Math.max(1, Math.floor(w.points.length / max));
    for (let i = 0; i < w.points.length; i += step) {
      out.push(w.points[i]);
      if (i + 1 < w.points.length) {
        for (let k = 1; k < 8; k++) out.push(w.points[i].clone().lerp(w.points[i + 1], k / 8));
      }
    }
    return out;
  }
  const step = Math.max(1, Math.floor(w.points.length / max));
  return w.points.filter((_, i) => i % step === 0);
}

/** Minimum distance between two entities: points of each against the real geometry of the other. */
function closestBetween(A: WorldEntity, B: WorldEntity) {
  let best = { a: A.center.clone(), b: B.center.clone(), d: Infinity, sampled: false };
  for (const p of samplePoints(A, 400)) {
    const r = closestOn(B, p);
    if (r.d < best.d) best = { a: p.clone(), b: r.q.clone(), d: r.d, sampled: r.sampled };
  }
  for (const p of samplePoints(B, 400)) {
    const r = closestOn(A, p);
    if (r.d < best.d) best = { a: r.q.clone(), b: p.clone(), d: r.d, sampled: r.sampled };
  }
  // refine once: closest on each side from the other's best point
  for (let i = 0; i < 3; i++) {
    const ra = closestOn(A, best.b);
    const rb = closestOn(B, ra.q);
    if (rb.d < best.d - 1e-12) best = { a: ra.q.clone(), b: rb.q.clone(), d: rb.d, sampled: best.sampled };
    else break;
  }
  return best;
}

function insideFace(w: WorldEntity, p: THREE.Vector3, tol: number) {
  return !!w.triangles && closestOnTriangles(p, w.triangles).d <= tol;
}

function sizeOf(w: WorldEntity) {
  const b = new THREE.Box3().setFromPoints(w.points);
  return b.getSize(new THREE.Vector3()).length() || 1;
}

function arcBetween(center: THREE.Vector3, u: THREE.Vector3, v: THREE.Vector3, radius: number): AngleArc {
  const uu = u.clone().normalize();
  const vv = v.clone().normalize();
  return { center: center.clone(), u: uu, v: vv, angle: Math.acos(THREE.MathUtils.clamp(uu.dot(vv), -1, 1)), radius };
}

export function arcPoint(a: AngleArc, t: number) {
  const th = a.angle * t;
  const w = a.v.clone().sub(a.u.clone().multiplyScalar(a.u.dot(a.v)));
  if (w.lengthSq() < 1e-12) return a.center.clone().addScaledVector(a.u, a.radius);
  w.normalize();
  return a.center
    .clone()
    .addScaledVector(a.u, Math.cos(th) * a.radius)
    .addScaledVector(w, Math.sin(th) * a.radius);
}

/** direction from `from` towards `to`, kept perpendicular to `axis` */
function perpTowards(from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3) {
  const d = to.clone().sub(from);
  d.addScaledVector(axis, -d.dot(axis));
  return d.lengthSq() > 1e-18 ? d.normalize() : null;
}

export function describeOne(w: WorldEntity, fmtLen: (v: number) => string, toModel: (p: THREE.Vector3) => THREE.Vector3): MeasureOutcome {
  const lines: ResultLine[] = [];
  if (w.kind === 'vertex' || w.kind === 'point' || w.kind === 'centre') {
    const p = toModel(w.points[0]);
    if (w.kind === 'centre' && w.arc) lines.push({ label: w.arc.full ? 'Diametro' : 'Diametro (arco)', value: 'Ø ' + fmtLen(w.arc.r * 2) });
    lines.push({ label: 'X', value: fmtLen(p.x) }, { label: 'Y', value: fmtLen(p.y) }, { label: 'Z', value: fmtLen(p.z) });
    if (w.kind === 'centre' && w.arc) return { main: 'Ø ' + fmtLen(w.arc.r * 2), lines, labelAt: w.center, circle: { c: w.arc.c, n: w.arc.n, r: w.arc.r } };
    return { main: null, lines };
  }
  if (w.kind === 'axis') {
    lines.push({ label: 'Diametro del foro', value: 'Ø ' + fmtLen((w.radius ?? 0) * 2) });
    return { main: 'Ø ' + fmtLen((w.radius ?? 0) * 2), lines, labelAt: w.center, circle: w.circle };
  }
  if (w.kind === 'edge') {
    if (w.arc) {
      lines.push({ label: 'Diametro', value: 'Ø ' + fmtLen(w.arc.r * 2) }, { label: 'Raggio', value: fmtLen(w.arc.r) });
      lines.push({ label: w.arc.full ? 'Circonferenza' : 'Lunghezza arco', value: fmtLen(w.length!) });
      // a full circle is labelled with its diameter, an arc with its radius
      const main = w.arc.full ? 'Ø ' + fmtLen(w.arc.r * 2) : 'R ' + fmtLen(w.arc.r);
      return { main, lines, labelAt: w.center, circle: { c: w.arc.c, n: w.arc.n, r: w.arc.r } };
    }
    lines.push({ label: 'Lunghezza', value: fmtLen(w.length!) });
    lines.push({ label: 'Tipo', value: w.line ? 'Rettilineo' : 'Curvo' });
    return { main: fmtLen(w.length!), lines, labelAt: w.center };
  }
  lines.push({ label: 'Area', value: fmtArea(w.area!) });
  lines.push({ label: 'Tipo', value: w.plane ? 'Piana' : 'Curva' });
  return { main: fmtArea(w.area!), lines, labelAt: w.center };
}

export function fmtArea(a: number) {
  const f = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 });
  if (a >= 1e6) return `${f.format(a / 1e6)} m²`;
  if (a >= 100) return `${f.format(a / 100)} cm²`;
  return `${f.format(a)} mm²`;
}

/** Distance and angle between two picked entities (world space), with where to draw the dimension. */
export function measurePair(A: WorldEntity, B: WorldEntity, fmtLen: (v: number) => string, toModel: (p: THREE.Vector3) => THREE.Vector3): MeasureOutcome {
  const lines: ResultLine[] = [];
  const pointLike = (w: WorldEntity) => w.kind === 'vertex' || w.kind === 'point' || w.kind === 'centre';
  const refPoint = (w: WorldEntity) => (w.arc ? w.arc.c : pointLike(w) ? w.points[0] : null);
  const span = Math.max(sizeOf(A), sizeOf(B));
  const tol = span * 1e-4 + 1e-6;
  const deltas = (a: THREE.Vector3, b: THREE.Vector3) => {
    const ma = toModel(a), mb = toModel(b);
    lines.push({ label: 'ΔX · ΔY · ΔZ', value: `${fmtLen(Math.abs(mb.x - ma.x))} · ${fmtLen(Math.abs(mb.y - ma.y))} · ${fmtLen(Math.abs(mb.z - ma.z))}` });
  };
  const dist = (a: THREE.Vector3, b: THREE.Vector3, label: string): MeasureOutcome => {
    const d = a.distanceTo(b);
    lines.unshift({ label, value: fmtLen(d) });
    if (d > 0) deltas(a, b);
    return { main: fmtLen(d), lines, from: a.clone(), to: b.clone(), labelAt: a.clone().add(b).multiplyScalar(0.5) };
  };
  const angle = (arc: AngleArc, extra: ResultLine[]): MeasureOutcome => {
    const deg = arc.angle * DEG;
    lines.push({ label: 'Angolo', value: fmtDeg(deg) }, ...extra);
    return { main: fmtDeg(deg), lines, arc, labelAt: arcPoint(arc, 0.5).addScaledVector(arcPoint(arc, 0.5).sub(arc.center).normalize(), arc.radius * 0.15) };
  };

  const nA = A.plane?.n ?? null, nB = B.plane?.n ?? null;
  const dA = A.line?.d ?? null, dB = B.line?.d ?? null;

  // ---- two flat faces ----
  if (nA && nB) {
    const cos = Math.abs(nA.dot(nB));
    if (Math.acos(Math.min(1, cos)) * DEG < PARALLEL_DEG) {
      const signed = nA.dot(B.plane!.p.clone().sub(A.plane!.p));
      // put the dimension where the two faces overlap, perpendicular to both
      let a: THREE.Vector3 | null = null, b: THREE.Vector3 | null = null;
      const fB = B.center.clone().addScaledVector(nA, -signed);
      // first choice: halfway between the two faces' centres, if both faces are there
      const midA = A.center.clone().add(B.center).multiplyScalar(0.5);
      midA.addScaledVector(nA, -nA.dot(midA.clone().sub(A.plane!.p)));
      const midB = midA.clone().addScaledVector(nA, signed);
      if (insideFace(A, midA, tol) && insideFace(B, midB, tol)) (a = midA), (b = midB);
      if (!a && insideFace(A, fB, tol)) (a = fB), (b = B.center.clone());
      if (!a) {
        const gA = A.center.clone().addScaledVector(nA, signed);
        if (insideFace(B, gA, tol)) (a = A.center.clone()), (b = gA);
      }
      if (!a) {
        for (const p of samplePoints(B, 300)) {
          const f = p.clone().addScaledVector(nA, -signed);
          if (insideFace(A, f, tol)) {
            a = f;
            b = p.clone();
            break;
          }
        }
      }
      if (!a) (a = fB), (b = B.center.clone());
      return dist(a!, b!, 'Facce parallele, distanza');
    }
    // angle at the line where the two planes meet
    const d = nA.clone().cross(nB);
    const dd = d.lengthSq();
    const hA = nA.dot(A.plane!.p), hB = nB.dot(B.plane!.p);
    const x0 = nB.clone().cross(d).multiplyScalar(hA).add(d.clone().cross(nA).multiplyScalar(hB)).divideScalar(dd);
    const axis = d.clone().normalize();
    const mid = A.center.clone().add(B.center).multiplyScalar(0.5);
    const X = x0.clone().addScaledVector(axis, axis.dot(mid.clone().sub(x0)));
    const u = perpTowards(X, A.center, axis) ?? nB.clone().cross(axis).normalize();
    const v = perpTowards(X, B.center, axis) ?? nA.clone().cross(axis).normalize();
    const radius = Math.max(Math.min(X.distanceTo(A.center), X.distanceTo(B.center)) * 0.6, span * 0.05);
    const arc = arcBetween(X, u, v, radius);
    const deg = arc.angle * DEG;
    const gap = closestBetween(A, B);
    const extra: ResultLine[] = [{ label: 'Inclinazione', value: fmtDeg(Math.min(deg, 180 - deg)) }];
    if (gap.d > tol) extra.push({ label: 'Distanza minima', value: fmtLen(gap.d) });
    return angle(arc, extra);
  }

  // ---- two straight edges ----
  if (dA && dB) {
    const cos = Math.abs(dA.dot(dB));
    const a0 = A.line!.p, b0 = B.line!.p;
    const aMid = A.center, bMid = B.center;
    if (Math.acos(Math.min(1, cos)) * DEG < PARALLEL_DEG) {
      const axes = A.kind === 'axis' && B.kind === 'axis';
      const par = axes ? 'Interasse' : A.kind === 'axis' || B.kind === 'axis' ? 'Asse parallelo, distanza' : 'Spigoli paralleli, distanza';
      const tB = bMid.clone().sub(a0).dot(dA);
      if (tB >= -tol && tB <= A.line!.len + tol) return dist(a0.clone().addScaledVector(dA, tB), bMid.clone(), par);
      const tA = aMid.clone().sub(b0).dot(dB);
      if (tA >= -tol && tA <= B.line!.len + tol) return dist(aMid.clone(), b0.clone().addScaledVector(dB, tA), par);
      return dist(a0.clone().addScaledVector(dA, tB), bMid.clone(), axes ? 'Interasse' : par + ' (tra le rette)');
    }
    // closest points of the two infinite lines
    const r = a0.clone().sub(b0);
    const b = dA.dot(dB), dd = dA.dot(r), e = dB.dot(r);
    const den = 1 - b * b;
    const s = (b * e - dd) / den, t = (e - b * dd) / den;
    const pA = a0.clone().addScaledVector(dA, s), pB = b0.clone().addScaledVector(dB, t);
    const skew = pA.distanceTo(pB);
    const X = pA.clone().add(pB).multiplyScalar(0.5);
    const u = aMid.distanceTo(X) > tol ? aMid.clone().sub(X).normalize() : dA.clone();
    let v = bMid.distanceTo(X) > tol ? bMid.clone().sub(X).normalize() : dB.clone();
    if (skew > tol) v = v.addScaledVector(dA.clone().cross(dB).normalize(), -v.dot(dA.clone().cross(dB).normalize())).normalize();
    const radius = Math.max(Math.min(aMid.distanceTo(X), bMid.distanceTo(X)) * 0.6, span * 0.05);
    const extra: ResultLine[] = [];
    if (skew > tol) extra.push({ label: 'Spigoli sghembi, distanza', value: fmtLen(skew) });
    const out = angle(arcBetween(X, u, v, radius), extra);
    if (skew > tol) {
      out.from = pA;
      out.to = pB;
    }
    return out;
  }

  // ---- straight edge and flat face ----
  if ((dA && nB) || (dB && nA)) {
    const line = dA ? A : B;
    const plane = dA ? B : A;
    const d = line.line!.d, n = plane.plane!.n;
    const sin = Math.abs(d.dot(n));
    if (Math.asin(Math.min(1, sin)) * DEG < PARALLEL_DEG) {
      const p = line.center;
      const h = n.dot(p.clone().sub(plane.plane!.p));
      const out = dist(p.clone().addScaledVector(n, -h), p.clone(), 'Spigolo parallelo alla faccia, distanza');
      if (line === A) [out.from, out.to] = [out.to, out.from];
      return out;
    }
    const p0 = line.line!.p;
    const tHit = n.dot(plane.plane!.p.clone().sub(p0)) / d.dot(n);
    const X = p0.clone().addScaledVector(d, tHit);
    const u = line.center.distanceTo(X) > tol ? line.center.clone().sub(X).normalize() : d.clone();
    const proj = u.clone().addScaledVector(n, -u.dot(n));
    const v = proj.lengthSq() > 1e-12 ? proj.normalize() : perpTowards(X, plane.center, n) ?? u;
    const radius = Math.max(line.center.distanceTo(X) * 0.6, span * 0.05);
    const gap = closestBetween(A, B);
    const extra: ResultLine[] = [];
    if (gap.d > tol) extra.push({ label: 'Distanza minima', value: fmtLen(gap.d) });
    return angle(line === A ? arcBetween(X, u, v, radius) : arcBetween(X, v, u, radius), extra);
  }

  // ---- vertices, points and circle centres ----
  const rA = refPoint(A), rB = refPoint(B);
  if (rA && rB) {
    const out = dist(rA.clone(), rB.clone(), A.arc || B.arc ? 'Distanza in linea retta (tra i centri)' : 'Distanza in linea retta');
    out.ortho = { a: rA.clone(), b: rB.clone() };
    const ma = toModel(rA), mb = toModel(rB);
    out.lines = out.lines.filter((l) => !l.label.startsWith('ΔX'));
    out.lines.push({ label: 'Lungo X', value: fmtLen(Math.abs(mb.x - ma.x)) }, { label: 'Lungo Y', value: fmtLen(Math.abs(mb.y - ma.y)) }, { label: 'Lungo Z', value: fmtLen(Math.abs(mb.z - ma.z)) });
    return out;
  }
  if ((rA && B.plane) || (rB && A.plane)) {
    const p = (rA ?? rB)!;
    const face = rA ? B : A;
    const h = face.plane!.n.dot(p.clone().sub(face.plane!.p));
    const foot = p.clone().addScaledVector(face.plane!.n, -h);
    const what = (rA ? A : B).arc ? 'centro' : 'punto';
    let out: MeasureOutcome;
    if (insideFace(face, foot, tol)) out = dist(foot, p.clone(), `Distanza ${what}–faccia`);
    else {
      const c = closestOn(face, p);
      out = dist(c.q, p.clone(), `Distanza ${what}–faccia`);
      lines.push({ label: 'Dal piano della faccia', value: fmtLen(Math.abs(h)) });
    }
    if (rA) [out.from, out.to] = [out.to, out.from];
    return out;
  }
  if ((rA && B.line) || (rB && A.line)) {
    const p = (rA ?? rB)!;
    const e = rA ? B : A;
    const l = e.line!;
    const t = p.clone().sub(l.p).dot(l.d);
    const onSeg = t >= -tol && t <= l.len + tol;
    const q = l.p.clone().addScaledVector(l.d, THREE.MathUtils.clamp(t, 0, l.len));
    const out = dist(rA ? p.clone() : q, rA ? q : p.clone(), onSeg ? 'Distanza dallo spigolo' : 'Distanza dall’estremo dello spigolo');
    if (!onSeg) lines.push({ label: 'Dalla retta dello spigolo', value: fmtLen(p.distanceTo(l.p.clone().addScaledVector(l.d, t))) });
    return out;
  }

  // ---- anything else: true minimum distance on the geometry ----
  const cp = closestBetween(A, B);
  const out = dist(cp.a, cp.b, cp.sampled ? 'Distanza minima (approssimata)' : 'Distanza minima');
  const axA = A.plane ? A.plane.n : A.arc ? A.arc.n : null;
  const axB = B.plane ? B.plane.n : B.arc ? B.arc.n : null;
  if (axA && axB) lines.push({ label: 'Angolo tra gli assi', value: fmtDeg(Math.acos(THREE.MathUtils.clamp(Math.abs(axA.dot(axB)), 0, 1)) * DEG) });
  return out;
}
