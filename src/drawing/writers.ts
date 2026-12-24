// Writers for the 2D drawing: vector PDF (sheet size, chosen scale) and DXF R12 (true size 1:1).
import type { Prim, Sheet, Layer } from './sheet';
import { chainSegments, fitContour } from './contours.ts';

// ---------------- PDF ----------------
const WIN_ANSI: Record<string, number> = {
  '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '–': 0x96, '—': 0x97, '™': 0x99,
};
function pdfString(s: string) {
  let out = '';
  for (const ch of s) {
    let code = WIN_ANSI[ch] ?? ch.charCodeAt(0);
    if (code > 255) code = 63; // '?'
    if (ch === '(' || ch === ')' || ch === '\\') out += '\\' + ch;
    else if (code < 32 || code > 126) out += '\\' + code.toString(8).padStart(3, '0');
    else out += String.fromCharCode(code);
  }
  return `(${out})`;
}
const textWidth = (s: string, h: number) => [...s].reduce((w, c) => w + (/[ilI.,:;'|!]/.test(c) ? 0.28 : /[mwMW]/.test(c) ? 0.83 : /[A-Z0-9Ø]/.test(c) ? 0.64 : 0.54), 0) * h;

export function writePdf(sheet: Sheet, title: string): Uint8Array {
  const k = 72 / 25.4;
  const X = (x: number) => (x * k).toFixed(3);
  const Y = (y: number) => ((sheet.h - y) * k).toFixed(3);
  const ops: string[] = ['1 J 1 j 0 0 0 RG 0 0 0 rg'];
  let curW = -1;
  let curDash = '';
  for (const p of sheet.prims) {
    if (p.t === 'line') {
      if (p.w !== curW) {
        ops.push(`${(p.w * k).toFixed(3)} w`);
        curW = p.w;
      }
      const dash = p.dash ? `[${p.dash.map((d) => (d * k).toFixed(2)).join(' ')}] 0 d` : '[] 0 d';
      if (dash !== curDash) {
        ops.push(dash);
        curDash = dash;
      }
      ops.push(`${X(p.a[0])} ${Y(p.a[1])} m ${X(p.b[0])} ${Y(p.b[1])} l S`);
    } else if (p.t === 'fill') {
      ops.push(p.pts.map((q, i) => `${X(q[0])} ${Y(q[1])} ${i ? 'l' : 'm'}`).join(' ') + ' h f');
    } else {
      const a = (p.angle * Math.PI) / 180;
      const cos = Math.cos(a), sin = Math.sin(a);
      const w = textWidth(p.s, p.h);
      const shift = p.anchor === 'middle' ? -w / 2 : p.anchor === 'end' ? -w : 0;
      // anchor point in paper mm (y down), then along the text direction
      const x = p.p[0] + cos * shift, y = p.p[1] - sin * shift;
      const size = (p.h * k) / 0.72; // cap height ≈ 0.72 of the font size
      ops.push(`BT /${p.bold ? 'F2' : 'F1'} ${size.toFixed(2)} Tf ${cos.toFixed(5)} ${sin.toFixed(5)} ${(-sin).toFixed(5)} ${cos.toFixed(5)} ${X(x)} ${Y(y)} Tm ${pdfString(p.s)} Tj ET`);
    }
  }
  const content = ops.join('\n');
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(sheet.w * k).toFixed(2)} ${(sheet.h * k).toFixed(2)}] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>`);
  objs.push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  objs.push(`<< /Title ${pdfString(title)} /Producer (3D Visor PRO) /Creator (3D Visor PRO) >>`);
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // every character is a single byte (latin-1)
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 0xff;
  return bytes;
}

// ---------------- DXF (R12, true size) ----------------
const LAYERS: Record<Layer, { color: number; ltype: string }> = {
  CONTORNI: { color: 7, ltype: 'CONTINUOUS' },
  TANGENTI: { color: 9, ltype: 'CONTINUOUS' },
  TAGLIO: { color: 7, ltype: 'CONTINUOUS' },
  NASCOSTE: { color: 8, ltype: 'DASHED' },
  ASSI: { color: 1, ltype: 'CENTER' },
  QUOTE: { color: 3, ltype: 'CONTINUOUS' },
  TRATTEGGIO: { color: 8, ltype: 'CONTINUOUS' },
  SQUADRATURA: { color: 5, ltype: 'CONTINUOUS' },
  TESTI: { color: 7, ltype: 'CONTINUOUS' },
};

function dxfText(s: string) {
  return s
    .replace(/Ø/g, '%%c')
    .replace(/×/g, 'x')
    .replace(/[’‘]/g, "'")
    .replace(/[—–]/g, '-')
    .replace(/[^\x20-\xff]/g, '?');
}

// model lines of these layers are chained and refitted: arcs and circles come out as ARC / CIRCLE, not as many short LINEs
const FIT_LAYERS = new Set<Layer>(['CONTORNI', 'TAGLIO', 'NASCOSTE', 'TANGENTI']);
export const FIT_TOL = 0.01; // mm at 1:1

/** DXF at 1:1: model geometry true size, frame and texts enlarged by 1/scale around it */
export function writeDxf(sheet: Sheet): Uint8Array {
  const f = 1 / sheet.scale;
  const X = (x: number) => (x * f).toFixed(4);
  const Y = (y: number) => ((sheet.h - y) * f).toFixed(4);
  const fitSegs = new Map<Layer, [[number, number], [number, number]][]>();
  const L: string[] = [];
  const g = (code: number, v: string | number) => L.push(String(code), String(v));
  g(0, 'SECTION');
  g(2, 'HEADER');
  g(9, '$ACADVER');
  g(1, 'AC1009');
  g(9, '$INSUNITS');
  g(70, 4);
  g(9, '$MEASUREMENT');
  g(70, 1);
  g(9, '$LTSCALE');
  g(40, f.toFixed(4));
  g(9, '$EXTMIN');
  g(10, 0);
  g(20, 0);
  g(9, '$EXTMAX');
  g(10, X(sheet.w));
  g(20, (sheet.h * f).toFixed(4));
  g(0, 'ENDSEC');
  g(0, 'SECTION');
  g(2, 'TABLES');
  // line types (paper millimetres; $LTSCALE enlarges them like the frame)
  g(0, 'TABLE');
  g(2, 'LTYPE');
  g(70, 3);
  const ltype = (name: string, desc: string, pat: number[]) => {
    g(0, 'LTYPE');
    g(2, name);
    g(70, 0);
    g(3, desc);
    g(72, 65);
    g(73, pat.length);
    g(40, pat.reduce((s, v) => s + Math.abs(v), 0).toFixed(3));
    for (const v of pat) g(49, v.toFixed(3));
  };
  ltype('CONTINUOUS', 'Solid line', []);
  ltype('DASHED', 'Hidden __ __ __', [3, -1.5]);
  ltype('CENTER', 'Center ____ _ ____', [8, -1.5, 1, -1.5]);
  g(0, 'ENDTAB');
  g(0, 'TABLE');
  g(2, 'LAYER');
  g(70, Object.keys(LAYERS).length);
  for (const [name, l] of Object.entries(LAYERS)) {
    g(0, 'LAYER');
    g(2, name);
    g(70, 0);
    g(62, l.color);
    g(6, l.ltype);
  }
  g(0, 'ENDTAB');
  g(0, 'TABLE');
  g(2, 'STYLE');
  g(70, 1);
  g(0, 'STYLE');
  g(2, 'STANDARD');
  g(70, 0);
  g(40, 0);
  g(41, 1);
  g(50, 0);
  g(71, 0);
  g(42, 2.5);
  g(3, 'txt');
  g(4, '');
  g(0, 'ENDTAB');
  g(0, 'ENDSEC');
  g(0, 'SECTION');
  g(2, 'ENTITIES');
  for (const p of sheet.prims as Prim[]) {
    if (p.t === 'line' && FIT_LAYERS.has(p.layer) && p.dim === undefined) {
      const list = fitSegs.get(p.layer) ?? [];
      list.push([[p.a[0] * f, (sheet.h - p.a[1]) * f], [p.b[0] * f, (sheet.h - p.b[1]) * f]]);
      fitSegs.set(p.layer, list);
    } else if (p.t === 'line') {
      g(0, 'LINE');
      g(8, p.layer);
      g(10, X(p.a[0]));
      g(20, Y(p.a[1]));
      g(30, 0);
      g(11, X(p.b[0]));
      g(21, Y(p.b[1]));
      g(31, 0);
    } else if (p.t === 'fill') {
      const q = p.pts;
      const c = [q[0], q[1], q[2], q[q.length - 1]];
      g(0, 'SOLID');
      g(8, p.layer);
      c.forEach((pt, i) => {
        g(10 + i, X(pt[0]));
        g(20 + i, Y(pt[1]));
        g(30 + i, 0);
      });
    } else {
      g(0, 'TEXT');
      g(8, p.layer);
      g(10, X(p.p[0]));
      g(20, Y(p.p[1]));
      g(30, 0);
      g(40, (p.h * f).toFixed(4));
      g(1, dxfText(p.s));
      if (p.angle) g(50, p.angle.toFixed(3));
      if (p.anchor !== 'start') {
        g(72, p.anchor === 'middle' ? 1 : 2);
        g(11, X(p.p[0]));
        g(21, Y(p.p[1]));
        g(31, 0);
      }
    }
  }
  const m = (v: number) => v.toFixed(4);
  for (const [layer, segs] of fitSegs) {
    for (const c of chainSegments(segs)) {
      for (const e of fitContour(c, FIT_TOL)) {
        if (e.type === 'line') {
          g(0, 'LINE'); g(8, layer);
          g(10, m(e.a[0])); g(20, m(e.a[1])); g(30, 0);
          g(11, m(e.b[0])); g(21, m(e.b[1])); g(31, 0);
        } else {
          g(0, e.type === 'arc' ? 'ARC' : 'CIRCLE'); g(8, layer);
          g(10, m(e.c[0])); g(20, m(e.c[1])); g(30, 0);
          g(40, m(e.r));
          if (e.type === 'arc') { g(50, m(e.start)); g(51, m(e.end)); }
        }
      }
    }
  }
  g(0, 'ENDSEC');
  g(0, 'EOF');
  const s = L.join('\r\n') + '\r\n';
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
  return bytes;
}
