import * as THREE from 'three';
import { makeBody, tagNode, stem, baseName } from './common';
import type { LoadedModel, SourceFile } from './types';
import {
  readSwStreams,
  swDocKind,
  swPartMesh,
  swAssemblyTree,
  swAssemblyCache,
  swPreview,
  swProperties,
  type SwComponent,
  type SwMesh,
} from './swcore';

const SW_COLOR = 0xc9ced6;

function meshFromSw(name: string, m: SwMesh) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(m.positions, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(m.normals, 3));
  if (m.faceIds?.length) g.userData.faceOf = m.faceIds;
  return makeBody(name, g, SW_COLOR);
}

interface Ctx {
  src: SourceFile;
  warnings: string[];
  missing: string[];
  cache: Map<string, Promise<SwMesh | null>>;
  depth: number;
}

async function readPartFile(ctx: Ctx, file: string): Promise<SwMesh | null> {
  const key = baseName(file).toLowerCase();
  if (!ctx.cache.has(key)) {
    ctx.cache.set(
      key,
      (async () => {
        if (!ctx.src.readRelated) return null;
        const f = await ctx.src.readRelated(file);
        if (!f) return null;
        const { streams } = readSwStreams(f.data);
        return swPartMesh(streams);
      })(),
    );
  }
  return ctx.cache.get(key)!;
}

async function buildComponents(ctx: Ctx, comps: SwComponent[], parent: THREE.Object3D) {
  for (const c of comps) {
    if (c.suppressed) continue;
    const node = new THREE.Group();
    node.matrixAutoUpdate = false;
    node.matrix.fromArray(c.transform);
    node.matrix.decompose(node.position, node.quaternion, node.scale);
    node.matrixAutoUpdate = true;
    const label = c.name;
    if (c.isAssembly) {
      tagNode(node, label, 'assembly');
      let kids = c.children;
      if (!kids.length && ctx.src.readRelated && ctx.depth < 12) {
        const f = await ctx.src.readRelated(c.file);
        if (f) {
          const { streams } = readSwStreams(f.data);
          kids = swAssemblyTree(streams, f.name) || [];
        }
      }
      if (!kids.length) {
        ctx.missing.push(baseName(c.file));
        tagNode(node, label, 'missing');
      }
      ctx.depth++;
      await buildComponents(ctx, kids, node);
      ctx.depth--;
    } else {
      const m = await readPartFile(ctx, c.file);
      if (m) {
        tagNode(node, label, 'part');
        node.add(meshFromSw(label, m));
      } else {
        ctx.missing.push(baseName(c.file));
        tagNode(node, label, 'missing');
        node.userData.file = c.file;
      }
    }
    if (c.hidden) node.visible = false;
    parent.add(node);
  }
}

export async function loadSolidWorks(src: SourceFile): Promise<LoadedModel> {
  const { streams, oldFormat } = readSwStreams(src.data);
  if (!streams.size) throw new Error('Questo file SolidWorks non è leggibile (formato non riconosciuto o protetto).');
  const kind = swDocKind(streams, src.name);
  const meta = swProperties(streams);
  const warnings: string[] = [];
  const pv = swPreview(streams);
  const preview = pv ? URL.createObjectURL(new Blob([pv.bytes.slice()], { type: pv.mime })) : undefined;
  const title = stem(src.name);
  // the scene is in metres; scale to millimetres
  const root = tagNode(new THREE.Group(), title, kind === 'assembly' ? 'assembly' : 'part');
  root.scale.setScalar(1000);
  let notice: string | undefined;

  if (oldFormat) warnings.push('File SolidWorks di una versione vecchia (prima del 2015): la lettura è parziale.');

  if (kind === 'part') {
    const m = swPartMesh(streams);
    if (m) root.add(meshFromSw(title, m));
    else notice = 'In questo file non c’è una geometria 3D salvata. Viene mostrata l’anteprima salvata da SolidWorks.';
  } else if (kind === 'assembly') {
    const comps = swAssemblyTree(streams, src.name);
    const ctx: Ctx = { src, warnings, missing: [], cache: new Map(), depth: 0 };
    if (comps && comps.length) {
      await buildComponents(ctx, comps, root);
    }
    const anyMesh = (() => {
      let f = false;
      root.traverse((o) => ((o as THREE.Mesh).isMesh ? (f = true) : null));
      return f;
    })();
    if (!anyMesh) {
      // fall back to the tessellation cached inside the assembly (not positioned per component)
      const cached = swAssemblyCache(streams);
      if (cached.length) {
        cached.forEach((m, i) => root.add(tagNode(meshFromSw(`Geometria in cache ${i + 1}`, m), `Geometria in cache ${i + 1}`, 'body')));
        warnings.push('Le parti dell’assieme non sono state trovate: mostro la geometria salvata nell’assieme, le parti potrebbero risultare sovrapposte.');
      } else {
        notice = 'Le parti di questo assieme non sono state trovate. Tieni i file .SLDPRT nella stessa cartella dell’assieme.';
      }
    }
    if (ctx.missing.length) {
      const uniq = [...new Set(ctx.missing)];
      warnings.push(`Parti non trovate (${uniq.length}): ${uniq.slice(0, 6).join(', ')}${uniq.length > 6 ? '…' : ''}. Mettile nella stessa cartella dell’assieme.`);
    }
  } else {
    notice = 'Le tavole SolidWorks (.SLDDRW) non contengono un modello 3D: viene mostrata l’anteprima salvata nel file.';
  }

  if (notice && !preview) notice += ' Nessuna anteprima trovata nel file.';
  return {
    root,
    format: kind === 'assembly' ? 'Assieme SolidWorks' : kind === 'part' ? 'Parte SolidWorks' : 'Documento SolidWorks',
    units: 'mm',
    upAxis: 'y',
    meta,
    warnings,
    preview,
    notice,
  };
}
