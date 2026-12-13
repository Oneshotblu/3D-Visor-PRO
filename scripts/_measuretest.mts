import * as THREE from 'three';
import { topology, regionOf, edgeChain, toWorld, measurePair, describeOne, isFeatureEdge } from '../src/viewer/measure.ts';
const fmt = (v: number) => v.toFixed(3) + ' mm';
const id = (p: THREE.Vector3) => p.clone();
// box 100x50x20 (non-indexed like STL) and a cylinder (r=5) to test faces, edges and circles
const box = new THREE.Mesh(new THREE.BoxGeometry(100, 50, 20).toNonIndexed());
box.updateMatrixWorld(true);
const t = topology(box.geometry)!;
console.log('box tris', t.tri.length / 3, 'welded verts', t.nv);
// find triangles facing +X, +Y, +Z
const triWith = (n: [number, number, number]) => { for (let i = 0; i < t.tri.length / 3; i++) if (Math.abs(t.normals[i*3]-n[0])<1e-6 && Math.abs(t.normals[i*3+1]-n[1])<1e-6 && Math.abs(t.normals[i*3+2]-n[2])<1e-6) return i; return -1; };
const fx = regionOf(t, triWith([1,0,0])), fmx = regionOf(t, triWith([-1,0,0])), fy = regionOf(t, triWith([0,1,0]));
console.log('face +X tris', fx.tris.length, 'planar', fx.planar, 'area', fx.area);
const W = (r: any) => toWorld({ kind: 'face', mesh: box, region: r });
let o = measurePair(W(fx), W(fmx), fmt, id); console.log('X faces:', o.main, JSON.stringify(o.lines));
o = measurePair(W(fx), W(fy), fmt, id); console.log('X vs Y faces:', o.main, JSON.stringify(o.lines));
// edge chain along a box edge
const tr = triWith([0,0,1]); const v0 = t.tri[tr*3], v1 = t.tri[tr*3+1];
console.log('feature?', isFeatureEdge(t, v0, v1));
// wedge for a 30° face
const shape = new THREE.Shape([new THREE.Vector2(0,0), new THREE.Vector2(40,0), new THREE.Vector2(40, 40*Math.tan(Math.PI/6))]);
const wedge = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 10, bevelEnabled: false }));
wedge.updateMatrixWorld(true);
const tw = topology(wedge.geometry)!;
const regs = new Map<number, any>();
for (let i = 0; i < tw.tri.length/3; i++) { const r = regionOf(tw, i); regs.set(tw.region[i], r); }
const list = [...regs.values()].map(r => ({ r, n: r.normal.toArray().map((x: number) => +x.toFixed(3)) }));
console.log('wedge faces', list.map(l => l.n.join(',')));
const bottom = list.find(l => l.n[1] === -1)!.r, slope = list.find(l => l.n[0] < 0 && l.n[1] > 0)!.r;
o = measurePair(toWorld({kind:'face', mesh: wedge, region: bottom}), toWorld({kind:'face', mesh: wedge, region: slope}), fmt, id);
console.log('bottom vs 30° slope:', o.main, JSON.stringify(o.lines));
// cylinder circle edge
const cyl = new THREE.Mesh(new THREE.CylinderGeometry(5, 5, 30, 48).toNonIndexed()); cyl.position.set(200, 0, 0); cyl.updateMatrixWorld(true);
const tc = topology(cyl.geometry)!;
let e: any = null;
for (const [key, l] of tc.edgeTris) { const a = Math.floor(key / tc.nv), b = key - a*tc.nv; if (isFeatureEdge(tc, a, b)) { e = [a, b]; break; } }
const ch = edgeChain(tc, e[0], e[1]);
const we = toWorld({ kind: 'edge', mesh: cyl, chain: ch });
console.log('circle edge closed', ch.closed, 'verts', ch.verts.length, describeOne(we, fmt, id).main);
o = measurePair(we, W(fx), fmt, id); console.log('circle centre to +X face:', o.main, JSON.stringify(o.lines));
const v = (p?: THREE.Vector3) => p ? p.toArray().map(x => +x.toFixed(2)).join(',') : '-';
o = measurePair(W(fx), W(fmx), fmt, id); console.log('parallel X faces from', v(o.from), 'to', v(o.to));
o = measurePair(W(fx), W(fy), fmt, id); console.log('X vs Y: main', o.main, 'arc centre', v(o.arc?.center), 'radius', o.arc?.radius.toFixed(2), JSON.stringify(o.lines));
o = measurePair(toWorld({kind:'face', mesh: wedge, region: bottom}), toWorld({kind:'face', mesh: wedge, region: slope}), fmt, id);
console.log('wedge bottom vs slope: main', o.main, 'arc centre', v(o.arc?.center), JSON.stringify(o.lines));
// two boxes offset: faces parallel but only partly overlapping
const b2 = new THREE.Mesh(new THREE.BoxGeometry(100, 50, 20).toNonIndexed()); b2.position.set(130, 30, 0); b2.updateMatrixWorld(true);
const t2 = topology(b2.geometry)!;
const fmx2 = regionOf(t2, (() => { for (let i = 0; i < t2.tri.length/3; i++) if (t2.normals[i*3] < -0.99) return i; return 0; })());
o = measurePair(W(fx), toWorld({kind:'face', mesh: b2, region: fmx2}), fmt, id); console.log('offset parallel faces', o.main, 'from', v(o.from), 'to', v(o.to));
