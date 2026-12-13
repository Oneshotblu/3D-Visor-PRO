import * as THREE from 'three';
import { writeStep, writeStl } from '../src/export.ts';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const occt = await require('occt-import-js')();
const box = new THREE.BoxGeometry(100, 50, 20).toNonIndexed();
const cyl = new THREE.CylinderGeometry(10, 10, 40, 32).toNonIndexed(); cyl.translate(0, 0, 60);
const bodies = [{ name: 'Scatola', positions: box.getAttribute('position').array as Float32Array }, { name: 'Perno', positions: cyl.getAttribute('position').array as Float32Array }];
const step = writeStep(bodies, 'Prova');
const stl = writeStl(bodies, 'Prova');
console.log('step bytes', step.length, 'stl bytes', stl.length, 'tris', (box.getAttribute('position').count + cyl.getAttribute('position').count) / 3);
const r = occt.ReadStepFile(new TextEncoder().encode(step), null);
console.log('occt success', r.success, 'meshes', r.meshes.length, r.meshes.map((m: any) => [m.name, m.index.array.length / 3]));
const all = r.meshes.flatMap((m: any) => m.attributes.position.array);
const mn = [1e9,1e9,1e9], mx = [-1e9,-1e9,-1e9];
for (let i = 0; i < all.length; i += 3) for (let c = 0; c < 3; c++) { mn[c] = Math.min(mn[c], all[i+c]); mx[c] = Math.max(mx[c], all[i+c]); }
console.log('bbox', mn, mx);
