// Sample models built in code so the viewer can be tried without a file.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { makeBody, tagNode } from './loaders/common';
import type { LoadedModel } from './loaders/types';
import { MATERIALS, type AssignedMaterial } from './materials';

function plateWithHoles(w: number, d: number, t: number, holes: [number, number, number][], fillet = 4) {
  const s = new THREE.Shape();
  const x0 = -w / 2, y0 = -d / 2;
  s.moveTo(x0 + fillet, y0);
  s.lineTo(x0 + w - fillet, y0);
  s.quadraticCurveTo(x0 + w, y0, x0 + w, y0 + fillet);
  s.lineTo(x0 + w, y0 + d - fillet);
  s.quadraticCurveTo(x0 + w, y0 + d, x0 + w - fillet, y0 + d);
  s.lineTo(x0 + fillet, y0 + d);
  s.quadraticCurveTo(x0, y0 + d, x0, y0 + d - fillet);
  s.lineTo(x0, y0 + fillet);
  s.quadraticCurveTo(x0, y0, x0 + fillet, y0);
  for (const [hx, hy, r] of holes) {
    const h = new THREE.Path();
    h.absarc(hx, hy, r, 0, Math.PI * 2, true);
    s.holes.push(h);
  }
  return new THREE.ExtrudeGeometry(s, { depth: t, bevelEnabled: false, curveSegments: 40 });
}

/** material from the list, by id */
function mat(id: string): AssignedMaterial {
  const m = MATERIALS.find((x) => x.id === id)!;
  return { id: m.id, name: m.name, density: m.density };
}

/** hexagon head screw: the head rests on z = 0, the shank goes down (−z) */
function bolt(len: number, r: number) {
  const g = new THREE.Group();
  const hh = r * 1.35;
  const head = new THREE.CylinderGeometry(r * 1.85, r * 1.85, hh, 6);
  head.rotateX(Math.PI / 2);
  head.translate(0, 0, hh / 2);
  const shank = new THREE.CylinderGeometry(r, r, len, 28);
  shank.rotateX(Math.PI / 2);
  shank.translate(0, 0, -len / 2);
  g.add(makeBody('Testa', head, 0x8d96a0));
  g.add(makeBody('Gambo', shank, 0x8d96a0));
  return g;
}

/** a ring (radial section a rectangle) turned around the Y axis, centred on y = 0 */
function ring(r0: number, r1: number, w: number, seg = 72) {
  const h = w / 2;
  return new THREE.LatheGeometry(
    [new THREE.Vector2(r0, h), new THREE.Vector2(r0, -h), new THREE.Vector2(r1, -h), new THREE.Vector2(r1, h), new THREE.Vector2(r0, h)],
    seg,
  );
}

export function demoBracket(): LoadedModel {
  const root = tagNode(new THREE.Group(), 'Supporto cuscinetto', 'assembly');
  const base = tagNode(new THREE.Group(), 'Piastra base', 'part');
  base.add(makeBody('Piastra base', plateWithHoles(160, 90, 10, [[-62, -30, 4.5], [62, -30, 4.5], [-62, 30, 4.5], [62, 30, 4.5]], 8), 0x6f8fb3));
  base.userData.material = mat('steel');
  root.add(base);

  const upright = tagNode(new THREE.Group(), 'Spalla', 'part');
  const us = new THREE.Shape();
  us.moveTo(-45, 0);
  us.lineTo(45, 0);
  us.lineTo(45, 60);
  us.absarc(0, 60, 45, 0, Math.PI, false);
  us.lineTo(-45, 0);
  // seat for a 6205 bearing (outside Ø52)
  const hole = new THREE.Path();
  hole.absarc(0, 60, 26, 0, Math.PI * 2, true);
  us.holes.push(hole);
  const ug = new THREE.ExtrudeGeometry(us, { depth: 18, bevelEnabled: false, curveSegments: 48 });
  ug.rotateX(Math.PI / 2);
  ug.translate(0, 9, 10);
  upright.add(makeBody('Spalla', ug, 0x9fb0c2));
  upright.userData.material = mat('steel');
  root.add(upright);

  // 6205 ball bearing: Ø25 × Ø52 × 15, on the shaft axis (Y), inside the upright's seat
  const bearing = tagNode(new THREE.Group(), 'Cuscinetto 6205', 'part');
  const outer = ring(21.6, 26, 15);
  outer.translate(0, 0, 70);
  const inner = ring(12.5, 17, 15);
  inner.translate(0, 0, 70);
  bearing.add(makeBody('Anello esterno', outer, 0xc8ccd0));
  bearing.add(makeBody('Anello interno', inner, 0xc8ccd0));
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const ball = new THREE.SphereGeometry(3.6, 20, 14);
    ball.translate(19.3 * Math.cos(a), 0, 70 + 19.3 * Math.sin(a));
    bearing.add(makeBody(`Sfera ${i + 1}`, ball, 0xdfe3e6));
  }
  bearing.userData.material = mat('steel-bearing');
  root.add(bearing);

  const shaft = tagNode(new THREE.Group(), 'Albero Ø25', 'part');
  const sg = new THREE.CylinderGeometry(12.5, 12.5, 130, 48);
  sg.translate(0, 0, 70);
  shaft.add(makeBody('Albero Ø25', sg, 0xb9c3cc));
  shaft.userData.material = mat('steel-c45');
  root.add(shaft);

  const bolts = tagNode(new THREE.Group(), 'Viteria', 'assembly');
  [[-62, -30], [62, -30], [-62, 30], [62, 30]].forEach(([x, y], i) => {
    const b = tagNode(bolt(20, 4), `Vite TE M8×20 – ${i + 1}`, 'part');
    b.position.set(x, y, 10); // head on the plate
    bolts.add(b);
  });
  bolts.userData.material = mat('steel-alloy');
  root.add(bolts);
  return { root, format: 'Esempio (assieme)', units: 'mm', upAxis: 'z', meta: { Descrizione: 'Assieme di esempio creato dal visore' }, warnings: [] };
}

export function demoGear(): LoadedModel {
  const teeth = 24;
  const rRoot = 42, rTip = 50;
  const s = new THREE.Shape();
  for (let i = 0; i < teeth; i++) {
    const a0 = (i / teeth) * Math.PI * 2;
    const step = (Math.PI * 2) / teeth;
    const pts = [
      [rRoot, a0],
      [rTip, a0 + step * 0.18],
      [rTip, a0 + step * 0.42],
      [rRoot, a0 + step * 0.6],
    ];
    pts.forEach(([r, a], k) => {
      const x = r * Math.cos(a), y = r * Math.sin(a);
      if (i === 0 && k === 0) s.moveTo(x, y);
      else s.lineTo(x, y);
    });
    s.absarc(0, 0, rRoot, a0 + step * 0.6, a0 + step, false);
  }
  const bore = new THREE.Path();
  bore.absarc(0, 0, 10, 0, Math.PI * 2, true);
  s.holes.push(bore);
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * Math.PI * 2;
    const h = new THREE.Path();
    h.absarc(26 * Math.cos(a), 26 * Math.sin(a), 6.5, 0, Math.PI * 2, true);
    s.holes.push(h);
  }
  const g = new THREE.ExtrudeGeometry(s, { depth: 14, bevelEnabled: true, bevelThickness: 0.8, bevelSize: 0.8, bevelSegments: 2, curveSegments: 24 });
  const root = tagNode(new THREE.Group(), 'Ruota dentata Z24', 'part');
  root.add(makeBody('Ruota dentata Z24', g, 0x7fa37a));
  root.userData.material = mat('pa6');
  return { root, format: 'Esempio (parte)', units: 'mm', upAxis: 'z', meta: { Descrizione: 'Parte di esempio creata dal visore', Denti: '24' }, warnings: [] };
}

/** flat face at height z (normal up or down): outer circle with round holes */
function annulus(r: number, holes: [number, number, number][], z: number, up: boolean, seg = 96) {
  // the same 96 points as the turned faces (no repeated start point), so the edges meet exactly
  const circle = (cx: number, cy: number, rr: number, cw: boolean) => {
    const pts: THREE.Vector2[] = [];
    for (let i = 0; i < seg; i++) {
      const a = ((cw ? -i : i) / seg) * Math.PI * 2;
      pts.push(new THREE.Vector2(cx + rr * Math.cos(a), cy + rr * Math.sin(a)));
    }
    return pts;
  };
  const s = new THREE.Shape(circle(0, 0, r, false));
  for (const [x, y, hr] of holes) s.holes.push(new THREE.Path(circle(x, y, hr, true)));
  const g = new THREE.ShapeGeometry(s);
  if (!up) g.rotateX(Math.PI); // facing down (the holes are symmetric, so the mirror is harmless)
  g.translate(0, 0, z);
  return g;
}

/** surface turned around the Z axis from a profile (radius, height); every segment keeps sharp edges */
function turned(profile: [number, number][], seg = 96) {
  const out: THREE.BufferGeometry[] = [];
  for (let i = 0; i + 1 < profile.length; i++) {
    const g = new THREE.LatheGeometry(
      [profile[i], profile[i + 1]].map(([r, h]) => new THREE.Vector2(r, h)),
      seg,
    );
    g.rotateX(Math.PI / 2);
    out.push(g.toNonIndexed());
  }
  return out.length === 1 ? out[0] : mergeGeometries(out)!;
}

/** one closed body from several surfaces (flat faces, turned faces) */
function solid(parts: THREE.BufferGeometry[]) {
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)))!;
}

export function demoFlange(): LoadedModel {
  // weld-neck flange DN40: disc Ø120 × 12 with 8 holes Ø9 on Ø96, neck Ø52 → Ø60, bore Ø40 open on both ends
  const boltR = 48, holeR = 4.5;
  const holes: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
    holes.push([boltR * Math.cos(a), boltR * Math.sin(a), holeR]);
  }
  const parts: THREE.BufferGeometry[] = [
    annulus(60, [[0, 0, 20], ...holes], 0, false), // bottom face, with the bore open
    annulus(60, [[0, 0, 30], ...holes], 12, true), // top face of the disc, around the neck
    turned([
      [60, 0],
      [60, 12],
    ]), // rim
    turned([
      [30, 12],
      [26, 16],
      [26, 48],
      [20, 48],
      [20, 0],
    ]), // neck and bore
  ];
  for (const [x, y] of holes) {
    const h = turned(
      [
        [holeR, 12],
        [holeR, 0],
      ],
      96,
    );
    h.translate(x, y, 0);
    parts.push(h);
  }
  const root = tagNode(new THREE.Group(), 'Flangia DN40', 'assembly');
  const fl = tagNode(new THREE.Group(), 'Flangia', 'part');
  fl.add(makeBody('Flangia', solid(parts), 0xa7b4c2));
  fl.userData.material = mat('cast-grey');
  root.add(fl);
  // flat gasket under the flange, inside the bolt circle
  const gg = solid([
    annulus(42, [[0, 0, 20]], -2, false),
    annulus(42, [[0, 0, 20]], 0, true),
    turned([
      [42, -2],
      [42, 0],
    ]),
    turned([
      [20, 0],
      [20, -2],
    ]),
  ]);
  const gasket = tagNode(new THREE.Group(), 'Guarnizione', 'part');
  gasket.add(makeBody('Guarnizione', gg, 0x2b2b2b));
  gasket.userData.material = mat('epdm');
  root.add(gasket);
  const bolts = tagNode(new THREE.Group(), 'Viti', 'assembly');
  holes.forEach(([x, y], i) => {
    const b = tagNode(bolt(25, 4), `Vite TE M8×25 – ${i + 1}`, 'part');
    b.position.set(x, y, 12); // head on the flange, through the hole
    bolts.add(b);
  });
  bolts.userData.material = mat('inox316');
  root.add(bolts);
  return { root, format: 'Esempio (assieme)', units: 'mm', upAxis: 'z', meta: { Descrizione: 'Assieme di esempio creato dal visore' }, warnings: [] };
}

export const DEMOS = [
  { id: 'bracket', title: 'Supporto cuscinetto', sub: 'Assieme · 8 componenti · acciai', make: demoBracket, color: '#6f8fb3' },
  { id: 'gear', title: 'Ruota dentata', sub: 'Parte singola · nylon PA6', make: demoGear, color: '#7fa37a' },
  { id: 'flange', title: 'Flangia con bulloni', sub: 'Assieme · 10 componenti · ghisa, inox, EPDM', make: demoFlange, color: '#a7b4c2' },
];
