// 3MF writing: a new file from the geometry, or a cleaned copy of an original 3MF.
import { unzipSync, zipSync, strFromU8, strToU8 } from 'fflate';
import type { ExportBody } from './export';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
</Types>`;
const RELS = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

/** New 3MF (millimetres): one object per body, shared vertices, no extra data. */
export function writeNew3mf(bodies: ExportBody[]): Uint8Array {
  const parts: string[] = [];
  const items: string[] = [];
  let id = 0;
  const num = (v: number) => (Math.round(v * 1e5) / 1e5).toString();
  for (const b of bodies) {
    const p = b.positions;
    if (p.length < 9) continue;
    const map = new Map<string, number>();
    const verts: string[] = [];
    const tris: string[] = [];
    const vid = (i: number) => {
      const k = `${num(p[i])},${num(p[i + 1])},${num(p[i + 2])}`;
      let v = map.get(k);
      if (v === undefined) {
        v = verts.length;
        map.set(k, v);
        verts.push(`<vertex x="${num(p[i])}" y="${num(p[i + 1])}" z="${num(p[i + 2])}"/>`);
      }
      return v;
    };
    for (let i = 0; i < p.length; i += 9) {
      const a = vid(i), c = vid(i + 3), d = vid(i + 6);
      if (a !== c && c !== d && a !== d) tris.push(`<triangle v1="${a}" v2="${c}" v3="${d}"/>`);
    }
    if (!tris.length) continue;
    id++;
    parts.push(`  <object id="${id}" type="model" name="${esc(b.name || 'Corpo ' + id)}"><mesh><vertices>${verts.join('')}</vertices><triangles>${tris.join('')}</triangles></mesh></object>`);
    items.push(`  <item objectid="${id}"/>`);
  }
  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="it-IT" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
 <resources>
${parts.join('\n')}
 </resources>
 <build>
${items.join('\n')}
 </build>
</model>`;
  return zipSync({ '[Content_Types].xml': strToU8(CONTENT_TYPES), '_rels/.rels': strToU8(RELS), '3D/3dmodel.model': strToU8(model) }, { level: 6 });
}

export interface CleanOptions {
  metadata: boolean; // title, designer, dates, application… inside the model
  slicer: boolean; // slicer projects: profiles, plates, G-code, settings
  thumbnails: boolean; // preview pictures
}

export interface CleanReport {
  removedFiles: string[];
  removedMetadata: string[];
  keptFiles: number;
}

const isModelPart = (n: string) => /^3D\//i.test(n);
const isPicture = (n: string) => /\.(png|jpe?g|gif|bmp|webp)$/i.test(n);

/** Copy of a 3MF without the chosen extra data; the geometry and its structure stay identical. */
export function clean3mf(data: Uint8Array, opt: CleanOptions): { bytes: Uint8Array; report: CleanReport } {
  const files = unzipSync(data);
  const out: Record<string, Uint8Array> = {};
  const report: CleanReport = { removedFiles: [], removedMetadata: [], keptFiles: 0 };
  const removed = new Set<string>();
  for (const [name, bytes] of Object.entries(files)) {
    if (name.endsWith('/')) continue;
    const core = name === '[Content_Types].xml' || /(^|\/)_rels\/[^/]*\.rels$/i.test(name);
    let drop = false;
    if (!core) {
      if (isModelPart(name)) drop = opt.thumbnails && isPicture(name) && !/\/textures?\//i.test(name);
      else if (isPicture(name)) drop = opt.thumbnails || opt.slicer;
      else drop = opt.slicer; // Metadata/*.config, plate json, G-code, Auxiliaries…
    }
    if (drop) {
      removed.add('/' + name);
      report.removedFiles.push(name);
    } else out[name] = bytes;
  }
  // strip metadata inside the model files
  for (const name of Object.keys(out)) {
    if (!/\.model$/i.test(name)) continue;
    let xml = strFromU8(out[name]);
    if (opt.metadata) {
      xml = xml.replace(/<metadatagroup\b[^>]*>[\s\S]*?<\/metadatagroup>/g, () => {
        report.removedMetadata.push('gruppo di metadati');
        return '';
      });
      xml = xml.replace(/<metadata\b([^>]*?)(?:\/>|>([\s\S]*?)<\/metadata>)/g, (_m, attrs: string) => {
        const nm = /name="([^"]*)"/.exec(attrs)?.[1] ?? 'metadato';
        report.removedMetadata.push(nm);
        return '';
      });
      xml = xml.replace(/\n\s*\n/g, '\n');
    }
    out[name] = strToU8(xml);
  }
  // relationships that point to removed files
  for (const name of Object.keys(out)) {
    if (!/\.rels$/i.test(name)) continue;
    const xml = strFromU8(out[name]).replace(/<Relationship\b[^>]*Target="([^"]*)"[^>]*\/>/g, (m, target: string) => {
      const t = target.startsWith('/') ? target : '/' + target;
      return removed.has(t) ? '' : m;
    });
    out[name] = strToU8(xml);
  }
  // content types: drop extensions no longer used
  if (out['[Content_Types].xml']) {
    const exts = new Set(Object.keys(out).map((n) => n.split('.').pop()!.toLowerCase()));
    const xml = strFromU8(out['[Content_Types].xml'])
      .replace(/<Default\b[^>]*Extension="([^"]*)"[^>]*\/>/g, (m, e: string) => (exts.has(e.toLowerCase()) ? m : ''))
      .replace(/<Override\b[^>]*PartName="([^"]*)"[^>]*\/>/g, (m, part: string) => (removed.has(part.startsWith('/') ? part : '/' + part) ? '' : m));
    out['[Content_Types].xml'] = strToU8(xml);
  }
  for (const name of Object.keys(out)) {
    if (/\.(rels|xml)$/i.test(name)) out[name] = strToU8(strFromU8(out[name]).replace(/\n\s*(?=\n)/g, ''));
  }
  report.keptFiles = Object.keys(out).length;
  return { bytes: zipSync(out, { level: 9, mem: 12 }), report };
}
