import * as THREE from 'three';
import { makeBody, makeMaterial, tagNode, DEFAULT_COLOR } from './common';
import { repairFlatFaces } from './meshfix';

interface OcctMesh {
  name: string;
  color?: [number, number, number];
  brep_faces?: { first: number; last: number; color: [number, number, number] | null }[];
  attributes: { position: { array: number[] }; normal?: { array: number[] } };
  index: { array: number[] };
}
interface OcctNode {
  name: string;
  meshes: number[];
  children: OcctNode[];
}
interface OcctResult {
  success: boolean;
  root: OcctNode;
  meshes: OcctMesh[];
}

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (r: OcctResult) => void; reject: (e: Error) => void }>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./occt/worker.js', document.baseURI));
    worker.onmessage = (ev) => {
      const { id, ok, result, error } = ev.data;
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (ok) p.resolve(result);
      else p.reject(new Error(error));
    };
    worker.onerror = (ev) => {
      for (const p of pending.values()) p.reject(new Error(ev.message || 'Errore del lettore CAD'));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  return worker;
}

export function readCad(format: 'step' | 'iges' | 'brep', data: Uint8Array, quality: 'normale' | 'alta' = 'normale'): Promise<OcctResult> {
  const id = ++seq;
  const w = getWorker();
  const buffer = data.slice().buffer;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    w.postMessage(
      {
        id,
        format,
        buffer,
        params: {
          linearUnit: 'millimeter',
          linearDeflectionType: 'bounding_box_ratio',
          linearDeflection: quality === 'alta' ? 0.0005 : 0.001,
          angularDeflection: quality === 'alta' ? 0.25 : 0.5,
        },
      },
      [buffer],
    );
  });
}

function toColor(c?: [number, number, number] | null) {
  return c ? new THREE.Color(c[0], c[1], c[2]) : null;
}

function buildMesh(m: OcctMesh, fallbackName: string) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(m.attributes.position.array, 3));
  if (m.attributes.normal) g.setAttribute('normal', new THREE.Float32BufferAttribute(m.attributes.normal.array, 3));
  const idx = m.index.array;
  g.setIndex(idx.length > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  const base = toColor(m.color) ?? new THREE.Color(DEFAULT_COLOR);
  const faces = m.brep_faces || [];
  if (faces.length) {
    // CAD face of each triangle, used by the 2D drawings to find the real edges
    const fo = new Int32Array(idx.length / 3).fill(-1);
    faces.forEach((f, fi) => {
      for (let t = f.first; t <= f.last; t++) fo[t] = fi;
    });
    g.userData.faceOf = fo;
  }
  const colored = faces.some((f) => f.color);
  if (colored) {
    const mats: THREE.Material[] = [];
    const keyToIdx = new Map<string, number>();
    const matFor = (c: THREE.Color) => {
      const k = c.getHexString();
      if (!keyToIdx.has(k)) {
        keyToIdx.set(k, mats.length);
        mats.push(makeMaterial(c));
      }
      return keyToIdx.get(k)!;
    };
    let curMat = -1;
    let start = 0;
    let count = 0;
    for (const f of faces) {
      const mi = matFor(toColor(f.color) ?? base);
      const s = f.first * 3;
      const c = (f.last - f.first + 1) * 3;
      if (mi === curMat && s === start + count) count += c;
      else {
        if (count) g.addGroup(start, count, curMat);
        curMat = mi;
        start = s;
        count = c;
      }
    }
    if (count) g.addGroup(start, count, curMat);
    return makeBody(m.name || fallbackName, g, mats.length === 1 ? mats[0] : mats);
  }
  return makeBody(m.name || fallbackName, g, base);
}

export async function loadCad(format: 'step' | 'iges' | 'brep', data: Uint8Array, fileStem: string) {
  const res = await readCad(format, data);
  if (!res || !res.success) throw new Error('Il file non è stato letto: potrebbe essere danneggiato o in una variante non supportata.');
  // flat faces that OpenCascade triangulated wrongly (they can cover holes) are rebuilt
  let repaired = 0;
  for (const m of res.meshes) {
    try {
      repaired += repairFlatFaces(m);
    } catch {
      /* keep the original triangles */
    }
  }
  let counter = 0;
  const visit = (n: OcctNode, depth: number): THREE.Object3D => {
    const name = n.name || (depth === 0 ? fileStem : `Parte ${++counter}`);
    const g = new THREE.Group();
    n.meshes.forEach((mi, k) => {
      const mesh = buildMesh(res.meshes[mi], n.meshes.length > 1 ? `${name} – corpo ${k + 1}` : name);
      g.add(mesh);
    });
    for (const c of n.children) g.add(visit(c, depth + 1));
    const hasSub = n.children.length > 0;
    return tagNode(g, name, hasSub ? 'assembly' : 'part');
  };
  let top = res.root;
  // skip unnamed wrapper levels that hold a single node
  while (!top.meshes.length && top.children.length === 1 && (!top.name || top.name === top.children[0].name)) top = top.children[0];
  const root = visit(top, 0);
  if (!top.name) root.name = fileStem;
  root.userData.repairedFaces = repaired;
  return root;
}
