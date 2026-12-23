import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ThreeMFLoader } from 'three/examples/jsm/loaders/3MFLoader.js';
import { unzipSync, strFromU8 } from 'fflate';
import { makeBody, tagNode, stem, extOf, toArrayBuffer, classifyTree, makeMaterial, baseName } from './common';
import { loadCad } from './step';
import { loadSolidWorks } from './solidworks';
import { loadEdrawings } from './edrawings';
import { loadBlend } from './blend';
import { loadSolidcraft } from './solidcraft';
import type { LoadedModel, SourceFile, Progress } from './types';

export type { LoadedModel, SourceFile } from './types';

export interface FormatInfo {
  ext: string;
  label: string;
  group: 'CAD' | 'SolidWorks' | 'Mesh' | 'Documento' | 'SolidCraft';
}

export const FORMATS: FormatInfo[] = [
  { ext: 'step', label: 'STEP', group: 'CAD' },
  { ext: 'stp', label: 'STEP', group: 'CAD' },
  { ext: 'iges', label: 'IGES', group: 'CAD' },
  { ext: 'igs', label: 'IGES', group: 'CAD' },
  { ext: 'brep', label: 'OpenCascade BREP', group: 'CAD' },
  { ext: 'sc', label: 'SolidCraft', group: 'SolidCraft' },
  { ext: 'sldprt', label: 'Parte SolidWorks', group: 'SolidWorks' },
  { ext: 'sldasm', label: 'Assieme SolidWorks', group: 'SolidWorks' },
  { ext: 'slddrw', label: 'Tavola SolidWorks (anteprima)', group: 'SolidWorks' },
  { ext: 'easm', label: 'Assieme eDrawings', group: 'SolidWorks' },
  { ext: 'eprt', label: 'Parte eDrawings', group: 'SolidWorks' },
  { ext: 'edrw', label: 'Tavola eDrawings', group: 'SolidWorks' },
  { ext: 'stl', label: 'STL', group: 'Mesh' },
  { ext: '3mf', label: '3MF', group: 'Mesh' },
  { ext: 'obj', label: 'Wavefront OBJ', group: 'Mesh' },
  { ext: 'ply', label: 'PLY', group: 'Mesh' },
  { ext: 'glb', label: 'glTF binario', group: 'Mesh' },
  { ext: 'gltf', label: 'glTF', group: 'Mesh' },
  { ext: 'blend', label: 'Blender', group: 'Mesh' },
  { ext: 'epub', label: 'EPUB con modelli 3D', group: 'Documento' },
  { ext: '3dvp', label: 'Progetto 3D Visor PRO (modello, quote e tavola)', group: 'Documento' },
];

export const SUPPORTED_EXTS = FORMATS.map((f) => f.ext);

export function isSupported(name: string) {
  return SUPPORTED_EXTS.includes(extOf(name));
}

function result(root: THREE.Object3D, format: string, extra: Partial<LoadedModel> = {}): LoadedModel {
  classifyTree(root);
  return { root, format, units: 'mm', upAxis: 'z', meta: {}, warnings: [], ...extra };
}

function loadStl(src: SourceFile): LoadedModel {
  const geom = new STLLoader().parse(toArrayBuffer(src.data));
  const name = stem(src.name);
  const hasColor = !!geom.getAttribute('color');
  const root = tagNode(new THREE.Group(), name, 'part');
  root.add(makeBody(name, geom, hasColor ? makeMaterial(0xffffff, { vertexColors: true }) : undefined));
  const head = new TextDecoder().decode(src.data.subarray(0, 80));
  const binary = !/^solid\s/i.test(head) || src.data.length === 84 + new DataView(toArrayBuffer(src.data)).getUint32(80, true) * 50;
  const meta: Record<string, string> = { Codifica: binary ? 'Binario' : 'Testo (ASCII)' };
  const hdr = head.replace(/[^\x20-\x7e]/g, '').trim();
  if (hdr && binary) meta['Intestazione'] = hdr.slice(0, 70);
  return result(root, 'STL', { meta, units: 'mm (presunti)' });
}

function loadObj(src: SourceFile): LoadedModel {
  const obj = new OBJLoader().parse(strFromU8(src.data));
  obj.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      if (!m.geometry.getAttribute('normal')) m.geometry.computeVertexNormals();
      m.material = makeMaterial(undefined, { vertexColors: !!m.geometry.getAttribute('color') });
    }
  });
  tagNode(obj, stem(src.name), obj.children.length > 1 ? 'assembly' : 'part');
  let i = 0;
  obj.children.forEach((c) => (c.name = c.name || `Oggetto ${++i}`));
  return result(obj, 'Wavefront OBJ', { upAxis: 'y', units: 'unità del file' });
}

function loadPly(src: SourceFile): LoadedModel {
  const geom = new PLYLoader().parse(toArrayBuffer(src.data));
  const name = stem(src.name);
  const root = tagNode(new THREE.Group(), name, 'part');
  if (geom.index) {
    root.add(makeBody(name, geom));
  } else {
    // point cloud
    const pts = new THREE.Points(geom, new THREE.PointsMaterial({ size: 1.5, sizeAttenuation: false, vertexColors: !!geom.getAttribute('color'), color: geom.getAttribute('color') ? 0xffffff : 0x9fb3c8 }));
    root.add(tagNode(pts, name + ' (nuvola di punti)', 'body'));
  }
  return result(root, 'PLY', { upAxis: 'y', units: 'unità del file' });
}

async function loadGltf(src: SourceFile, isGlb: boolean): Promise<LoadedModel> {
  const manager = new THREE.LoadingManager();
  const urls: string[] = [];
  const warnings: string[] = [];
  if (!isGlb && src.readRelated) {
    // pre-load external buffers and textures
    const json = JSON.parse(strFromU8(src.data));
    const refs = new Set<string>();
    for (const b of json.buffers || []) if (b.uri && !b.uri.startsWith('data:')) refs.add(b.uri);
    for (const im of json.images || []) if (im.uri && !im.uri.startsWith('data:')) refs.add(im.uri);
    const map = new Map<string, string>();
    for (const r of refs) {
      const f = await src.readRelated(decodeURIComponent(r));
      if (f) {
        const u = URL.createObjectURL(new Blob([f.data.slice()]));
        urls.push(u);
        map.set(r, u);
      } else warnings.push(`File collegato mancante: ${r}`);
    }
    manager.setURLModifier((url) => {
      for (const [k, v] of map) if (url.endsWith(k) || url.endsWith(encodeURI(k))) return v;
      return url;
    });
  }
  const loader = new GLTFLoader(manager);
  const gltf = await loader.parseAsync(isGlb ? toArrayBuffer(src.data) : strFromU8(src.data), '');
  const scene = gltf.scene;
  const root = tagNode(new THREE.Group(), stem(src.name), 'assembly');
  root.add(scene);
  scene.name = scene.name || 'Scena';
  root.scale.setScalar(1000); // glTF uses metres
  let i = 0;
  scene.traverse((o) => {
    if (!o.name) o.name = (o as THREE.Mesh).isMesh ? `Mesh ${++i}` : `Nodo ${++i}`;
    const m = o as THREE.Mesh;
    if (m.isMesh) {
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mm) => {
        mm.side = THREE.DoubleSide;
        (mm as THREE.MeshStandardMaterial).polygonOffset = true;
        (mm as THREE.MeshStandardMaterial).polygonOffsetFactor = 1;
      });
    }
  });
  const meta: Record<string, string> = {};
  const asset = gltf.asset || {};
  if (asset.generator) meta['Generato da'] = asset.generator;
  if (asset.version) meta['Versione glTF'] = asset.version;
  if (asset.copyright) meta['Copyright'] = asset.copyright;
  setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 30000);
  return result(root, isGlb ? 'glTF binario (GLB)' : 'glTF', { upAxis: 'y', units: 'm → mm', meta, warnings });
}

function load3mf(src: SourceFile): LoadedModel {
  const meta: Record<string, string> = {};
  let unit = 'millimeter';
  try {
    const zip = unzipSync(src.data, { filter: (f) => /\.model$/i.test(f.name) });
    const key = Object.keys(zip).find((k) => /3D\/.*\.model$/i.test(k)) || Object.keys(zip)[0];
    if (key) {
      const xml = strFromU8(zip[key]);
      const um = /<model[^>]*\sunit="([^"]+)"/.exec(xml);
      if (um) unit = um[1];
      for (const m of xml.matchAll(/<metadata\s+name="([^"]+)"[^>]*>([^<]*)<\/metadata>/g)) {
        const label: Record<string, string> = { Title: 'Titolo', Designer: 'Autore', Description: 'Descrizione', Application: 'Applicazione', Copyright: 'Copyright', CreationDate: 'Creato', ModificationDate: 'Modificato', License: 'Licenza' };
        const v = m[2].trim();
        if (v) meta[label[m[1]] || m[1]] = v.slice(0, 200);
      }
    }
  } catch {
    /* metadata is optional */
  }
  const group = new ThreeMFLoader().parse(toArrayBuffer(src.data));
  const scale: Record<string, number> = { micron: 0.001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 };
  const root = tagNode(new THREE.Group(), stem(src.name), 'assembly');
  root.add(group);
  root.scale.setScalar(scale[unit] ?? 1);
  group.name = 'Piatto';
  let o = 0;
  let p = 0;
  group.traverse((n) => {
    const m = n as THREE.Mesh;
    if (m.isMesh) {
      if (!m.name) m.name = `Parte ${++p}`;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      mats.forEach((mm) => (mm.side = THREE.DoubleSide));
    } else if (n !== group && !n.name) n.name = `Oggetto ${++o}`;
  });
  const unitLabel: Record<string, string> = { micron: 'µm', millimeter: 'mm', centimeter: 'cm', inch: 'pollici', foot: 'piedi', meter: 'm' };
  return result(root, '3MF', { meta, units: unitLabel[unit] || unit, source3mf: src.data });
}

async function loadEpub(src: SourceFile, progress: Progress): Promise<LoadedModel> {
  const zip = unzipSync(src.data);
  const meta: Record<string, string> = {};
  const opfKey = Object.keys(zip).find((k) => /\.opf$/i.test(k));
  let coverUrl: string | undefined;
  if (opfKey) {
    const opf = strFromU8(zip[opfKey]);
    const grab = (tag: string) => {
      const m = new RegExp('<dc:' + tag + '[^>]*>([^<]*)</dc:' + tag + '>').exec(opf);
      return m ? m[1].trim() : '';
    };
    const t = grab('title');
    if (t) meta['Titolo'] = t;
    const a = grab('creator');
    if (a) meta['Autore'] = a;
    const pub = grab('publisher');
    if (pub) meta['Editore'] = pub;
    const lang = grab('language');
    if (lang) meta['Lingua'] = lang;
    // cover image
    const coverId = /<meta[^>]*name="cover"[^>]*content="([^"]+)"/.exec(opf)?.[1];
    const coverItem =
      /<item[^>]*properties="[^"]*cover-image[^"]*"[^>]*>/.exec(opf)?.[0] ||
      (coverId ? new RegExp('<item[^>]*id="' + coverId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '"[^>]*>').exec(opf)?.[0] : undefined);
    const href = coverItem ? /href="([^"]+)"/.exec(coverItem)?.[1] : undefined;
    if (href) {
      const dir = opfKey.includes('/') ? opfKey.slice(0, opfKey.lastIndexOf('/') + 1) : '';
      const full = normalizeZipPath(dir + decodeURIComponent(href));
      const bytes = zip[full];
      if (bytes) coverUrl = URL.createObjectURL(new Blob([bytes.slice()], { type: /\.png$/i.test(full) ? 'image/png' : 'image/jpeg' }));
    }
  }
  const modelExts = ['glb', 'gltf', 'stl', 'obj', 'ply', '3mf', 'step', 'stp', 'iges', 'igs'];
  const entries = Object.keys(zip).filter((k) => modelExts.includes(extOf(k)));
  const root = tagNode(new THREE.Group(), meta['Titolo'] || stem(src.name), 'assembly');
  const warnings: string[] = [];
  let upAxis: 'y' | 'z' = 'y';
  for (const k of entries) {
    progress(`Apro ${baseName(k)} dal libro…`);
    const dir = k.includes('/') ? k.slice(0, k.lastIndexOf('/') + 1) : '';
    const inner: SourceFile = {
      name: baseName(k),
      data: zip[k],
      readRelated: async (p) => {
        const full = normalizeZipPath(dir + p.replace(/\\/g, '/'));
        const d = zip[full] || zip[Object.keys(zip).find((z) => z.toLowerCase().endsWith('/' + baseName(p).toLowerCase())) || ''];
        return d ? { name: baseName(p), data: d } : null;
      },
    };
    try {
      const m = await loadModel(inner, progress);
      const holder = tagNode(new THREE.Group(), baseName(k), 'part');
      if (m.upAxis !== upAxis && entries.length > 1 && m.upAxis === 'z') holder.rotation.x = -Math.PI / 2;
      if (entries.length === 1) upAxis = m.upAxis;
      holder.add(m.root);
      root.add(holder);
      warnings.push(...m.warnings);
    } catch (e) {
      warnings.push(`${baseName(k)}: ${(e as Error).message}`);
    }
  }
  meta['Modelli 3D nel libro'] = String(entries.length);
  return {
    root,
    format: 'EPUB',
    units: 'unità dei modelli',
    upAxis,
    meta,
    warnings,
    preview: coverUrl,
    notice: entries.length ? undefined : 'Questo EPUB non contiene modelli 3D (glTF, GLB, STL, OBJ, 3MF, STEP). Viene mostrata la copertina.',
  };
}

function normalizeZipPath(p: string) {
  const parts: string[] = [];
  for (const s of p.split('/')) {
    if (s === '..') parts.pop();
    else if (s !== '.' && s !== '') parts.push(s);
  }
  return parts.join('/');
}

export async function loadModel(src: SourceFile, progress: Progress = () => {}): Promise<LoadedModel> {
  const ext = extOf(src.name);
  const name = stem(src.name);
  switch (ext) {
    case 'stl':
      return loadStl(src);
    case 'step':
    case 'stp':
      progress('Converto la geometria STEP…');
      {
        const root = await loadCad('step', src.data, name);
        return result(root, 'STEP', { units: 'mm', meta: stepMeta(src.data), exactStep: src.data, warnings: repairNote(root) });
      }
    case 'iges':
    case 'igs':
      progress('Converto la geometria IGES…');
      {
        const root = await loadCad('iges', src.data, name);
        return result(root, 'IGES', { units: 'mm', warnings: repairNote(root) });
      }
    case 'brep':
      progress('Converto la geometria BREP…');
      {
        const root = await loadCad('brep', src.data, name);
        return result(root, 'BREP', { units: 'mm', warnings: repairNote(root) });
      }
    case 'obj':
      return loadObj(src);
    case 'ply':
      return loadPly(src);
    case 'glb':
      return loadGltf(src, true);
    case 'gltf':
      return loadGltf(src, false);
    case '3mf':
      return load3mf(src);
    case 'epub':
      return loadEpub(src, progress);
    case 'sldprt':
    case 'sldasm':
    case 'slddrw':
      progress('Leggo il file SolidWorks…');
      return loadSolidWorks(src);
    case 'blend':
      return loadBlend(src, progress, (s) => loadGltf(s, true));
    case 'sc':
      progress('Apro il file SolidCraft…');
      return loadSolidcraft(src, progress, load3mf);
    case 'easm':
    case 'eprt':
    case 'edrw':
      progress('Leggo il file eDrawings…');
      return loadEdrawings(src);
    default:
      throw new Error(`Il formato .${ext} non è supportato.`);
  }
}

function repairNote(root: THREE.Object3D): string[] {
  const n = root.userData.repairedFaces as number | undefined;
  return n ? [`Il file contiene ${n === 1 ? 'una faccia piana difettosa' : `${n} facce piane difettose`} (bordo che si interseca): ${n === 1 ? 'è stata ricostruita' : 'sono state ricostruite'} dai bordi delle facce vicine.`] : [];
}

function stepMeta(data: Uint8Array): Record<string, string> {
  const head = new TextDecoder('latin1').decode(data.subarray(0, 4000));
  const meta: Record<string, string> = {};
  const fname = /FILE_NAME\s*\(\s*'([^']*)'\s*,\s*'([^']*)'\s*,\s*\(([^)]*)\)\s*,\s*\(([^)]*)\)\s*,\s*'([^']*)'\s*,\s*'([^']*)'/.exec(head);
  if (fname) {
    if (fname[2]) meta['Data'] = fname[2];
    const author = fname[3].replace(/'/g, '').trim();
    if (author) meta['Autore'] = author;
    const org = fname[4].replace(/'/g, '').trim();
    if (org) meta['Organizzazione'] = org;
    if (fname[5]) meta['Esportato con'] = fname[5];
    if (fname[6]) meta['Sistema'] = fname[6];
  }
  const schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/.exec(head);
  if (schema) meta['Schema'] = schema[1].split(' ')[0];
  return meta;
}
