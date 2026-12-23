// node --experimental-strip-types --no-warnings scripts/_dxftest.mts
import assert from 'node:assert';
import { writeDxf } from '../src/drawing/writers.ts';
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

console.log('tutto ok');
