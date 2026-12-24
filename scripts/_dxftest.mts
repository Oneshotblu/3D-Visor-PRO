// node --experimental-strip-types --no-warnings scripts/_dxftest.mts
import assert from 'node:assert';
import fs from 'node:fs';
import { register } from 'node:module';
import * as THREE from 'three';
import { FIT_TOL, writeDxf } from '../src/drawing/writers.ts';
import { extractEdges, projectView, type DrawingInput, type ViewId } from '../src/drawing/project.ts';
import { layoutSheet, NO_MOVES } from '../src/drawing/sheet.ts';
import { chainSegments, type Axis, contourArea, fitContour, nestingDepth, planeFor, planeFrom, sliceTriangles, writeContoursDxf, type Contour, type Ent } from '../src/drawing/contours.ts';

type P2 = [number, number];
type V3 = [number, number, number];
const near = (a: number, b: number, e: number, msg: string) => assert.ok(Math.abs(a - b) <= e, `${msg}: ${a} vs ${b}`);

// --- meshes (loose triangles, 9 numbers each) ---
const tri = (a: V3, b: V3, c: V3) => [...a, ...b, ...c];
const quad = (a: V3, b: V3, c: V3, d: V3) => [...tri(a, b, c), ...tri(a, c, d)];
const box = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) => {
  const p = (i: number): V3 => [i & 1 ? x1 : x0, i & 2 ? y1 : y0, i & 4 ? z1 : z0];
  return [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]].flatMap(([a, b, c, d]) => quad(p(a), p(b), p(c), p(d)));
};
/** side walls of the prism over a closed polygon (enough for a section between z0 and z1) */
const walls = (poly: P2[], z0: number, z1: number) =>
  poly.flatMap((a, i) => {
    const b = poly[(i + 1) % poly.length];
    return quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1]);
  });
const ngon = (cx: number, cy: number, r: number, n: number): P2[] => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
/** rectangle w x h from (0,0) with rounded corners; `n` points per quarter (tangent points included) */
const rounded = (w: number, h: number, r: number, n: number): P2[] => {
  const out: P2[] = [];
  const corners: [number, number, number][] = [[w - r, r, -90], [w - r, h - r, 0], [r, h - r, 90], [r, r, 180]];
  for (const [cx, cy, a0] of corners) for (let i = 0; i < n; i++) {
    const a = ((a0 + (90 * i) / (n - 1)) * Math.PI) / 180;
    out.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return out;
};

const sectionZ = (mesh: number[], z: number, tol: number) => {
  const cs = chainSegments(sliceTriangles(mesh, planeFor('Z', z)));
  return { cs, ents: cs.map((c) => fitContour(c, tol)) };
};
const len = (e: Ent) => (e.type === 'line' ? Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]) : 0);
const count = (es: Ent[], t: string) => es.filter((e) => e.type === t).length;
const span = (e: Ent) => (e.type === 'arc' ? (((e.end - e.start) % 360) + 360) % 360 : NaN);
const ends = (e: Ent): P2[] => {
  if (e.type === 'line') return [e.a, e.b];
  if (e.type === 'circle') return [];
  return [e.start, e.end].map((a): P2 => [e.c[0] + e.r * Math.cos((a * Math.PI) / 180), e.c[1] + e.r * Math.sin((a * Math.PI) / 180)]);
};
/** consecutive entities touch (and the last touches the first when closed) */
const continuous = (es: Ent[], closed: boolean, tol: number) => {
  for (let i = 0; i < es.length - (closed ? 0 : 1); i++) {
    const A = ends(es[i]), B = ends(es[(i + 1) % es.length]);
    const d = Math.min(...A.flatMap((a) => B.map((b) => Math.hypot(a[0] - b[0], a[1] - b[1]))));
    assert.ok(d <= tol, `entita ${i} e ${i + 1} non si toccano (${d})`);
  }
};

// 1 · cube 0..10 cut at z=5: one closed contour, 4 lines, perimeter 40
{
  const cube = box(0, 0, 0, 10, 10, 10);
  assert.strictEqual(cube.length, 12 * 9);
  const { cs, ents } = sectionZ(cube, 5, 0.01);
  assert.strictEqual(cs.length, 1);
  assert.ok(cs[0].closed);
  assert.strictEqual(ents[0].length, 4);
  assert.ok(ents[0].every((e) => e.type === 'line'));
  near(ents[0].reduce((s, e) => s + len(e), 0), 40, 1e-6, 'perimetro cubo');
  continuous(ents[0], true, 1e-6);
}
// 2 · cylinder r=5, 64 sides: one circle
{
  const { cs, ents } = sectionZ(walls(ngon(0, 0, 5, 64), 0, 10), 5, 0.05);
  assert.strictEqual(cs.length, 1);
  assert.strictEqual(ents[0].length, 1);
  const e = ents[0][0];
  assert.strictEqual(e.type, 'circle');
  if (e.type === 'circle') {
    near(e.r, 5, 0.05, 'raggio cilindro');
    near(e.c[0], 0, 0.01, 'centro x');
    near(e.c[1], 0, 0.01, 'centro y');
  }
}
// 3 · plate 40x20 with a hole r=4 (48 sides): outer 4 lines, hole 1 circle, areas of opposite size/sign
{
  const outer: P2[] = [[0, 0], [40, 0], [40, 20], [0, 20]];
  const { cs, ents } = sectionZ([...walls(outer, 0, 5), ...walls(ngon(20, 10, 4, 48), 0, 5)], 2.5, 0.05);
  assert.strictEqual(cs.length, 2);
  const [big, small] = Math.abs(contourArea(cs[0])) > Math.abs(contourArea(cs[1])) ? [0, 1] : [1, 0];
  assert.strictEqual(ents[big].length, 4);
  assert.ok(ents[big].every((e) => e.type === 'line'));
  assert.strictEqual(ents[small].length, 1);
  assert.strictEqual(ents[small][0].type, 'circle');
  assert.deepStrictEqual(nestingDepth(cs), cs.map((_, i) => (i === big ? 0 : 1)));
  near(Math.abs(contourArea(cs[big])), 800, 1e-6, 'area esterno');
  assert.ok(Math.abs(contourArea(cs[small])) < 51 && Math.abs(contourArea(cs[small])) > 49, 'area foro');
}
// 4 · rounded rectangle r=3, 8 points per quarter: 4 lines + 4 arcs of 90 degrees
{
  const poly = rounded(40, 20, 3, 8);
  const segs = poly.map((a, i): [P2, P2] => [a, poly[(i + 1) % poly.length]]);
  const cs = chainSegments(segs);
  assert.strictEqual(cs.length, 1);
  assert.ok(cs[0].closed);
  const es = fitContour(cs[0], 0.02);
  assert.strictEqual(count(es, 'line'), 4);
  assert.strictEqual(count(es, 'arc'), 4);
  for (const e of es) if (e.type === 'arc') {
    near(span(e), 90, 1, 'apertura arco');
    near(e.r, 3, 0.02, 'raggio arco');
  }
  continuous(es, true, 0.02);
  // the same shape reversed (clockwise) gives arcs with the same counter-clockwise angles
  const cw = fitContour({ pts: [...cs[0].pts].reverse(), closed: true }, 0.02);
  assert.strictEqual(count(cw, 'arc'), 4);
  for (const e of cw) if (e.type === 'arc') near(span(e), 90, 1, 'apertura arco (orario)');
  continuous(cw, true, 0.02);
  // a circular segment (arc + chord) is not a circle
  const d: P2[] = Array.from({ length: 12 }, (_, i): P2 => [5 * Math.cos((i * Math.PI) / 11), 5 * Math.sin((i * Math.PI) / 11)]);
  const ds = fitContour({ pts: d, closed: true }, 0.02);
  assert.ok(ds.every((e) => e.type !== 'circle') && count(ds, 'arc') === 1 && count(ds, 'line') === 1, 'segmento circolare');
  // open polyline: a line then an arc
  const open: P2[] = [[-10, 0], [0, 0], ...Array.from({ length: 6 }, (_, i): P2 => [5 * Math.sin((i * 15 * Math.PI) / 180), 5 - 5 * Math.cos((i * 15 * Math.PI) / 180)]).slice(1)];
  const oe = fitContour({ pts: open, closed: false }, 0.02);
  assert.deepStrictEqual(oe.map((e) => e.type), ['line', 'arc']);
}
// 5 · vertices exactly on the plane: no null segments, contour still closed
{
  const h = 5;
  const top: V3 = [0, 0, h], bot: V3 = [0, 0, -h];
  const eq: V3[] = [[h, 0, 0], [0, h, 0], [-h, 0, 0], [0, -h, 0]];
  const octa = eq.flatMap((a, i) => { const b = eq[(i + 1) % 4]; return [...tri(a, b, top), ...tri(b, a, bot)]; });
  const segs = sliceTriangles(octa, planeFor('Z', 0));
  assert.ok(segs.length >= 4);
  for (const [a, b] of segs) assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 1, 'segmento nullo');
  const cs = chainSegments(segs);
  assert.strictEqual(cs.length, 1);
  assert.ok(cs[0].closed);
  assert.strictEqual(cs[0].pts.length, 4);
  near(Math.abs(contourArea(cs[0])), 50, 1e-6, 'area rombo');
  // cube cut exactly on its top face: the outline, not doubled segments
  const top2 = sectionZ(box(0, 0, 0, 10, 10, 10), 10, 0.01);
  assert.strictEqual(top2.cs.length, 1);
  assert.ok(top2.cs[0].closed);
}
// 6 · DXF text
{
  const poly = ngon(0, 0, 25.4, 8);
  const dxf = writeContoursDxf(
    [
      { name: 'CONTORNI', color: 7, ents: [{ type: 'line', a: [0, 0], b: [10, 0] }, { type: 'arc', c: [0, 0], r: 5, start: 0, end: 90 }, { type: 'circle', c: [0, 0], r: 25.4 }] },
      { name: 'APERTI', color: 2, polylines: [{ pts: poly, closed: true }, { pts: poly.slice(0, 3), closed: false }] },
    ],
    'in',
  );
  for (const w of ['AC1009', '\r\nARC\r\n', 'CIRCLE', 'POLYLINE', 'VERTEX', 'SEQEND', 'LINE', 'CONTORNI', 'APERTI']) assert.ok(dxf.includes(w), 'manca ' + w);
  assert.ok(dxf.trimEnd().endsWith('EOF'));
  const lines = dxf.split('\r\n');
  const at = (name: string) => lines.indexOf(name, lines.indexOf('ENTITIES'));
  assert.strictEqual(lines[lines.indexOf('$INSUNITS') + 2], '1');
  const ci = at('CIRCLE');
  assert.strictEqual(lines[ci + 8 + 1], '40');
  const r = Number(lines[lines.indexOf('40', ci) + 1]);
  near(r, 1, 1e-9, 'raggio in pollici');
  const cm = writeContoursDxf([{ name: 'A', color: 7, ents: [{ type: 'circle', c: [0, 0], r: 25 }] }], 'cm');
  const cl = cm.split('\r\n');
  near(Number(cl[cl.indexOf('40', cl.indexOf('CIRCLE')) + 1]), 2.5, 1e-9, 'raggio in cm');
  assert.strictEqual(cl[cl.indexOf('$INSUNITS') + 2], '5');
}
// 7 · planeFrom with the Z normal gives the same section as planeFor('Z'); tilted plane keeps the perimeter
{
  const cube = box(0, 0, 0, 10, 10, 10);
  const a = chainSegments(sliceTriangles(cube, planeFor('Z', 5)));
  const b = chainSegments(sliceTriangles(cube, planeFrom([3, 3, 5], [0, 0, 1])));
  assert.strictEqual(b.length, 1);
  near(Math.abs(contourArea(a[0])), Math.abs(contourArea(b[0])), 1e-9, 'area planeFrom');
  const perim = (c: Contour) => c.pts.reduce((s, p, i) => s + Math.hypot(p[0] - c.pts[(i + 1) % c.pts.length][0], p[1] - c.pts[(i + 1) % c.pts.length][1]), 0);
  near(perim(a[0]), perim(b[0]), 1e-9, 'perimetro planeFrom');
  for (const [ax, n] of [['Y', [0, 1, 0]], ['X', [1, 0, 0]]] as [Axis, V3][]) {
    const p = planeFrom(ax === 'Y' ? [0, 5, 0] : [5, 0, 0], n);
    const q = planeFor(ax, 5);
    for (let i = 0; i < 3; i++) near(Math.abs(p.u[i]), Math.abs(q.u[i]), 1e-12, 'asse u ' + ax);
    const c = chainSegments(sliceTriangles(cube, p));
    near(perim(c[0]), 40, 1e-6, 'perimetro ' + ax);
  }
  // a plane that misses the model, and a real diagonal cut
  assert.deepStrictEqual(chainSegments(sliceTriangles(cube, planeFor('Z', 20))), []);
  const diag = chainSegments(sliceTriangles(cube, planeFrom([5, 5, 5], [1, 1, 1])));
  assert.strictEqual(diag.length, 1);
  assert.strictEqual(diag[0].pts.length >= 6, true);
}
// 8 · open chain
{
  const cs = chainSegments([[[0, 0], [1, 0]], [[2, 0], [1, 0]], [[2, 0], [2, 1]]]);
  assert.strictEqual(cs.length, 1);
  assert.strictEqual(cs[0].closed, false);
  assert.strictEqual(cs[0].pts.length, 4);
}

// 9 · the DXF of the sheet: a hole becomes CIRCLE, rounded corners ARC, dimension lines stay LINE (Y turned upside down)
{
  const line = (a: P2, b: P2, layer: string, dim?: number) => ({ t: 'line', a, b, w: 0.5, layer, dim });
  const loop = (pts: P2[], layer: string) => pts.map((a, i) => line(a, pts[(i + 1) % pts.length], layer));
  const sheet = {
    w: 420,
    h: 297,
    scale: 0.5, // 1:2 on paper: the DXF is 1:1, everything doubles
    prims: [
      ...loop(rounded(20, 10, 1.5, 8).map(([x, y]): P2 => [x + 100, y + 100]), 'CONTORNI'),
      ...loop(ngon(110, 105, 2, 36), 'CONTORNI'),
      ...loop(ngon(110, 105, 1, 36), 'NASCOSTE'),
      line([100, 90], [120, 90], 'QUOTE', 1),
      line([100, 95], [101, 95], 'ASSI'),
    ],
  };
  const txt = new TextDecoder().decode(writeDxf(sheet as never));
  const L = txt.split('\r\n');
  const ents = (name: string) => L.map((l, i) => (l === name && L[i - 1] === '0' ? i : -1)).filter((i) => i >= 0);
  assert.strictEqual(ents('CIRCLE').length, 2, 'un cerchio per il foro e uno per i nascosti');
  assert.strictEqual(ents('ARC').length, 4);
  assert.strictEqual(ents('LINE').length, 4 + 1 + 1, '4 lati + quota + asse');
  const c = ents('CIRCLE')[0];
  assert.strictEqual(L[c + 2], 'CONTORNI');
  near(Number(L[c + 4]), 220, 0.01, 'x centro (1:1)'); // 110 / 0.5
  near(Number(L[c + 6]), 384, 0.01, 'y centro (rovesciata)'); // (297 - 105) / 0.5
  near(Number(L[c + 10]), 4, 0.01, 'raggio (1:1)');
  assert.ok(txt.trimEnd().endsWith('EOF'));
}

// ---- coverage check: what comes out must still draw every segment that went in ----
type Shape = Ent & { layer: string };
/** LINE, ARC, CIRCLE and POLYLINE of a DXF as entities (own reader: nothing shared with the writer) */
const readDxf = (txt: string): Shape[] => {
  const L = txt.split(/\r?\n/);
  const recs: { type: string; g: Record<number, string[]> }[] = [];
  for (let i = 0; i + 1 < L.length; i += 2) {
    const code = Number(L[i]), v = L[i + 1].trim();
    if (code === 0) recs.push({ type: v, g: {} });
    else if (recs.length) (recs[recs.length - 1].g[code] ??= []).push(v);
  }
  const n = (r: (typeof recs)[number], c: number) => Number(r.g[c][0]);
  const out: Shape[] = [];
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i];
    const layer = r.g[8]?.[0] ?? '';
    if (r.type === 'LINE') out.push({ type: 'line', layer, a: [n(r, 10), n(r, 20)], b: [n(r, 11), n(r, 21)] });
    else if (r.type === 'ARC') out.push({ type: 'arc', layer, c: [n(r, 10), n(r, 20)], r: n(r, 40), start: n(r, 50), end: n(r, 51) });
    else if (r.type === 'CIRCLE') out.push({ type: 'circle', layer, c: [n(r, 10), n(r, 20)], r: n(r, 40) });
    else if (r.type === 'POLYLINE') {
      const pts: P2[] = [];
      for (i++; recs[i].type === 'VERTEX'; i++) pts.push([n(recs[i], 10), n(recs[i], 20)]);
      const closed = (Number(r.g[70]?.[0] ?? 0) & 1) === 1;
      pts.forEach((a, k) => (k + 1 < pts.length || closed) && out.push({ type: 'line', layer, a, b: pts[(k + 1) % pts.length] }));
    }
  }
  return out;
};
/** distance from q to the entity as a CAD program draws it (an arc only counter-clockwise from start to end) */
const shapeDist = (e: Ent, q: P2): number => {
  if (e.type === 'line') {
    const dx = e.b[0] - e.a[0], dy = e.b[1] - e.a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.min(1, Math.max(0, ((q[0] - e.a[0]) * dx + (q[1] - e.a[1]) * dy) / l2)) : 0;
    return Math.hypot(q[0] - e.a[0] - t * dx, q[1] - e.a[1] - t * dy);
  }
  const d = Math.hypot(q[0] - e.c[0], q[1] - e.c[1]);
  if (e.type === 'circle') return Math.abs(d - e.r);
  const m360 = (a: number) => ((a % 360) + 360) % 360;
  if (m360((Math.atan2(q[1] - e.c[1], q[0] - e.c[0]) * 180) / Math.PI - e.start) <= m360(e.end - e.start)) return Math.abs(d - e.r);
  return Math.min(...[e.start, e.end].map((a) => Math.hypot(q[0] - e.c[0] - e.r * Math.cos((a * Math.PI) / 180), q[1] - e.c[1] - e.r * Math.sin((a * Math.PI) / 180))));
};
/**
 * Every segment (sampled along its length) must lie within tol of an entity. An arc replaces the chords of a polygon,
 * so it may lie the sagitta of the chord away from them, but never more than 10 tol: a long chord swallowed by a
 * huge arc (1 mm off at tol 0.01) is a lost line, not a fit.
 */
function checkCoverage(what: string, segs: [P2, P2][], shapes: Ent[], tol: number) {
  const CELL = 25;
  const grid = new Map<string, number[]>();
  const pad = 11 * tol;
  shapes.forEach((e, i) => {
    const [x0, y0, x1, y1] = e.type === 'line' ? [Math.min(e.a[0], e.b[0]), Math.min(e.a[1], e.b[1]), Math.max(e.a[0], e.b[0]), Math.max(e.a[1], e.b[1])] : [e.c[0] - e.r, e.c[1] - e.r, e.c[0] + e.r, e.c[1] + e.r];
    for (let cx = Math.floor((x0 - pad) / CELL); cx <= Math.floor((x1 + pad) / CELL); cx++)
      for (let cy = Math.floor((y0 - pad) / CELL); cy <= Math.floor((y1 + pad) / CELL); cy++) {
        const key = cx + ',' + cy;
        if (grid.has(key)) grid.get(key)!.push(i); else grid.set(key, [i]);
      }
  });
  const missing: { a: P2; b: P2; at: P2 }[] = [];
  for (const [a, b] of segs) {
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    for (let k = 0; k <= 8; k++) {
      const q: P2 = [a[0] + ((b[0] - a[0]) * k) / 8, a[1] + ((b[1] - a[1]) * k) / 8];
      const ok = (grid.get(Math.floor(q[0] / CELL) + ',' + Math.floor(q[1] / CELL)) ?? []).some((i) => {
        const e = shapes[i];
        const sag = e.type === 'line' ? 0 : Math.min(e.r - Math.sqrt(Math.max(0, e.r * e.r - (len * len) / 4)), 10 * tol);
        return shapeDist(e, q) <= tol + sag + 1e-9;
      });
      if (!ok) {
        missing.push({ a, b, at: q });
        break;
      }
    }
  }
  const lost = missing.reduce((s, m) => s + Math.hypot(m.b[0] - m.a[0], m.b[1] - m.a[1]), 0);
  assert.ok(!missing.length, `${what}: ${missing.length} segmenti su ${segs.length} non coperti dal DXF (${lost.toFixed(1)} mm), il primo da ${missing[0]?.a} a ${missing[0]?.b}`);
}

// the tavola: fitted layers of the sheet (paper y down, DXF y up, scale 1:1 of the model)
const FIT_LAYERS = ['CONTORNI', 'TAGLIO', 'NASCOSTE', 'TANGENTI'];
function checkSheet(what: string, sheet: { w: number; h: number; scale: number; prims: any[] }) {
  const f = 1 / sheet.scale;
  const shapes = readDxf(new TextDecoder().decode(writeDxf(sheet as never)));
  for (const layer of FIT_LAYERS) {
    const segs = sheet.prims.filter((p) => p.t === 'line' && p.layer === layer && p.dim === undefined).map((p): [P2, P2] => [[p.a[0] * f, (sheet.h - p.a[1]) * f], [p.b[0] * f, (sheet.h - p.b[1]) * f]]);
    checkCoverage(`${what} [${layer}]`, segs, shapes.filter((s) => s.layer === layer), FIT_TOL);
  }
}
const lineP = (a: P2, b: P2, layer: string) => ({ t: 'line', a, b, w: 0.5, layer });
const polyP = (pts: P2[], layer: string, closed: boolean) => pts.flatMap((a, i) => (i + 1 < pts.length || closed ? [lineP(a, pts[(i + 1) % pts.length], layer)] : []));
const arcPts = (cx: number, cy: number, r: number, a0: number, a1: number, n: number): P2[] =>
  Array.from({ length: n }, (_, i): P2 => [cx + r * Math.cos(((a0 + ((a1 - a0) * i) / (n - 1)) * Math.PI) / 180), cy + r * Math.sin(((a0 + ((a1 - a0) * i) / (n - 1)) * Math.PI) / 180)]);

// 10 · the tavola with hard cases: nothing may disappear
{
  const sheetOf = (prims: unknown[]) => ({ w: 420, h: 297, scale: 1, prims: prims as any[] });
  // T and cross nodes (more than two segments), doubled and overlapping segments, hidden runs split in pieces
  const seg = (a: P2, b: P2, l = 'CONTORNI') => lineP(a, b, l);
  checkSheet('T e croce', sheetOf([
    seg([10, 100], [30, 100]), seg([30, 100], [60, 100]), seg([60, 100], [90, 100]), seg([110, 100], [60, 100]),
    seg([60, 60], [60, 100]), seg([60, 100], [60, 140]), seg([30, 100], [30, 140]), seg([30, 140], [30, 100]),
    seg([100, 100], [130, 100]), seg([120, 100], [160, 100]), seg([160, 100], [200, 100]), // overlapping on one line
    ...[0, 1, 2, 3].map((i) => seg([10 + 20 * i, 200], [20 + 20 * i, 200], 'NASCOSTE')),
    ...[0, 1, 2].map((i) => seg([10 + 20 * i, 210 - 5 * i], [20 + 20 * i, 205 - 5 * i], 'TANGENTI')),
  ]));
  // a line coming out of the tangent point of a rounded rectangle (node of degree 3 between an arc and a line)
  {
    const poly = rounded(40, 20, 3, 8).map(([x, y]): P2 => [x + 50, y + 50]);
    checkSheet('raccordato con spigolo', sheetOf([...polyP(poly, 'CONTORNI', true), seg(poly[8], [poly[8][0] - 10, poly[8][1] + 10]), seg(poly[1], [poly[1][0] + 5, poly[1][1] - 5])]));
  }
  // a circle seen edge-on: the path goes forth and back along one line (cylinders in the front view)
  {
    const edgeOn = (cx: number, y: number, r: number, n: number): P2[] => Array.from({ length: n }, (_, i): P2 => [cx + r * Math.cos((2 * Math.PI * i) / n), y]);
    checkSheet('cerchio di taglio', sheetOf([
      ...polyP(edgeOn(100, 100, 30, 48), 'CONTORNI', true), ...polyP(edgeOn(100, 150, 4.5, 36), 'NASCOSTE', true),
      ...polyP(edgeOn(250, 100, 20, 96).map(([x, y]): P2 => [y, x]), 'CONTORNI', true), // vertical
      ...polyP([...edgeOn(250, 200, 25, 40), [250, 200], [200, 200]], 'CONTORNI', false),
    ]));
  }
  // arcs of every size and direction (in the sheet y is down: the writer turns it, the arcs must keep their side)
  {
    const ccw = arcPts(100, 100, 20, 0, 270, 55), cw = arcPts(200, 100, 20, 270, 0, 55), small = arcPts(300, 100, 20, 30, 80, 12);
    const wedge: P2[] = [[100, 200], ...arcPts(100, 200, 25, 20, 340, 60)];
    const mix: P2[] = [[10, 250], [40, 250], ...arcPts(40, 260, 10, -90, 90, 20), [40, 270], [10, 270]];
    checkSheet('archi', sheetOf([...polyP(ccw, 'CONTORNI', false), ...polyP(cw, 'NASCOSTE', false), ...polyP(small, 'TAGLIO', false), ...polyP(wedge, 'CONTORNI', true), ...polyP(mix, 'CONTORNI', true), ...polyP([...ccw].reverse(), 'TANGENTI', false)]));
    const txt = readDxf(new TextDecoder().decode(writeDxf(sheetOf([...polyP(ccw, 'CONTORNI', false)]) as never)));
    const a = txt.find((e) => e.type === 'arc');
    assert.ok(a && a.type === 'arc', 'un arco di 270 gradi resta un arco');
    if (a && a.type === 'arc') near((((a.end - a.start) % 360) + 360) % 360, 270, 6, 'apertura 270');
  }
  // contours of thousands of points
  {
    const circle = arcPts(100, 100, 50, 0, 360 * (1 - 1 / 6000), 6000);
    const big = arcPts(300, 100, 40, 0, 300, 6000);
    const ell: P2[] = Array.from({ length: 3000 }, (_, i): P2 => [100 + 60 * Math.cos((2 * Math.PI * i) / 3000), 220 + 40 * Math.sin((2 * Math.PI * i) / 3000)]);
    const wave: P2[] = Array.from({ length: 4000 }, (_, i): P2 => [200 + i * 0.05, 220 + 10 * Math.sin(i * 0.01)]);
    checkSheet('migliaia di punti', sheetOf([...polyP(circle, 'CONTORNI', true), ...polyP(big, 'CONTORNI', false), ...polyP(ell, 'NASCOSTE', true), ...polyP(wave, 'TAGLIO', false)]));
  }
  // chords a polygon, not an arc: a long chord on a huge circle (the points are on it, the chord is 1.4 mm off it) and an octagon
  {
    const R = 1287, ang = [0, 0.005, 0.098, 0.103].map((a) => a);
    const pts = ang.map((a): P2 => [20 + R * Math.sin(a), 150 - R * (1 - Math.cos(a))]);
    const oct = ngon(150, 80, 10, 8);
    checkSheet('corda lunga e ottagono', sheetOf([...polyP(pts, 'CONTORNI', false), ...polyP(oct, 'CONTORNI', true)]));
    const es = readDxf(new TextDecoder().decode(writeDxf(sheetOf(polyP(oct, 'CONTORNI', true)) as never)));
    assert.strictEqual(es.filter((e) => e.type === 'line').length, 8, 'un ottagono non diventa un cerchio');
  }
}

// ---- the same on real meshes: the demo models (sheet and sections) and a real STL ----
register(
  'data:text/javascript,' +
    encodeURIComponent(`import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('.') && ctx.parentURL?.startsWith('file:') && !path.extname(spec)) {
    const base = path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec);
    for (const e of ['.ts', '/index.ts']) if (existsSync(base + e)) return next(pathToFileURL(base + e).href, ctx);
  }
  return next(spec, ctx);
}`),
);
const { DEMOS } = await import('../src/demos.ts');
/** triangles of a demo model in world mm (the viewer stands Z-up models upright) */
const demoBodies = (id: string) => {
  const m = DEMOS.find((d) => d.id === id)!.make();
  m.root.rotation.x = m.upAxis === 'z' ? -Math.PI / 2 : 0;
  m.root.updateWorldMatrix(true, true);
  const bodies: Float32Array[] = [];
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry, pos = g.getAttribute('position'), idx = g.index;
    const n = idx ? idx.count : pos.count;
    const arr = new Float32Array(Math.floor(n / 3) * 9);
    const v = new THREE.Vector3();
    for (let i = 0; i + 2 < n; i += 3) for (let k = 0; k < 3; k++) arr.set(v.fromBufferAttribute(pos, idx ? idx.getX(i + k) : i + k).applyMatrix4(mesh.matrixWorld).toArray(), (i + k) * 3);
    bodies.push(arr);
  });
  return bodies;
};
const bodiesSheet = (bodies: Float32Array[], hidden: boolean) => {
  const input: DrawingInput = { bodies, faceIds: bodies.map(() => null), circles: [], section: null };
  const edges = extractEdges(input);
  const views = (['front', 'top', 'side', 'iso'] as ViewId[]).map((id) => projectView(id, input, edges, 'eu', hidden, true));
  return layoutSheet(views, 'A3', 'eu', [], { title: 'prova', date: '-' }, null, NO_MOVES, {});
};
const joinTris = (bodies: ArrayLike<number>[]) => {
  const out = new Float32Array(bodies.reduce((s, b) => s + b.length, 0));
  let o = 0;
  for (const b of bodies) { out.set(b as ArrayLike<number>, o); o += b.length; }
  return out;
};
/** binary STL as loose triangles; null when the file is not there (the test then skips it) */
const readStl = (file: string) => {
  if (!fs.existsSync(file)) return null;
  const b = fs.readFileSync(file);
  const n = b.readUInt32LE(80);
  if (b.length !== 84 + 50 * n) return null;
  const out = new Float32Array(n * 9);
  for (let t = 0; t < n; t++) for (let k = 0; k < 9; k++) out[t * 9 + k] = b.readFloatLE(84 + 50 * t + 12 + 4 * k);
  return out;
};
/** the section pipeline of the dialog (cut, chain, fit, write) and the check that the DXF still has every cut segment */
function checkSection(what: string, mesh: ArrayLike<number>, plane: ReturnType<typeof planeFor>, tol: number) {
  const segs = sliceTriangles(mesh, plane);
  const cs = chainSegments(segs);
  const fitted = cs.flatMap((c) => fitContour(c, tol));
  checkCoverage(`${what} (adattata)`, segs, readDxf(writeContoursDxf([{ name: 'S', color: 7, ents: fitted }], 'mm')), tol);
  checkCoverage(`${what} (come tagliata)`, segs, readDxf(writeContoursDxf([{ name: 'S', color: 7, polylines: cs }], 'mm')), 1e-3);
  return { cs, fitted };
}
function checkSections(what: string, mesh: Float32Array) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.length; i++) { lo[i % 3] = Math.min(lo[i % 3], mesh[i]); hi[i % 3] = Math.max(hi[i % 3], mesh[i]); }
  const diag = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  let n = 0;
  for (const [a, axis] of [[0, 'X'], [1, 'Y'], [2, 'Z']] as [number, Axis][])
    for (const f of [0.07, 0.23, 0.5, 0.61, 0.93]) {
      const at = lo[a] + f * (hi[a] - lo[a]);
      for (const tol of [0.01, Math.max(0.005, 0.0005 * diag)]) n += checkSection(`${what} ${axis}=${at.toFixed(2)} tol ${tol}`, mesh, planeFor(axis, at), tol).cs.length;
    }
  const mid: V3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  for (const nrm of [[1, 2, 3], [-1, 0.2, 1], [0, 1, 1]] as V3[]) n += checkSection(`${what} piano ${nrm}`, mesh, planeFrom(mid, nrm), 0.01).cs.length;
  assert.ok(n > 0, what + ': nessuna sezione ha tagliato il modello');
}

// 11 · sections of hard meshes: bodies that touch (T nodes), cross, rings of vertices on the plane, open shells
{
  const stack = [...box(0, 0, 0, 20, 10, 10), ...box(10, 10, 0, 30, 20, 10), ...box(15, -5, 2, 18, 25, 8)]; // 1 and 2 share part of an edge, 3 crosses both
  checkSection('corpi che si toccano', stack, planeFor('Z', 5), 0.01);
  checkSection('corpi che si toccano (angolo)', stack, planeFrom([15, 10, 5], [1, 1, 0]), 0.01);
  const ring = [...walls(ngon(0, 0, 5, 64), 0, 5), ...walls(ngon(0, 0, 5, 64), 5, 10)]; // vertices exactly on z = 5
  const r = checkSection('anello di vertici sul piano', ring, planeFor('Z', 5), 0.05);
  assert.deepStrictEqual(r.fitted.map((e) => e.type), ['circle']);
  const open = box(0, 0, 0, 10, 10, 10).slice(0, 12 * 9 - 2 * 9); // one face missing
  const o = checkSection('guscio aperto', open, planeFor('Y', 5), 0.01);
  assert.ok(o.cs.some((c) => !c.closed), 'il guscio aperto da un contorno aperto');
  const fine = checkSection('cilindro fitto', walls(ngon(0, 0, 40, 3000), 0, 10), planeFor('Z', 5), 0.01);
  assert.strictEqual(fine.fitted.length, 1);
  checkSection('piastra con fori e fresatura', [...walls(rounded(80, 50, 6, 24), 0, 4), ...[[20, 25], [40, 25], [60, 25]].flatMap(([x, y]) => walls(ngon(x, y, 5, 40), 0, 4))], planeFor('Z', 2), 0.01);
}
for (const id of ['bracket', 'flange']) checkSections('demo ' + id, joinTris(demoBodies(id)));
{
  const stl = readStl('H:/Stampa3D/libreria-flexi/cutter-efc3d/rla_rotula.stl');
  if (stl) { checkSections('STL rla_rotula', stl); checkSheet('STL rla_rotula, tavola', bodiesSheet([stl], true)); } else console.log('STL reale non trovato: provato senza');
  const big = readStl('H:/Stampa3D/libreria-flexi/cutter-makerworld/flexi-joint-cutter/Projectjointcutter.stl');
  if (big) checkSections('STL Projectjointcutter', big);
}
// 12 · the tavola of the demo models (flange: the front-view cylinders seen edge-on were lost; bracket: long chords swallowed by huge arcs)
for (const id of ['flange', 'bracket']) for (const hidden of [true, false]) checkSheet(`demo ${id}${hidden ? '' : ' senza nascoste'}`, bodiesSheet(demoBodies(id), hidden));

console.log('tutto ok');
