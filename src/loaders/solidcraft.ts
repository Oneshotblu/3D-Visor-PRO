// SolidCraft projects (.sc): a ZIP holding a proprietary B-rep that only SolidCraft can read.
// On the desktop SolidCraft's own converter turns it into a 3MF; in the browser we use the STEP
// an imported project carries, otherwise the saved thumbnail.
import * as THREE from 'three';
import { invoke } from '@tauri-apps/api/core';
import { unzipSync } from 'fflate';
import { tagNode, stem } from './common';
import { loadCad } from './step';
import { isDesktop } from '../platform';
import type { LoadedModel, SourceFile, Progress } from './types';

const PREVIEW_NOTICE = 'Per vedere il modello in 3D apri il file con la versione desktop e SolidCraft installato.';

export async function loadSolidcraft(src: SourceFile, progress: Progress, load3mf: (s: SourceFile) => LoadedModel): Promise<LoadedModel> {
  const title = stem(src.name);
  const warnings: string[] = [];
  if (isDesktop && src.path) {
    progress('Apro il file con SolidCraft…');
    try {
      const bytes = new Uint8Array(await invoke<ArrayBuffer>('read_solidcraft', { path: src.path }));
      const m = await load3mf({ name: title + '.3mf', data: bytes });
      m.root.name = title;
      return { ...m, format: 'SolidCraft', meta: { ...m.meta, 'Convertito con': 'SolidCraft' } };
    } catch (e) {
      warnings.push(typeof e === 'string' ? e : (e as Error).message);
    }
  }

  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(src.data);
  } catch {
    throw new Error('Il file SolidCraft non è leggibile: non è un archivio .sc valido.');
  }

  const stepKey = Object.keys(zip).find((k) => /(^|\/)blobs\/[^/]+\.step$/i.test(k));
  if (stepKey) {
    progress('Converto la geometria STEP…');
    const root = await loadCad('step', zip[stepKey], title);
    return { root, format: 'SolidCraft', units: 'mm', upAxis: 'z', meta: {}, warnings, exactStep: zip[stepKey] };
  }

  const thumbKey = Object.keys(zip).find((k) => /(^|\/)cache\/thumbnail\.png$/i.test(k));
  if (thumbKey) {
    return {
      root: tagNode(new THREE.Group(), title, 'part'),
      format: 'SolidCraft',
      units: 'mm',
      upAxis: 'z',
      meta: {},
      warnings,
      preview: URL.createObjectURL(new Blob([zip[thumbKey].slice()], { type: 'image/png' })),
      notice: PREVIEW_NOTICE,
    };
  }

  throw new Error('In questo file SolidCraft non c’è nulla da mostrare: la geometria si legge solo con SolidCraft installato.');
}
