// node --experimental-strip-types --no-warnings scripts/_orienttest.mts
import * as THREE from 'three';
import { orientFace, ORIENT_MSG, type Plane } from '../src/viewer/orient.ts';

let fails = 0;
const check = (name: string, ok: boolean, extra = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : ' ' + extra}`);
};
const near = (a: number, b: number, e = 1e-9) => Math.abs(a - b) < e;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const dirNear = (a: THREE.Vector3, b: THREE.Vector3, e = 1e-9) => a.distanceTo(b) < e;
const must = (r: ReturnType<typeof orientFace>) => {
  if (!r.ok) throw new Error('expected ok: ' + r.message);
  return r.matrix;
};
const dir = (m: THREE.Matrix4, v: THREE.Vector3) => v.clone().transformDirection(m);
const pt = (m: THREE.Matrix4, v: THREE.Vector3) => v.clone().applyMatrix4(m);

// a solid: box 40x30x20 turned and moved at random; its six faces in the file frame
const box = new THREE.Matrix4().compose(V(13, -7, 25), new THREE.Quaternion().setFromEuler(new THREE.Euler(0.7, -1.1, 2.3)), V(1, 1, 1));
const size = V(40, 30, 20);
const face = (axis: number, sign: number) => {
  const n = new THREE.Vector3().setComponent(axis, sign);
  const p = new THREE.Vector3().setComponent(axis, (sign * size.getComponent(axis)) / 2);
  return { normal: dir(box, n), point: pt(box, p) };
};
const corners = () => {
  const out: THREE.Vector3[] = [];
  for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) out.push(pt(box, V((x * size.x) / 2, (y * size.y) / 2, (z * size.z) / 2)));
  return out;
};
const move = (m: THREE.Matrix4, f: { normal: THREE.Vector3; point: THREE.Vector3 }) => ({ normal: dir(m, f.normal), point: pt(m, f.point) });

// 1 · generic face: normal -> -Z, face on z = 0
{
  const f = { normal: V(0.3, -0.5, 0.8).normalize(), point: V(5, 6, 7) };
  const T = must(orientFace([], 'XY', false, f));
  const g = move(T, f);
  check('1a faccia generica: normale = -Z', dirNear(g.normal, V(0, 0, -1)), g.normal.toArray().join());
  check('1b faccia generica: coordinata Z = 0', near(g.point.z, 0), String(g.point.z));
  check('1c il punto non scappa in X e Y', near(g.point.x, 5) && near(g.point.y, 6));
  check('1d movimento rigido', near(T.determinant(), 1));
}
// 2 · flip: +Z
{
  const f = { normal: V(0.3, -0.5, 0.8).normalize(), point: V(5, 6, 7) };
  const g = move(must(orientFace([], 'XY', true, f)), f);
  check('2 Capovolgi: normale = +Z, coordinata 0', dirNear(g.normal, V(0, 0, 1)) && near(g.point.z, 0));
}
// 3 · antiparallel (normal already +Z, target -Z) and already right
{
  const up = { normal: V(0, 0, 1), point: V(1, 2, 9) };
  const T = must(orientFace([], 'XY', false, up));
  const g = move(T, up);
  check('3a normale opposta: mezzo giro, normale = -Z', dirNear(g.normal, V(0, 0, -1)) && near(g.point.z, 0) && near(T.determinant(), 1));
  const ok = { normal: V(0, 0, -1), point: V(1, 2, 9) };
  const g2 = move(must(orientFace([], 'XY', false, ok)), ok);
  check('3b gia a posto: solo traslazione', dirNear(g2.normal, V(0, 0, -1)) && near(g2.point.z, 0) && near(g2.point.x, 1));
}
// 4 · other planes
{
  const f = { normal: V(0.2, 0.9, -0.3).normalize(), point: V(1, 1, 1) };
  const gxz = move(must(orientFace([], 'XZ', false, f)), f);
  const gyz = move(must(orientFace([], 'YZ', true, f)), f);
  check('4a XZ: normale = -Y, Y = 0', dirNear(gxz.normal, V(0, -1, 0)) && near(gxz.point.y, 0));
  check('4b YZ capovolto: normale = +X, X = 0', dirNear(gyz.normal, V(1, 0, 0)) && near(gyz.point.x, 0));
}
// 5 · second face keeps the first and goes to -Y
{
  const f1 = face(2, 1);
  const T1 = must(orientFace([], 'XY', false, f1));
  const f2 = move(T1, face(1, 1)); // a face of the box perpendicular to the first
  const T2 = must(orientFace(['XY'], 'XZ', false, f2));
  const T = T2.clone().multiply(T1);
  const g1 = move(T, f1), g2 = move(T, face(1, 1));
  check('5a 2a faccia: la 1a resta su -Z, Z = 0', dirNear(g1.normal, V(0, 0, -1)) && near(g1.point.z, 0), g1.normal.toArray().join());
  check('5b 2a faccia: normale = -Y, Y = 0', dirNear(g2.normal, V(0, -1, 0)) && near(g2.point.y, 0), g2.normal.toArray().join());
  // 6 · third face: only a shift
  const f3 = move(T, face(0, -1)); // the box's -X face: with -Z and -Y fixed it is the one that can go to -X (right-handed frame)
  const T3 = must(orientFace(['XY', 'XZ'], 'YZ', false, f3));
  const all = T3.clone().multiply(T);
  const g3 = move(all, face(0, -1));
  check('6a 3a faccia: normale = -X, X = 0', dirNear(g3.normal, V(-1, 0, 0), 1e-7) && near(g3.point.x, 0, 1e-7), g3.normal.toArray().join());
  const cs = corners().map((c) => pt(all, c));
  const min = V(Math.min(...cs.map((c) => c.x)), Math.min(...cs.map((c) => c.y)), Math.min(...cs.map((c) => c.z)));
  const max = V(Math.max(...cs.map((c) => c.x)), Math.max(...cs.map((c) => c.y)), Math.max(...cs.map((c) => c.z)));
  check('6b il solido sta nell’ottante positivo, spigolo in 0,0,0', min.length() < 1e-7, min.toArray().join());
  check('6c dimensioni: 40 x 30 x 20 su X, Y, Z', near(max.x, 40, 1e-7) && near(max.y, 30, 1e-7) && near(max.z, 20, 1e-7), max.toArray().join());
  // the opposite face (normal +X) is parallel to YZ too: accepted, shift only
  const f3b = move(T, face(0, 1));
  const T3b = must(orientFace(['XY', 'XZ'], 'YZ', false, f3b));
  check('6d 3a faccia con normale +X: accettata, X = 0', near(move(T3b, f3b).point.x, 0, 1e-7) && dirNear(move(T3b, f3b).normal, V(1, 0, 0), 1e-7));
  // 7 · third face not parallel to C
  const slanted = { normal: V(0.5, 0.1, -0.86).normalize(), point: V(0, 0, 0) };
  const bad = orientFace(['XY', 'XZ'], 'YZ', false, slanted);
  check('7 3a faccia non parallela: rifiutata', !bad.ok && bad.message === ORIENT_MSG.fixed('YZ'), JSON.stringify(bad));
}
// 8 · second face with a generic (non perpendicular) normal: first face kept, projection on -Y
{
  const f1 = { normal: V(0.1, 0.2, 0.97).normalize(), point: V(0, 0, 3) };
  const T1 = must(orientFace([], 'XY', false, f1));
  const f2raw = { normal: V(0.6, 0.5, 0.62).normalize(), point: V(4, 4, 4) };
  const f2 = move(T1, f2raw);
  const T2 = must(orientFace(['XY'], 'XZ', false, f2));
  const g2 = move(T2, f2);
  check('8a faccia obliqua: la componente Z della normale resta', near(g2.normal.z, f2.normal.z) && near(g2.normal.x, 0) && g2.normal.y < 0, g2.normal.toArray().join());
  check('8b faccia obliqua: Y = 0', near(g2.point.y, 0));
  const g1 = move(T2, move(T1, f1));
  check('8c la 1a faccia non si muove dal piano', dirNear(g1.normal, V(0, 0, -1)) && near(g1.point.z, 0));
  // Capovolgi on the second face: +Y
  const T2f = must(orientFace(['XY'], 'XZ', true, f2));
  check('8d Capovolgi: la proiezione va su +Y', move(T2f, f2).normal.y > 0 && near(move(T2f, f2).point.y, 0));
}
// 9 · refusals
{
  const f1 = { normal: V(0.1, 0.2, 0.97).normalize(), point: V(0, 0, 3) };
  const T1 = must(orientFace([], 'XY', false, f1));
  const same = move(T1, f1); // the first face again: normal -Z
  const r = orientFace(['XY'], 'XZ', false, same);
  check('9a faccia parallela alla prima rifiutata', !r.ok && r.message === ORIENT_MSG.parallel, JSON.stringify(r));
  const near1 = { normal: V(Math.sin(0.5 * (Math.PI / 180)), 0, -Math.cos(0.5 * (Math.PI / 180))), point: V(0, 0, 0) };
  check('9b parallela entro 1 grado rifiutata', !orientFace(['XY'], 'XZ', false, near1).ok);
  const r2 = orientFace(['XY'], 'XY', false, same);
  check('9c piano già usato: Premi Ricomincia', !r2.ok && r2.message === ORIENT_MSG.again);
  const r3 = orientFace(['XY', 'XZ', 'YZ'], 'YZ', false, same);
  check('9d tre vincoli già presenti: Premi Ricomincia', !r3.ok && r3.message === ORIENT_MSG.again);
  const r4 = orientFace([], 'XY', false, { normal: V(0, 0, 0), point: V(0, 0, 0) });
  check('9e normale nulla rifiutata', !r4.ok && r4.message === ORIENT_MSG.notPlanar);
}
// 10 · third face with the opposite normal (solid on the other side): accepted, shift only
{
  const T12: Plane[] = ['XY', 'XZ'];
  const f3 = { normal: V(1, 0, 0), point: V(8, 3, 3) };
  const r = orientFace(T12, 'YZ', false, f3);
  check('10 3a faccia con normale +X: accettata, X = 0', r.ok && near(pt(r.matrix, f3.point).x, 0) && dirNear(dir(r.matrix, f3.normal), f3.normal));
}

console.log(fails ? `\n${fails} FALLITI` : '\ntutto ok');
process.exit(fails ? 1 : 0);
