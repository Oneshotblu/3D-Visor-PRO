// Blender files (.blend): converted to GLB by Blender itself when it is installed on this PC;
// otherwise the thumbnail Blender saves inside the file is shown.
import * as THREE from 'three';
import { invoke } from '@tauri-apps/api/core';
import { decompress as zstd } from 'fzstd';
import { stem, tagNode } from './common';
import type { LoadedModel, SourceFile, Progress } from './types';

const desktop = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

/** The preview image stored in the file's TEST block, as a PNG object URL. */
async function blendThumbnail(data: Uint8Array): Promise<string | undefined> {
  let d = data;
  if (d[0] === 0x28 && d[1] === 0xb5 && d[2] === 0x2f && d[3] === 0xfd) d = zstd(d);
  const head = new TextDecoder('latin1').decode(d.subarray(0, 17));
  if (!head.startsWith('BLENDER')) return undefined;
  const dv = new DataView(d.buffer, d.byteOffset, d.byteLength);
  // new layout "BLENDER17-01v0500": 17-byte header, 32-byte block headers with 64-bit lengths
  const v1 = /^BLENDER\d\d-01/.test(head);
  const ptr = v1 ? 8 : head[7] === '_' ? 4 : 8;
  let o = v1 ? 17 : 12;
  for (let guard = 0; guard < 200000 && o + 16 < d.length; guard++) {
    const code = String.fromCharCode(d[o], d[o + 1], d[o + 2], d[o + 3]);
    let len: number, dataStart: number;
    if (v1) {
      len = Number(dv.getBigUint64(o + 16, true));
      dataStart = o + 32;
    } else {
      len = dv.getUint32(o + 4, true);
      dataStart = o + 8 + ptr + 8;
    }
    if (code === 'TEST') {
      const w = dv.getInt32(dataStart, true);
      const h = dv.getInt32(dataStart + 4, true);
      if (w <= 0 || h <= 0 || w > 4096 || h > 4096) return undefined;
      const px = d.subarray(dataStart + 8, dataStart + 8 + w * h * 4);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      const img = ctx.createImageData(w, h);
      // Blender stores rows bottom-up
      for (let y = 0; y < h; y++) img.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      ctx.putImageData(img, 0, 0);
      const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, 'image/png'));
      return blob ? URL.createObjectURL(blob) : undefined;
    }
    if (code === 'ENDB') break;
    o = dataStart + len;
  }
  return undefined;
}

export async function loadBlend(src: SourceFile, progress: Progress, loadGlb: (s: SourceFile) => Promise<LoadedModel>): Promise<LoadedModel> {
  const title = stem(src.name);
  const warnings: string[] = [];
  if (desktop() && src.path) {
    progress('Apro il file con Blender…');
    const res = await invoke<{ available: boolean; tool: string; out: string | null; messages: string[] }>('convert_external', { kind: 'blend', path: src.path });
    if (res.out) {
      progress('Carico il modello…');
      const bytes = new Uint8Array(await invoke<ArrayBuffer>('read_file', { path: res.out }));
      const m = await loadGlb({ name: title + '.glb', data: bytes });
      m.root.name = title;
      return { ...m, format: 'File Blender', units: 'm → mm', meta: { ...m.meta, 'Convertito con': res.tool.replace(/^.*[\\/](Blender[^\\/]*)[\\/].*$/i, '$1') }, warnings: [...m.warnings, ...res.messages.slice(0, 3)] };
    }
    if (res.messages.length) warnings.push(...res.messages.slice(0, 3));
    const preview = await blendThumbnail(src.data).catch(() => undefined);
    return {
      root: tagNode(new THREE.Group(), title, 'part'),
      format: 'File Blender',
      units: 'mm',
      upAxis: 'y',
      meta: {},
      warnings,
      preview,
      notice: res.available
        ? 'Blender non è riuscito a convertire questo file. Viene mostrata l’anteprima salvata nel file.'
        : 'Per vedere il modello 3D di un file .blend serve Blender installato su questo PC (è gratuito, blender.org). Intanto viene mostrata l’anteprima salvata nel file.',
    };
  }
  const preview = await blendThumbnail(src.data).catch(() => undefined);
  return {
    root: tagNode(new THREE.Group(), title, 'part'),
    format: 'File Blender',
    units: 'mm',
    upAxis: 'y',
    meta: {},
    warnings,
    preview,
    notice: 'I file .blend si aprono in 3D nel programma per Windows, con Blender installato. Qui viene mostrata l’anteprima salvata nel file.',
  };
}
