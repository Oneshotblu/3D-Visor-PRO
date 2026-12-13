// eDrawings files (.easm, .eprt, .edrw). Read by the Windows program with the open-source
// edrawings-core library; the browser preview cannot read them.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { invoke } from '@tauri-apps/api/core';
import { makeBody, makeMaterial, stem, tagNode } from './common';
import type { LoadedModel, SourceFile } from './types';

interface EdBody {
  name: string | null;
  positions: number[];
  normals: number[];
  indices: number[];
}
interface EdInstance {
  matrix: number[];
  body: number;
  color: [number, number, number, number];
  name: string;
  path: string;
  visible: boolean;
}
interface EdResult {
  modelName: string | null;
  writer: string | null;
  mmPerUnit: number | null;
  bodies: EdBody[];
  instances: EdInstance[];
  preview: string | null;
  previewType: string | null;
  notes: string[];
}

const desktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export async function loadEdrawings(src: SourceFile): Promise<LoadedModel> {
  if (!desktop()) throw new Error('i file eDrawings si aprono nel programma per Windows; questa anteprima nel browser non li legge.');
  let res: EdResult;
  try {
    res = src.path
      ? await invoke<EdResult>('read_edrawings', { path: src.path })
      : await invoke<EdResult>('read_edrawings_bytes', { data: Array.from(src.data), name: src.name });
  } catch (e) {
    throw new Error(`questo file eDrawings non è leggibile (${String(e)}).`);
  }

  const geoms = res.bodies.map((b) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.positions, 3));
    if (b.normals.length === b.positions.length) g.setAttribute('normal', new THREE.Float32BufferAttribute(b.normals, 3));
    g.setIndex(b.indices);
    if (!g.getAttribute('normal')) g.computeVertexNormals();
    return g;
  });

  const title = res.modelName || stem(src.name);
  const hasPaths = res.instances.some((i) => i.path);
  const root = tagNode(new THREE.Group(), title, hasPaths ? 'assembly' : 'part');
  root.scale.setScalar(res.mmPerUnit && res.mmPerUnit > 0 ? res.mmPerUnit : 1);

  // one occurrence = same component path + same placement; its bodies become one mesh
  interface Occ {
    path: string;
    name: string;
    matrix: number[];
    bodies: number[];
    color: [number, number, number, number];
    visible: boolean;
  }
  const occs = new Map<string, Occ>();
  for (const inst of res.instances) {
    if (!geoms[inst.body]) continue;
    const key = `${inst.path}|${inst.matrix.map((v) => v.toFixed(6)).join(',')}|${inst.color.join(',')}`;
    let o = occs.get(key);
    if (!o) {
      o = { path: inst.path, name: inst.name || inst.path.split('/').pop() || 'Corpo', matrix: inst.matrix, bodies: [], color: inst.color, visible: inst.visible };
      occs.set(key, o);
    }
    o.bodies.push(inst.body);
    o.visible = o.visible || inst.visible;
  }

  // assembly folders from the component paths
  const folders = new Map<string, THREE.Object3D>([['', root]]);
  const folder = (path: string): THREE.Object3D => {
    if (folders.has(path)) return folders.get(path)!;
    const cut = path.lastIndexOf('/');
    const parent = folder(cut >= 0 ? path.slice(0, cut) : '');
    const g = tagNode(new THREE.Group(), path.slice(cut + 1), 'assembly');
    parent.add(g);
    folders.set(path, g);
    return g;
  };

  const merged = new Map<string, THREE.BufferGeometry>();
  const geometryFor = (bodies: number[]) => {
    const key = [...bodies].sort((a, b) => a - b).join(',');
    let g = merged.get(key);
    if (!g) {
      const list = bodies.map((b) => geoms[b]);
      g = (list.length === 1 ? list[0] : mergeGeometries(list, false)) ?? list[0];
      merged.set(key, g);
    }
    return g;
  };

  const counts = new Map<string, number>();
  for (const o of occs.values()) counts.set(o.path, (counts.get(o.path) || 0) + 1);
  const seen = new Map<string, number>();
  for (const o of occs.values()) {
    const n = (seen.get(o.path) || 0) + 1;
    seen.set(o.path, n);
    const label = (counts.get(o.path) || 1) > 1 ? `${o.name} <${n}>` : o.name;
    const cut = o.path.lastIndexOf('/');
    const parent = o.path ? folder(cut >= 0 ? o.path.slice(0, cut) : '') : root;
    const part = tagNode(new THREE.Group(), label, 'part');
    part.matrix.fromArray(o.matrix);
    part.matrix.decompose(part.position, part.quaternion, part.scale);
    const [r, g, b, a] = o.color;
    const mat = makeMaterial(new THREE.Color(r / 255, g / 255, b / 255).convertSRGBToLinear(), { opacity: a / 255 });
    part.add(makeBody(label, geometryFor(o.bodies), mat));
    if (!o.visible) {
      part.visible = false;
      part.userData.hiddenByFile = true;
    }
    parent.add(part);
  }

  const meta: Record<string, string> = {};
  if (res.writer) meta['Creato con'] = res.writer;
  meta['Corpi'] = String(res.bodies.length);
  const warnings: string[] = [];
  if (hasPaths) warnings.push('Le posizioni delle parti sono ricostruite dal file eDrawings: in casi rari possono differire da eDrawings.');
  if (!res.mmPerUnit) warnings.push('Il file non indica le unità: si assumono millimetri.');
  let preview: string | undefined;
  if (res.preview) {
    const bin = Uint8Array.from(atob(res.preview), (c) => c.charCodeAt(0));
    preview = URL.createObjectURL(new Blob([bin], { type: res.previewType || 'image/png' }));
  }
  const ext = src.name.toLowerCase().split('.').pop();
  const empty = occs.size === 0;
  return {
    root,
    format: ext === 'easm' ? 'Assieme eDrawings' : ext === 'edrw' ? 'Tavola eDrawings' : 'Parte eDrawings',
    units: res.mmPerUnit ? 'mm' : 'mm (presunti)',
    upAxis: 'y',
    meta,
    warnings,
    preview,
    notice: empty ? 'In questo file eDrawings non c’è una geometria 3D leggibile. Viene mostrata l’anteprima salvata nel file.' : undefined,
  };
}
