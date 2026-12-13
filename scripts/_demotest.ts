// Checks the sample models: every body closed, volumes and weights.
import * as THREE from 'three';
import { DEMOS } from '../src/demos';
import { topology } from '../src/viewer/measure';

for (const d of DEMOS) {
  const m = d.make();
  m.root.updateMatrixWorld(true);
  let grams = 0;
  m.root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const t = topology(mesh.geometry);
    let open = 0;
    if (t)
      for (const [k, l] of t.edgeTris) {
        if (l.length === 2) continue;
        open++;
        const v0 = Math.floor(k / t.nv), v1 = k % t.nv;
        const P = (v: number) => [...t.pos.slice(v * 3, v * 3 + 3)].map((x) => x.toFixed(3)).join(',');
        console.log(`    edge ${P(v0)} -> ${P(v1)} tris ${l.length}`);
      }
    const pos = mesh.geometry.getAttribute('position');
    const idx = mesh.geometry.index;
    const n = idx ? idx.count : pos.count;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    let vol = 0;
    for (let i = 0; i < n; i += 3) {
      a.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(mesh.matrixWorld);
      b.fromBufferAttribute(pos, idx ? idx.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
      c.fromBufferAttribute(pos, idx ? idx.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
      vol += a.dot(b.clone().cross(c)) / 6;
    }
    let p: THREE.Object3D | null = o;
    let mat: { name: string; density: number } | undefined;
    while (p && !mat) {
      mat = p.userData.material;
      p = p.parent;
    }
    grams += (Math.abs(vol) / 1000) * (mat?.density ?? 0);
    if (open || vol < 0) console.log(`  ${d.id} ${o.name}: open edges ${open}, volume ${vol.toFixed(1)}`);
  });
  console.log(`${d.id}: ${(grams / 1000).toFixed(3)} kg`);
}
