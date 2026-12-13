// SolidWorks (.sldprt / .sldasm) reader core: no DOM, no three.js, so it can also be tested with plain Node.
// Reads the cached display meshes that SolidWorks stores inside the file (triangle strips),
// the embedded preview picture and, for assemblies, the component list with positions.
import { inflateSync } from 'fflate';
import * as CFB from 'cfb';

export type SwStreams = Map<string, Uint8Array>;

export interface SwMesh {
  positions: Float32Array; // metres, non-indexed triangles
  normals: Float32Array;
  faces: number;
  faceIds: Int32Array; // CAD face of each triangle
}

export interface SwComponent {
  name: string;
  file: string; // full path as stored by SolidWorks
  transform: number[]; // 16 numbers, column-major for three.js (translation in metres)
  hidden: boolean;
  suppressed: boolean;
  children: SwComponent[]; // for sub-assemblies listed inline
  isAssembly: boolean;
}

export interface SwDocInfo {
  kind: 'part' | 'assembly' | 'drawing' | 'unknown';
  streams: SwStreams;
  oldFormat: boolean;
}

const rotNibbles = (b: Uint8Array) => {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(((b[i] << 4) | (b[i] >> 4)) & 0xff);
  return s;
};

export function readSwStreams(data: Uint8Array): { streams: SwStreams; oldFormat: boolean } {
  const streams: SwStreams = new Map();
  // Older files (before ~2015) are OLE compound documents.
  if (data[0] === 0xd0 && data[1] === 0xcf && data[2] === 0x11 && data[3] === 0xe0) {
    try {
      const cfb = CFB.read(data, { type: 'array' });
      cfb.FileIndex.forEach((entry, i) => {
        if (entry.type !== 2 || !entry.content) return;
        const path = cfb.FullPaths[i].replace(/^Root Entry\//, '');
        let content = entry.content instanceof Uint8Array ? entry.content : new Uint8Array(entry.content as ArrayLike<number>);
        streams.set(path, content);
      });
    } catch {
      /* ignore */
    }
    return { streams, oldFormat: true };
  }
  const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const n = data.length;
  for (let i = 0; i + 26 < n; i++) {
    if (data[i] !== 0x14 || data[i + 1] !== 0 || data[i + 2] !== 6 || data[i + 3] !== 0 || data[i + 4] !== 8 || data[i + 5] !== 0) continue;
    const csz = dv.getUint32(i + 14, true);
    const usz = dv.getUint32(i + 18, true);
    const nl = dv.getUint32(i + 22, true);
    if (nl === 0 || nl > 512 || i + 26 + nl + csz > n || usz > 512 * 1024 * 1024) continue;
    const nameBytes = data.subarray(i + 26, i + 26 + nl);
    const name = rotNibbles(nameBytes);
    if (!/^[\x20-\x7e]+$/.test(name)) continue;
    const start = i + 26 + nl;
    let raw: Uint8Array;
    if (usz === 0) raw = new Uint8Array(0);
    else {
      try {
        raw = inflateSync(data.subarray(start, start + csz), { out: new Uint8Array(usz) });
      } catch {
        continue;
      }
    }
    if (raw.length !== usz) continue;
    const prev = streams.get(name);
    if (!prev || raw.length >= prev.length) streams.set(name, raw);
    i = start + csz - 1;
  }
  return { streams, oldFormat: false };
}

export function swDocKind(streams: SwStreams, fileName: string): SwDocInfo['kind'] {
  const ext = fileName.toLowerCase().split('.').pop() || '';
  if (ext === 'sldasm' || ext === 'asm') return 'assembly';
  if (ext === 'sldprt' || ext === 'prt') return 'part';
  if (ext === 'slddrw' || ext === 'drw') return 'drawing';
  if (findStream(streams, 'COMPINSTANCETREE')) return 'assembly';
  return 'unknown';
}

export function findStream(streams: SwStreams, suffix: string): Uint8Array | undefined {
  let best: Uint8Array | undefined;
  for (const [k, v] of streams) {
    if (k === suffix || k.endsWith('/' + suffix) || k.endsWith(suffix)) {
      if (!best || v.length > best.length) best = v;
    }
  }
  return best;
}

export function findStreams(streams: SwStreams, re: RegExp): Uint8Array[] {
  const out: Uint8Array[] = [];
  for (const [k, v] of streams) if (re.test(k)) out.push(v);
  return out;
}

/** Find an embedded preview picture (PNG preferred, otherwise a BMP/DIB). */
export function swPreview(streams: SwStreams): { mime: string; bytes: Uint8Array } | null {
  const png = findStream(streams, 'PreviewPNG');
  if (png && png[0] === 0x89 && png[1] === 0x50) return { mime: 'image/png', bytes: png };
  for (const v of streams.values()) {
    if (v.length > 8 && v[0] === 0x89 && v[1] === 0x50 && v[2] === 0x4e && v[3] === 0x47) return { mime: 'image/png', bytes: v };
  }
  const dib = findStream(streams, 'Preview');
  if (dib && dib.length > 40) {
    const bmp = dibToBmp(dib);
    if (bmp) return { mime: 'image/bmp', bytes: bmp };
  }
  return null;
}

function dibToBmp(src: Uint8Array): Uint8Array | null {
  // Some previews start with a 4-byte size before the BITMAPINFOHEADER.
  let dib = src;
  const dv0 = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  if (dv0.getUint32(0, true) !== 40 && dv0.getUint32(4, true) === 40) dib = dib.subarray(4);
  const dv = new DataView(dib.buffer, dib.byteOffset, dib.byteLength);
  if (dv.getUint32(0, true) !== 40) return null;
  const bpp = dv.getUint16(14, true);
  let colors = dv.getUint32(32, true);
  if (!colors && bpp <= 8) colors = 1 << bpp;
  const offset = 14 + 40 + colors * 4;
  const out = new Uint8Array(14 + dib.length);
  const o = new DataView(out.buffer);
  out[0] = 0x42;
  out[1] = 0x4d;
  o.setUint32(2, out.length, true);
  o.setUint32(10, offset, true);
  out.set(dib, 14);
  return out;
}

/**
 * Decode SolidWorks display-list tessellation. Each face is stored as:
 *   [4,8,2,K] + K strip lengths (uint32)
 *   [12,100,2,N] + N xyz float32 positions
 *   [12,100,2,N] + N xyz float32 normals
 * Strips are triangle strips.
 */
export function decodeDisplayMesh(buf: Uint8Array): SwMesh | null {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const n = buf.length;
  const pos: number[] = [];
  const nor: number[] = [];
  const fids: number[] = [];
  let block = 0;
  let faces = 0;
  const u32 = (o: number) => dv.getUint32(o, true);
  let i = 0;
  while (i + 32 <= n) {
    if (buf[i] !== 12 || u32(i) !== 12 || u32(i + 4) !== 100 || u32(i + 8) !== 2) {
      i++;
      continue;
    }
    const N = u32(i + 12);
    const pStart = i + 16;
    const nHdr = pStart + N * 12;
    if (N === 0 || N > 5_000_000 || nHdr + 16 + N * 12 > n) {
      i++;
      continue;
    }
    if (u32(nHdr) !== 12 || u32(nHdr + 4) !== 100 || u32(nHdr + 8) !== 2 || u32(nHdr + 12) !== N) {
      i++;
      continue;
    }
    const nStart = nHdr + 16;
    // look backwards for the strip-length list
    let strips: number[] | null = null;
    let sum = 0;
    const list: number[] = [];
    for (let p = i - 4; p >= 16 && list.length < 1_000_000; p -= 4) {
      const v = u32(p);
      if (v === 0 || v > N) break;
      list.push(v);
      sum += v;
      if (sum === N) {
        const h = p - 16;
        if (u32(h) === 4 && u32(h + 4) === 8 && u32(h + 8) === 2 && u32(h + 12) === list.length) {
          strips = list.slice().reverse();
          break;
        }
      }
      if (sum > N) break;
    }
    if (!strips) {
      if (N % 3 === 0) strips = new Array(N / 3).fill(-3); // plain triangle list
      else {
        i = nStart + N * 12;
        continue;
      }
    }
    const P = (k: number, c: number) => dv.getFloat32(pStart + k * 12 + c * 4, true);
    const Nn = (k: number, c: number) => dv.getFloat32(nStart + k * 12 + c * 4, true);
    const emit = (a: number, b: number, c: number) => {
      // orientation check against stored normals
      const ax = P(a, 0), ay = P(a, 1), az = P(a, 2);
      const bx = P(b, 0) - ax, by = P(b, 1) - ay, bz = P(b, 2) - az;
      const cx = P(c, 0) - ax, cy = P(c, 1) - ay, cz = P(c, 2) - az;
      const fx = by * cz - bz * cy, fy = bz * cx - bx * cz, fz = bx * cy - by * cx;
      if (fx === 0 && fy === 0 && fz === 0) return;
      const sx = Nn(a, 0) + Nn(b, 0) + Nn(c, 0);
      const sy = Nn(a, 1) + Nn(b, 1) + Nn(c, 1);
      const sz = Nn(a, 2) + Nn(b, 2) + Nn(c, 2);
      const order = fx * sx + fy * sy + fz * sz < 0 ? [a, c, b] : [a, b, c];
      fids.push(block);
      for (const k of order) {
        pos.push(P(k, 0), P(k, 1), P(k, 2));
        nor.push(Nn(k, 0), Nn(k, 1), Nn(k, 2));
      }
    };
    let base = 0;
    let ok = true;
    for (const len of strips) {
      if (len === -3) {
        emit(base, base + 1, base + 2);
        base += 3;
        continue;
      }
      if (base + len > N) {
        ok = false;
        break;
      }
      for (let t = 0; t + 2 < len; t++) emit(base + t, base + t + 1, base + t + 2);
      base += len;
    }
    if (ok) faces++;
    block++;
    i = nStart + N * 12;
  }
  if (!pos.length) return null;
  return { positions: new Float32Array(pos), normals: new Float32Array(nor), faces, faceIds: Int32Array.from(fids) };
}

export function swPartMesh(streams: SwStreams): SwMesh | null {
  const candidates = findStreams(streams, /DisplayLists$/).sort((a, b) => b.length - a.length);
  for (const c of candidates) {
    let m = decodeDisplayMesh(c);
    if (!m) {
      try {
        m = decodeDisplayMesh(inflateSync(c));
      } catch {
        /* not compressed */
      }
    }
    if (m) return m;
  }
  return null;
}

export function swAssemblyCache(streams: SwStreams): SwMesh[] {
  const out: SwMesh[] = [];
  for (const [k, v] of streams) {
    if (/FaceTessellations\/(?!Directory)/.test(k)) {
      const m = decodeDisplayMesh(v);
      if (m) out.push(m);
    }
  }
  return out;
}

const attr = (tag: string, name: string) => {
  const m = new RegExp('\\s' + name + '="([^"]*)"').exec(tag);
  return m ? decodeXml(m[1]) : '';
};
const decodeXml = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, d) => String.fromCharCode(+d)).replace(/&amp;/g, '&');

/** Component list of an assembly, from the XML instance tree SolidWorks stores. */
export function swAssemblyTree(streams: SwStreams, fileName: string): SwComponent[] | null {
  const xmlBytes = findStream(streams, 'COMPINSTANCETREE');
  if (!xmlBytes) return null;
  const xml = new TextDecoder('utf-8').decode(xmlBytes);
  const files = new Map<string, { path: string; type: string }>();
  for (const m of xml.matchAll(/<swFile\b[^>]*>/g)) files.set(attr(m[0], 'id'), { path: attr(m[0], 'swPath'), type: attr(m[0], 'swDocType') });
  // models with their references
  interface Model {
    id: string;
    fileRef: string;
    refs: { name: string; modelRef: string; transform: number[]; hidden: boolean; suppressed: boolean }[];
  }
  const models = new Map<string, Model>();
  const modelRe = /<swModel\b([^>]*?)(\/>|>([\s\S]*?)<\/swModel>)/g;
  for (const m of xml.matchAll(modelRe)) {
    const tag = '<swModel ' + m[1];
    const model: Model = { id: attr(tag, 'id'), fileRef: attr(tag, 'swFileRef'), refs: [] };
    const body = m[3] || '';
    for (const r of body.matchAll(/<swReference\b[^>]*>/g)) {
      const t = r[0];
      const nums = attr(t, 'swTransform').trim().split(/\s+/).map(Number);
      model.refs.push({
        name: attr(t, 'swName') + '-' + (attr(t, 'swReferenceNumber') || '1'),
        modelRef: attr(t, 'swModelRef'),
        transform: nums.length === 16 && nums.every(isFinite) ? nums : [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
        hidden: attr(t, 'swHidden') === 'YES',
        suppressed: attr(t, 'swSuppressed') === 'YES',
      });
    }
    models.set(model.id, model);
  }
  const base = fileName.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');
  let root: Model | undefined;
  for (const mo of models.values()) {
    const f = files.get(mo.fileRef);
    if (f && f.path.toLowerCase().replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') === base && mo.refs.length) root = mo;
  }
  if (!root) for (const mo of models.values()) if (mo.refs.length && (!root || mo.refs.length > root.refs.length)) root = mo;
  if (!root) return [];
  const build = (mo: Model, depth: number): SwComponent[] =>
    mo.refs.map((r) => {
      const child = models.get(r.modelRef);
      const f = child ? files.get(child.fileRef) : undefined;
      const isAsm = !!f && /ASSEMBLY/i.test(f.type);
      return {
        name: r.name,
        file: f?.path || '',
        transform: r.transform,
        hidden: r.hidden,
        suppressed: r.suppressed,
        isAssembly: isAsm,
        children: child && child.refs.length && depth < 20 ? build(child, depth + 1) : [],
      };
    });
  return build(root, 0);
}

/** Title, author and custom properties stored as XML inside the file. */
export function swProperties(streams: SwStreams): Record<string, string> {
  const out: Record<string, string> = {};
  const core = findStream(streams, 'docProps/core.xml');
  const app = findStream(streams, 'docProps/app.xml');
  const custom = findStream(streams, 'docProps/custom.xml');
  const dec = new TextDecoder();
  const grab = (xml: string, tag: string) => {
    const m = new RegExp('<(?:\\w+:)?' + tag + '\\b[^>]*>([^<]*)<').exec(xml);
    return m ? decodeXml(m[1]).trim() : '';
  };
  if (core) {
    const x = dec.decode(core);
    for (const [k, label] of [
      ['title', 'Titolo'],
      ['creator', 'Autore'],
      ['lastModifiedBy', 'Modificato da'],
      ['created', 'Creato'],
      ['modified', 'Modificato'],
      ['subject', 'Oggetto'],
      ['keywords', 'Parole chiave'],
    ]) {
      let v = grab(x, k);
      if (/^\d{4}-\d\d-\d\dT/.test(v)) {
        const d = new Date(v);
        if (!isNaN(d.getTime())) v = d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
      }
      if (v) out[label] = v;
    }
  }
  if (app) {
    const x = dec.decode(app);
    const v = grab(x, 'Application') || grab(x, 'AppVersion');
    if (v) out['Applicazione'] = v;
  }
  if (custom) {
    const x = dec.decode(custom);
    for (const m of x.matchAll(/<property\b[^>]*name="([^"]*)"[^>]*>\s*<[^>]+>([^<]*)</g)) {
      const key = decodeXml(m[1]).trim();
      const val = decodeXml(m[2]).trim();
      if (key && val && !/^"?SW-/.test(val)) out[key] = val;
    }
  }
  return out;
}
