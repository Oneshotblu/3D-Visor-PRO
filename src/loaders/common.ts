import * as THREE from 'three';
import type { NodeKind } from './types';

export const DEFAULT_COLOR = 0xb8c2cc;

const matCache = new Map<string, THREE.MeshStandardMaterial>();

export function makeMaterial(color: THREE.ColorRepresentation = DEFAULT_COLOR, opts: { vertexColors?: boolean; opacity?: number } = {}) {
  const c = new THREE.Color(color);
  const key = c.getHexString() + (opts.vertexColors ? 'v' : '') + (opts.opacity ?? 1);
  let m = matCache.get(key);
  if (!m) {
    m = new THREE.MeshStandardMaterial({
      color: c,
      metalness: 0.08,
      roughness: 0.55,
      side: THREE.DoubleSide,
      vertexColors: !!opts.vertexColors,
      polygonOffset: true,
      polygonOffsetFactor: 1,
      polygonOffsetUnits: 1,
      transparent: (opts.opacity ?? 1) < 1,
      opacity: opts.opacity ?? 1,
    });
    matCache.set(key, m);
  }
  // each mesh gets its own clone so highlighting / transparency can change per part
  return m.clone();
}

export function tagNode<T extends THREE.Object3D>(o: T, name: string, kind: NodeKind): T {
  o.name = name;
  o.userData.kind = kind;
  return o;
}

export function makeBody(name: string, geometry: THREE.BufferGeometry, color: THREE.ColorRepresentation | THREE.Material | THREE.Material[] = DEFAULT_COLOR) {
  if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const mat = color instanceof THREE.Material || Array.isArray(color) ? color : makeMaterial(color, { vertexColors: !!geometry.getAttribute('color') });
  const mesh = new THREE.Mesh(geometry, mat);
  return tagNode(mesh, name, 'body');
}

export function baseName(name: string) {
  return name.replace(/^.*[\\/]/, '');
}

export function stem(name: string) {
  return baseName(name).replace(/\.[^.]+$/, '');
}

export function extOf(name: string) {
  const m = /\.([^.\\/]+)$/.exec(name);
  return m ? m[1].toLowerCase() : '';
}

export function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  if (u8.byteOffset === 0 && u8.byteLength === u8.buffer.byteLength && u8.buffer instanceof ArrayBuffer) return u8.buffer;
  return u8.slice().buffer as ArrayBuffer;
}

/** Make every object directly under a group a "part" if it has no kind yet. */
export function classifyTree(root: THREE.Object3D) {
  root.traverse((o) => {
    if (o.userData.kind) return;
    if ((o as THREE.Mesh).isMesh) o.userData.kind = 'body';
    else if (o.children.some((c) => !(c as THREE.Mesh).isMesh)) o.userData.kind = 'assembly';
    else o.userData.kind = 'part';
  });
}
