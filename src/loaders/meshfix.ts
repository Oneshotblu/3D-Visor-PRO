// Repair of flat faces that OpenCascade triangulated wrongly (e.g. a face whose boundary in the
// file crosses itself): such a face can cover a hole and leave gaps elsewhere. The face is rebuilt
// from the edges of the neighbouring faces that lie on its plane; each piece is kept only where
// the solid really has material just below the plane and nothing just above it.
import * as THREE from 'three';

export interface FixMesh {
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
  brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
}

type V3 = [number, number, number];

interface Ctx {
  pos: number[];
  tris: number[][]; // per face: list of triangles as [a,b,c] vertex ids (welded)
  wpos: V3[]; // welded positions
  diag: number;
}

function weld(m: FixMesh): Ctx | null {
  const p = m.attributes.position.array;
  const idx = m.index.array;
  const faces = m.brep_faces;
  if (!faces || !faces.length || idx.length < 3) return null;
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], p[i + c]); mx[c] = Math.max(mx[c], p[i + c]); }
  const diag = Math.hypot(mx[0] - mn[0], mx[1] - mn[1], mx[2] - mn[2]) || 1;
  const eps = diag * 1e-7;
  const map = new Map<string, number>();
  const wpos: V3[] = [];
  const wid = new Int32Array(p.length / 3);
  for (let i = 0; i < p.length / 3; i++) {
    const k = `${Math.round(p[i * 3] / eps)},${Math.round(p[i * 3 + 1] / eps)},${Math.round(p[i * 3 + 2] / eps)}`;
    let v = map.get(k);
    if (v === undefined) {
      v = wpos.length;
      map.set(k, v);
      wpos.push([p[i * 3], p[i * 3 + 1], p[i * 3 + 2]]);
    }
    wid[i] = v;
  }
  const tris: number[][] = faces.map((f) => {
    const out: number[] = [];
    for (let t = f.first; t <= f.last; t++) out.push(wid[idx[t * 3]], wid[idx[t * 3 + 1]], wid[idx[t * 3 + 2]]);
    return out;
  });
  return { pos: p, tris, wpos, diag };
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);

/** plane of a face if it is flat: unit normal (area weighted, outward as triangulated) and offset */
function planeOf(ctx: Ctx, f: number): { n: V3; d: number } | null {
  const t = ctx.tris[f];
  if (t.length < 3) return null;
  let n: V3 = [0, 0, 0];
  for (let i = 0; i < t.length; i += 3) {
    const c = cross(sub(ctx.wpos[t[i + 1]], ctx.wpos[t[i]]), sub(ctx.wpos[t[i + 2]], ctx.wpos[t[i]]));
    n = [n[0] + c[0], n[1] + c[1], n[2] + c[2]];
  }
  const l = len(n);
  if (l === 0) return null;
  n = [n[0] / l, n[1] / l, n[2] / l];
  const d = dot(n, ctx.wpos[t[0]]);
  const tol = ctx.diag * 2e-6;
  for (const v of t) if (Math.abs(dot(n, ctx.wpos[v]) - d) > tol) return null;
  return { n, d };
}

/** faces with edges that do not match the neighbours (free edges, or a face on both sides of an edge) */
function suspectFaces(ctx: Ctx): Map<number, number> {
  const ec = new Map<string, number[]>();
  ctx.tris.forEach((t, f) => {
    for (let i = 0; i < t.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const a = t[i + k], b = t[i + ((k + 1) % 3)];
        if (a === b) continue;
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        const l = ec.get(key);
        if (l) l.push(f);
        else ec.set(key, [f]);
      }
  });
  const bad = new Map<number, number>();
  for (const l of ec.values()) {
    if (l.length === 1) bad.set(l[0], (bad.get(l[0]) || 0) + 1);
    else if (l.length > 2) {
      const seen = new Set<number>();
      for (const f of l) {
        if (seen.has(f)) bad.set(f, (bad.get(f) || 0) + 1);
        seen.add(f);
      }
    }
  }
  return bad;
}

/** parity test: is point q inside the solid made by the given triangles? */
function inside(ctx: Ctx, q: V3, dir: V3, skip: Set<number>) {
  let count = 0;
  ctx.tris.forEach((t, f) => {
    if (skip.has(f)) return;
    for (let i = 0; i < t.length; i += 3) {
      const a = ctx.wpos[t[i]], b = ctx.wpos[t[i + 1]], c = ctx.wpos[t[i + 2]];
      const e1 = sub(b, a), e2 = sub(c, a);
      const h = cross(dir, e2);
      const det = dot(e1, h);
      if (Math.abs(det) < 1e-14) continue;
      const s = sub(q, a);
      const u = dot(s, h) / det;
      if (u < 0 || u > 1) continue;
      const qq = cross(s, e1);
      const v = dot(dir, qq) / det;
      if (v < 0 || u + v > 1) continue;
      if (dot(e2, qq) / det > 1e-9) count++;
    }
  });
  return count % 2 === 1;
}

function area2(poly: THREE.Vector2[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInPoly(pt: THREE.Vector2, poly: THREE.Vector2[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) c = !c;
  }
  return c;
}

/** Rebuild one flat face. Returns new triangles (welded vertex ids into newPos) or null. */
function rebuildFace(ctx: Ctx, f: number, pl: { n: V3; d: number }): V3[][] | null {
  const tol = ctx.diag * 2e-6;
  const onPlane = (v: number) => Math.abs(dot(pl.n, ctx.wpos[v]) - pl.d) <= tol;
  // faces on the same plane facing the same way keep their own triangles
  const group = new Set<number>([f]);
  const keepCoplanar: number[] = [];
  ctx.tris.forEach((t, g) => {
    if (g === f || !t.length) return;
    const p2 = planeOf(ctx, g);
    if (p2 && dot(p2.n, pl.n) > 0.9999 && Math.abs(p2.d - pl.d) <= tol) keepCoplanar.push(g);
  });
  // edges of the other faces lying on the plane
  const edges = new Map<string, [number, number]>();
  ctx.tris.forEach((t, g) => {
    if (group.has(g)) return;
    for (let i = 0; i < t.length; i += 3)
      for (let k = 0; k < 3; k++) {
        const a = t[i + k], b = t[i + ((k + 1) % 3)];
        if (a === b || !onPlane(a) || !onPlane(b)) continue;
        const key = a < b ? `${a}_${b}` : `${b}_${a}`;
        edges.set(key, [a, b]);
      }
  });
  if (edges.size < 3) return null;
  // 2D frame on the plane
  const n = pl.n;
  const ref: V3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  let ux = cross(n, ref);
  const lu = len(ux);
  ux = [ux[0] / lu, ux[1] / lu, ux[2] / lu];
  const uy = cross(n, ux);
  const to2 = (v: number) => new THREE.Vector2(dot(ctx.wpos[v], ux), dot(ctx.wpos[v], uy));
  // half-edge structure: faces traced with the area on the left
  const out = new Map<number, number[]>();
  for (const [a, b] of edges.values()) {
    (out.get(a) ?? out.set(a, []).get(a)!).push(b);
    (out.get(b) ?? out.set(b, []).get(b)!).push(a);
  }
  const ang = (a: number, b: number) => {
    const p = to2(a), q = to2(b);
    return Math.atan2(q.y - p.y, q.x - p.x);
  };
  for (const [a, l] of out) l.sort((x, y) => ang(a, x) - ang(a, y));
  const used = new Set<string>();
  const cycles: number[][] = [];
  for (const [a, l] of out)
    for (const b of l) {
      if (used.has(`${a}>${b}`)) continue;
      const cyc: number[] = [];
      let x = a, y = b, guard = 0;
      while (!used.has(`${x}>${y}`) && guard++ < 200000) {
        used.add(`${x}>${y}`);
        cyc.push(x);
        const ly = out.get(y)!;
        const ti = ly.indexOf(x);
        const z = ly[(ti - 1 + ly.length) % ly.length];
        x = y;
        y = z;
      }
      if (cyc.length >= 3) cycles.push(cyc);
    }
  const polys = cycles.map((c) => ({ ids: c, pts: c.map(to2) })).map((c) => ({ ...c, area: area2(c.pts) }));
  const minArea = (ctx.diag * 1e-5) ** 2;
  const outers = polys.filter((c) => c.area > minArea);
  const holes = polys.filter((c) => c.area < -minArea);
  const cellHoles: THREE.Vector2[][][] = outers.map(() => []);
  for (const h of holes) {
    let best = -1;
    for (let i = 0; i < outers.length; i++) {
      const o = outers[i];
      if (o.ids.includes(h.ids[0])) continue; // same component
      if (pointInPoly(h.pts[0], o.pts) && (best < 0 || o.area < outers[best].area)) best = i;
    }
    if (best >= 0) cellHoles[best].push(h.pts);
  }
  // triangles of the coplanar faces we keep, to skip cells they already cover
  const keepTris2 = keepCoplanar.flatMap((g) => {
    const t = ctx.tris[g];
    const res: THREE.Vector2[][] = [];
    for (let i = 0; i < t.length; i += 3) res.push([to2(t[i]), to2(t[i + 1]), to2(t[i + 2])]);
    return res;
  });
  const inKeep = (p: THREE.Vector2) => keepTris2.some((tr) => pointInPoly(p, tr));
  const skip = new Set<number>([f]);
  const eps = ctx.diag * 2e-5;
  const dirIn = (() => {
    const a = 0.3721;
    return [ux[0] * Math.cos(a) + uy[0] * Math.sin(a), ux[1] * Math.cos(a) + uy[1] * Math.sin(a), ux[2] * Math.cos(a) + uy[2] * Math.sin(a)] as V3;
  })();
  const result: V3[][] = [];
  outers.forEach((o, i) => {
    const tri = THREE.ShapeUtils.triangulateShape(o.pts, cellHoles[i]);
    if (!tri.length) return;
    const all = [...o.pts, ...cellHoles[i].flat()];
    // a representative point: centre of the largest triangle
    let bestT = tri[0], bestA = -1;
    for (const t of tri) {
      const ar = Math.abs(area2([all[t[0]], all[t[1]], all[t[2]]]));
      if (ar > bestA) {
        bestA = ar;
        bestT = t;
      }
    }
    const c2 = new THREE.Vector2().add(all[bestT[0]]).add(all[bestT[1]]).add(all[bestT[2]]).multiplyScalar(1 / 3);
    if (inKeep(c2)) return;
    const c3: V3 = [ux[0] * c2.x + uy[0] * c2.y + n[0] * pl.d, ux[1] * c2.x + uy[1] * c2.y + n[1] * pl.d, ux[2] * c2.x + uy[2] * c2.y + n[2] * pl.d];
    const below: V3 = [c3[0] - n[0] * eps, c3[1] - n[1] * eps, c3[2] - n[2] * eps];
    const above: V3 = [c3[0] + n[0] * eps, c3[1] + n[1] * eps, c3[2] + n[2] * eps];
    if (!inside(ctx, below, dirIn, skip) || inside(ctx, above, dirIn, skip)) return;
    const back = (p: THREE.Vector2): V3 => [ux[0] * p.x + uy[0] * p.y + n[0] * pl.d, ux[1] * p.x + uy[1] * p.y + n[1] * pl.d, ux[2] * p.x + uy[2] * p.y + n[2] * pl.d];
    for (const t of tri) {
      const A = back(all[t[0]]), B = back(all[t[1]]), C = back(all[t[2]]);
      // orientation like the original face
      const nn = cross(sub(B, A), sub(C, A));
      result.push(dot(nn, n) >= 0 ? [A, B, C] : [A, C, B]);
    }
  });
  return result.length ? result : null;
}

function countBadEdges(ctx: Ctx) {
  let n = 0;
  for (const v of suspectFaces(ctx).values()) n += v;
  return n;
}

/** Repairs the flat faces of one mesh in place. Returns how many faces were rebuilt. */
export function repairFlatFaces(m: FixMesh): number {
  const p = m.attributes.position.array;
  if (p.length / 3 > 400000 || !m.brep_faces) return 0;
  let ctx = weld(m);
  if (!ctx) return 0;
  let repaired = 0;
  const tried = new Set<number>();
  for (let round = 0; round < 8; round++) {
    const bad = [...suspectFaces(ctx).entries()].filter(([f]) => !tried.has(f) && planeOf(ctx!, f)).sort((a, b) => b[1] - a[1]);
    if (!bad.length) break;
    const [f] = bad[0];
    tried.add(f);
    const pl = planeOf(ctx, f)!;
    const before = countBadEdges(ctx);
    const tris = rebuildFace(ctx, f, pl);
    if (!tris) continue;
    // try it on a copy of the welded mesh and keep it only if the mesh fits together better
    const wpos = ctx.wpos.slice();
    const vid = new Map<string, number>();
    const tol = ctx.diag * 1e-7;
    const idOf = (v: V3) => {
      const k = `${Math.round(v[0] / tol)},${Math.round(v[1] / tol)},${Math.round(v[2] / tol)}`;
      let i = vid.get(k);
      if (i === undefined) {
        // reuse the existing welded vertex when it is the same point
        i = wpos.findIndex((w) => Math.abs(w[0] - v[0]) <= tol * 4 && Math.abs(w[1] - v[1]) <= tol * 4 && Math.abs(w[2] - v[2]) <= tol * 4);
        if (i < 0) {
          i = wpos.length;
          wpos.push(v);
        }
        vid.set(k, i);
      }
      return i;
    };
    const newTris = tris.flatMap((t) => t.map(idOf));
    const trial: Ctx = { ...ctx, wpos, tris: ctx.tris.map((t, g) => (g === f ? newTris : t)) };
    if (countBadEdges(trial) >= before) continue;
    ctx = trial;
    repaired++;
  }
  if (!repaired) return 0;
  // write the mesh back: every face keeps its range, repaired faces get flat normals
  const pos: number[] = [], nor: number[] = [], index: number[] = [];
  const srcN = m.attributes.normal?.array;
  const newFaces: NonNullable<FixMesh['brep_faces']> = [];
  const orig = weld(m)!; // to know which faces changed
  ctx.tris.forEach((t, f) => {
    const first = index.length / 3;
    const changed = t !== orig.tris[f] && t.join(',') !== orig.tris[f].join(',');
    const pl = changed ? planeOf(ctx, f) : null;
    if (!changed) {
      const ff = m.brep_faces![f];
      for (let tt = ff.first; tt <= ff.last; tt++)
        for (let k = 0; k < 3; k++) {
          const vi = m.index.array[tt * 3 + k];
          index.push(pos.length / 3);
          pos.push(p[vi * 3], p[vi * 3 + 1], p[vi * 3 + 2]);
          if (srcN) nor.push(srcN[vi * 3], srcN[vi * 3 + 1], srcN[vi * 3 + 2]);
        }
    } else {
      for (const v of t) {
        index.push(pos.length / 3);
        const w = ctx.wpos[v];
        pos.push(w[0], w[1], w[2]);
        if (srcN) nor.push(pl ? pl.n[0] : 0, pl ? pl.n[1] : 0, pl ? pl.n[2] : 1);
      }
    }
    const last = index.length / 3 - 1;
    newFaces.push({ first, last, color: m.brep_faces![f].color });
  });
  m.attributes.position.array = pos;
  if (srcN) m.attributes.normal!.array = nor;
  m.index.array = index;
  m.brep_faces = newFaces;
  return repaired;
}
