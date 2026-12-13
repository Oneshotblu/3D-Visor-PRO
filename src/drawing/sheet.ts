// Sheet layout: frame and title block (ISO 5457 / 7200 style), views placed by first-angle
// (European) or third-angle (American) projection, standard scale, ISO 128 line widths and
// ISO 129 dimensions. Everything is turned into simple primitives in paper millimetres (y down).
import { hatchLines, type P2, type View2D, type ViewId } from './project.ts';

export type Format = 'A4' | 'A3' | 'A4V' | 'A3V' | 'FREE'; // V: vertical (portrait); FREE: sheet as big as the views at 1:1
const isA3 = (f: Format) => f === 'A3' || f === 'A3V' || f === 'FREE';
export const FORMAT_LABEL: Record<Format, string> = { A4: 'A4 orizzontale', A4V: 'A4 verticale', A3: 'A3 orizzontale', A3V: 'A3 verticale', FREE: '1:1 (foglio libero)' };

/** a text note placed on the sheet (paper mm) */
export interface Note {
  id: number;
  p: P2;
  s: string;
  size: 'small' | 'text' | 'big';
}

export interface LayoutOptions {
  scale?: number | null; // chosen drawing scale (null: the largest standard scale that fits)
  isoScale?: number | null; // chosen scale of the isometric view (null: automatic)
  notes?: Note[];
  selectedNote?: number | null;
  showTitle?: boolean; // title block (cartiglio)
  showFrame?: boolean; // border and centring marks (squadratura)
}

/** standard scales offered in the menus */
export const SCALE_CHOICES = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 1 / 2, 1 / 2.5, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100];
export type Method = 'eu' | 'us';

export interface Dim {
  id: number;
  view: ViewId;
  kind: 'h' | 'v' | 'al' | 'dia';
  a: P2; // view coordinates (mm, true size)
  b: P2;
  off: number; // distance of the dimension line from the measured points, paper mm (signed)
  auto?: boolean;
  count?: number; // n× for repeated diameters
  ang?: number; // direction of a diameter's leader, degrees on the sheet
  // the real 3D points measured (part coordinates, before any rotation): keep the dimension through 'Rielabora'
  a3?: [number, number, number];
  b3?: [number, number, number];
  w3?: [number, number, number]; // measured direction (linear) or circle axis (diameter)
}

export type Layer = 'CONTORNI' | 'TANGENTI' | 'NASCOSTE' | 'ASSI' | 'QUOTE' | 'TRATTEGGIO' | 'TAGLIO' | 'SQUADRATURA' | 'TESTI';

export type Prim =
  | { t: 'line'; a: P2; b: P2; w: number; dash?: number[]; layer: Layer; dim?: number }
  | { t: 'fill'; pts: P2[]; layer: Layer; dim?: number }
  | { t: 'text'; p: P2; h: number; s: string; angle: number; anchor: 'start' | 'middle' | 'end'; layer: Layer; dim?: number; bold?: boolean; note?: number };

export interface PlacedView {
  view: View2D;
  origin: P2; // paper position of view coordinate centre
  centre: P2; // view coordinate centre
  box: { x0: number; y0: number; x1: number; y1: number }; // paper
  scale: number; // paper mm per model mm (the isometric can be smaller than the sheet scale)
}

export interface Sheet {
  w: number;
  h: number;
  scale: number; // paper mm per model mm
  scaleText: string;
  prims: Prim[];
  placed: PlacedView[];
  snap: { view: ViewId; p: P2; paper: P2; p3: [number, number, number] }[];
  circles: { view: ViewId; c: P2; r: number; paper: P2; pr: number; c3: [number, number, number]; n3: [number, number, number] }[];
  fits: boolean; // the views fit inside the drawing area at the chosen scale
  autoScale: number; // the scale that would be chosen automatically
}

const SIZES: Record<Format, [number, number]> = { A4: [297, 210], A3: [420, 297], A4V: [210, 297], A3V: [297, 420], FREE: [420, 297] };
// enlargements up to 1000:1 for very small parts (micro-mechanics), reductions down to 1:1000
const SCALES = [1000, 500, 200, 100, 50, 20, 10, 5, 2, 1, 1 / 2, 1 / 2.5, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100, 1 / 200, 1 / 500, 1 / 1000];

export function scaleText(s: number) {
  if (s >= 1) return `${+s.toFixed(2)}:1`;
  return `1:${+(1 / s).toFixed(2)}`.replace('.', ',');
}

/** ISO 128 line widths for the format */
export function widths(f: Format) {
  return isA3(f) ? { thick: 0.5, thin: 0.25, frame: 0.7, text: 3.5, small: 2.5, arrow: 3 } : { thick: 0.35, thin: 0.18, frame: 0.5, text: 2.5, small: 1.8, arrow: 2.5 };
}

export const fmtNum = (v: number) => {
  const r = Math.round(v * 100) / 100;
  return (Number.isInteger(r) ? String(r) : r.toFixed(r * 10 === Math.round(r * 10) ? 1 : 2)).replace('.', ',');
};

/** how the user moved the views on the sheet (paper mm):
 *  group = the orthographic views together; top only up/down; side and section only left/right; iso anywhere */
export interface ViewMoves {
  group: P2;
  top: number;
  side: number;
  section: number;
  iso: P2;
}
export const NO_MOVES: ViewMoves = { group: [0, 0], top: 0, side: 0, section: 0, iso: [0, 0] };

export function layoutSheet(
  views: View2D[],
  format: Format,
  method: Method,
  dims: Dim[],
  meta: { title: string; date: string; material?: string; weight?: string | null; sectionName?: string },
  selectedDim: number | null,
  moves: ViewMoves = NO_MOVES,
  opts: LayoutOptions = {},
): Sheet {
  const lw = widths(format);
  const prims: Prim[] = [];
  const L = (a: P2, b: P2, w: number, layer: Layer, dash?: number[], dim?: number) => prims.push({ t: 'line', a, b, w, dash, layer, dim });
  const T = (p: P2, h: number, s: string, angle = 0, anchor: 'start' | 'middle' | 'end' = 'start', layer: Layer = 'TESTI', bold = false, dim?: number) =>
    prims.push({ t: 'text', p, h, s, angle, anchor, layer, bold, dim });

  // ---- view arrangement (model sizes) ----
  const byId = new Map(views.map((v) => [v.id, v]));
  // portrait sheets: two columns, the section beside the top view
  const portrait = format === 'A4V' || format === 'A3V';
  const grid: (ViewId | null)[][] =
    method === 'eu'
      ? portrait
        ? [
            ['front', 'side'],
            ['top', 'section'],
          ]
        : [
            ['front', 'side', 'section'],
            ['top', 'iso', null],
          ]
      : portrait
        ? [
            ['top', 'section'],
            ['front', 'side'],
          ]
        : [
            ['top', 'iso', 'section'],
            ['front', 'side', null],
          ];
  // the orthographic views decide the scale; the isometric goes in the free space afterwards
  const isoView = byId.get('iso');
  const gridIds = (c: ViewId | null) => !!c && c !== 'iso' && byId.has(c);
  const rowsUsed = grid.filter((r) => r.some(gridIds));
  const nCols = grid[0].length;
  const colsUsed = [...Array(nCols).keys()].filter((c) => rowsUsed.some((r) => gridIds(r[c])));
  const cellW = (c: number) => Math.max(0, ...rowsUsed.map((r) => (gridIds(r[c]) ? byId.get(r[c]!)!.max[0] - byId.get(r[c]!)!.min[0] : 0)));
  const cellH = (r: (ViewId | null)[]) => Math.max(0, ...colsUsed.map((c) => (gridIds(r[c]) ? byId.get(r[c]!)!.max[1] - byId.get(r[c]!)!.min[1] : 0)));
  const sumW = colsUsed.reduce((s, c) => s + cellW(c), 0);
  const sumH = rowsUsed.reduce((s, r) => s + cellH(r), 0);
  const gap = isA3(format) ? 22 : 16; // room for dimensions between views
  const tbW = 180, tbH = isA3(format) ? 36 : 32;
  const free = format === 'FREE';
  const showTitle = opts.showTitle !== false;
  const showFrame = opts.showFrame !== false;
  const tbRoom = showTitle ? tbH : 0;

  // sheet size: fixed, or (1:1 free sheet) as big as the views
  let [W, H] = SIZES[format];
  if (free) {
    const s = opts.scale ?? 1;
    const isoS = opts.isoScale ?? s;
    const blockW = sumW * s + gap * Math.max(0, colsUsed.length - 1);
    const blockH = sumH * s + gap * Math.max(0, rowsUsed.length - 1);
    const iw = isoView ? (isoView.max[0] - isoView.min[0]) * isoS : 0;
    const ih = isoView ? (isoView.max[1] - isoView.min[1]) * isoS : 0;
    const contentW = blockW + (isoView ? gap + iw : 0);
    const contentH = Math.max(blockH, isoView ? ih + 5 : 0);
    W = Math.max(Math.ceil(20 + 12 + contentW + 12 + 10 + 2), showTitle ? tbW + 60 : 120);
    H = Math.max(Math.ceil(10 + 12 + contentH + 8 + tbRoom + 10 + 2), 120);
  }

  // ---- frame (left binding margin 20 mm, others 10 mm) and title block; both can be switched off ----
  const fx0 = 20, fy0 = 10, fx1 = W - 10, fy1 = H - 10;
  const frameFrom = prims.length;
  L([fx0, fy0], [fx1, fy0], lw.frame, 'SQUADRATURA');
  L([fx1, fy0], [fx1, fy1], lw.frame, 'SQUADRATURA');
  L([fx1, fy1], [fx0, fy1], lw.frame, 'SQUADRATURA');
  L([fx0, fy1], [fx0, fy0], lw.frame, 'SQUADRATURA');
  // centring marks
  for (const [a, b] of [
    [[W / 2, 0], [W / 2, fy0]],
    [[W / 2, H], [W / 2, fy1]],
    [[0, H / 2], [fx0, H / 2]],
    [[W, H / 2], [fx1, H / 2]],
  ] as [P2, P2][])
    L(a, b, lw.frame, 'SQUADRATURA');
  const frameTo = prims.length;
  const tx0 = fx1 - tbW, ty0 = fy1 - tbH;
  const rows = [ty0, ty0 + tbH * 0.4, ty0 + tbH * 0.7, fy1];
  L([tx0, ty0], [fx1, ty0], lw.thick, 'SQUADRATURA');
  L([tx0, ty0], [tx0, fy1], lw.thick, 'SQUADRATURA');
  L([tx0, rows[1]], [fx1, rows[1]], lw.thin, 'SQUADRATURA');
  L([tx0, rows[2]], [fx1, rows[2]], lw.thin, 'SQUADRATURA');
  const cols = [tx0, tx0 + 40, tx0 + 75, tx0 + 110, tx0 + 145, fx1];
  for (const c of cols.slice(1, -1)) L([c, rows[1]], [c, fy1], lw.thin, 'SQUADRATURA');
  const small = lw.small * 0.75;
  T([tx0 + 2, ty0 + 3.2], small, 'Titolo');
  T([tx0 + 2, rows[1] - 2.2], lw.text * 1.15, meta.title.slice(0, meta.weight ? 46 : 60), 0, 'start', 'TESTI', true);
  // total weight, in the box on the right of the title (only when every part has a material)
  if (meta.weight) {
    const wx = tx0 + 145;
    L([wx, ty0], [wx, rows[1]], lw.thin, 'SQUADRATURA');
    T([wx + 1.5, ty0 + 3.2], small, 'Peso totale');
    T([wx + 1.5, rows[1] - 2.2], lw.text, meta.weight, 0, 'start', 'TESTI', true);
  }
  const cells: [string, string][] = [
    ['Scala', '__SCALE__'],
    ['Formato', free ? 'Libero 1:1' : FORMAT_LABEL[format].replace(' orizzontale', '').replace(' verticale', ' vert.')],
    ['Unità', 'mm'],
    ['Data', meta.date],
    ['Proiezione', method === 'eu' ? 'Europea (ISO-E)' : 'Americana (ISO-A)'],
  ];
  cells.forEach(([k, v], i) => {
    T([cols[i] + 1.5, rows[1] + 2.8], small, k);
    T([cols[i] + 1.5, rows[2] - 1.4], lw.small, v);
  });
  T([tx0 + 1.5, rows[2] + 2.8], small, 'Materiale');
  T([tx0 + 1.5, fy1 - 1.6], lw.small, meta.material || '—');
  T([cols[2] + 1.5, rows[2] + 2.8], small, 'Tolleranze generali');
  T([cols[2] + 1.5, fy1 - 1.6], lw.small, 'ISO 2768-m');
  T([cols[4] + 1.5, rows[2] + 2.8], small, 'Foglio');
  T([cols[4] + 1.5, fy1 - 1.6], lw.small, '1 / 1');
  // projection symbol (ISO 5456-2): truncated cone side view + end view
  {
    const sx = cols[3] + 3, sy = rows[2] + 1.5, s = 5.5;
    const trap = (x: number): P2[] => [[x, sy + s * 0.25], [x + s * 1.6, sy], [x + s * 1.6, sy + s], [x, sy + s * 0.75]];
    const circ = (cx: number) => {
      for (const rr of [s / 2, s / 4]) {
        let prev: P2 | null = null;
        for (let i = 0; i <= 24; i++) {
          const a = (i / 24) * Math.PI * 2;
          const q: P2 = [cx + Math.cos(a) * rr, sy + s / 2 + Math.sin(a) * rr];
          if (prev) L(prev, q, lw.thin, 'SQUADRATURA');
          prev = q;
        }
      }
    };
    const drawTrap = (x: number) => {
      const t = trap(x);
      for (let i = 0; i < 4; i++) L(t[i], t[(i + 1) % 4], lw.thin, 'SQUADRATURA');
    };
    if (method === 'eu') {
      drawTrap(sx);
      circ(sx + s * 1.6 + 2.5 + s / 2);
    } else {
      circ(sx + s / 2);
      drawTrap(sx + s + 2.5);
    }
  }
  T([fx1 - 2, fy1 - 1.6], small, '3D Visor PRO', 0, 'end');
  const titleTo = prims.length;

  // ---- scale ----
  const areaX0 = fx0 + 12, areaY0 = fy0 + 12, areaX1 = fx1 - 12, areaY1 = showTitle ? ty0 - 8 : fy1 - 12;
  const availW = areaX1 - areaX0 - gap * Math.max(0, colsUsed.length - 1);
  const availH = areaY1 - areaY0 - gap * Math.max(0, rowsUsed.length - 1);
  const fit = Math.min(availW / Math.max(sumW, 1e-6), availH / Math.max(sumH, 1e-6));
  const autoScale = free ? 1 : SCALES.find((s) => s <= fit) ?? SCALES[SCALES.length - 1];
  const scale = opts.scale ?? autoScale;
  const st = scaleText(scale);
  for (const p of prims) if (p.t === 'text' && p.s === '__SCALE__') p.s = st;
  // frame and title block switched off: take their lines and texts away
  if (!showTitle) prims.splice(frameTo, titleTo - frameTo);
  if (!showFrame) prims.splice(frameFrom, frameTo - frameFrom);

  // centre the whole block in the area (free sheet: from the top left, the isometric goes on the right)
  const blockW = sumW * scale + gap * Math.max(0, colsUsed.length - 1);
  const blockH = sumH * scale + gap * Math.max(0, rowsUsed.length - 1);
  const fits = free || (blockW <= areaX1 - areaX0 + 0.5 && blockH <= areaY1 - areaY0 + 0.5);
  let cy = free ? areaY0 : areaY0 + Math.max(0, (areaY1 - areaY0 - blockH) / 2);
  const placed: PlacedView[] = [];
  const baseBoxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const r of rowsUsed) {
    const rh = cellH(r) * scale;
    let cx = free ? areaX0 : areaX0 + Math.max(0, (areaX1 - areaX0 - blockW) / 2);
    for (const c of colsUsed) {
      const cw = cellW(c) * scale;
      const id = r[c];
      const v = id && id !== 'iso' ? byId.get(id) : undefined;
      if (v) {
        const centre: P2 = [(v.min[0] + v.max[0]) / 2, (v.min[1] + v.max[1]) / 2];
        const origin: P2 = [cx + cw / 2, cy + rh / 2];
        const hw = ((v.max[0] - v.min[0]) * scale) / 2, hh = ((v.max[1] - v.min[1]) * scale) / 2;
        baseBoxes.push({ x0: origin[0] - hw, y0: origin[1] - hh, x1: origin[0] + hw, y1: origin[1] + hh });
        if (v.id === 'iso') {
          origin[0] += moves.iso[0];
          origin[1] += moves.iso[1];
        } else {
          origin[0] += moves.group[0];
          origin[1] += moves.group[1];
          if (v.id === 'top') origin[1] += moves.top;
          if (v.id === 'side') origin[0] += moves.side;
          if (v.id === 'section') origin[0] += moves.section;
        }
        placed.push({ view: v, origin, centre, box: { x0: origin[0] - hw, y0: origin[1] - hh, x1: origin[0] + hw, y1: origin[1] + hh }, scale });
      }
      cx += cw + gap;
    }
    cy += rh + gap;
  }

  // isometric: in the largest free area (right of / below / beside the views), at the sheet scale if it fits
  let isoScale = scale;
  if (isoView) {
    const iw = isoView.max[0] - isoView.min[0], ih = isoView.max[1] - isoView.min[1];
    const ortho = baseBoxes;
    const bx0 = Math.min(...ortho.map((b) => b.x0), areaX1), by0 = Math.min(...ortho.map((b) => b.y0), areaY1);
    const bx1 = Math.max(...ortho.map((b) => b.x1), areaX0), by1 = Math.max(...ortho.map((b) => b.y1), areaY0);
    const rects: { x0: number; y0: number; x1: number; y1: number }[] = [
      { x0: bx1 + gap, y0: areaY0, x1: areaX1, y1: areaY1 }, // right of everything
      { x0: areaX0, y0: by1 + gap, x1: areaX1, y1: areaY1 }, // below everything
    ];
    // free cells inside the block (e.g. beside the top view)
    for (const b of ortho) {
      const below = { x0: b.x1 + gap, y0: b.y0, x1: areaX1, y1: areaY1 };
      if (!ortho.some((o) => o !== b && o.x1 > below.x0 && o.x0 < below.x1 && o.y1 > below.y0 && o.y0 < below.y1)) rects.push(below);
    }
    let best = { s: 0, r: rects[0] };
    for (const r of rects) {
      const w = r.x1 - r.x0, h = r.y1 - r.y0 - 5; // room for the title
      if (w <= 0 || h <= 0) continue;
      const sc = Math.min(scale, w / Math.max(iw, 1e-6), h / Math.max(ih, 1e-6));
      if (sc > best.s) best = { s: sc, r };
    }
    isoScale = best.s >= scale ? scale : SCALES.find((x) => x <= best.s) ?? best.s;
    if (isoScale <= 0) isoScale = scale;
    if (opts.isoScale) isoScale = opts.isoScale; // chosen by the user
    const r = best.r;
    const origin: P2 = [(r.x0 + r.x1) / 2 + moves.iso[0], (r.y0 + r.y1) / 2 + 2.5 + moves.iso[1]];
    const hw = (iw * isoScale) / 2, hh = (ih * isoScale) / 2;
    placed.push({
      view: isoView,
      origin,
      centre: [(isoView.min[0] + isoView.max[0]) / 2, (isoView.min[1] + isoView.max[1]) / 2],
      box: { x0: origin[0] - hw, y0: origin[1] - hh, x1: origin[0] + hw, y1: origin[1] + hh },
      scale: isoScale,
    });
  }

  // constrained views never slide over the front view (or the side view, for the section)
  {
    const minGap = gap * 0.8; // room for the dimensions between the views
    const get = (id: ViewId) => placed.find((p) => p.view.id === id);
    const shift = (pv: PlacedView, dx: number, dy: number) => {
      pv.origin = [pv.origin[0] + dx, pv.origin[1] + dy];
      pv.box = { x0: pv.box.x0 + dx, y0: pv.box.y0 + dy, x1: pv.box.x1 + dx, y1: pv.box.y1 + dy };
    };
    const front = get('front');
    const top = get('top');
    const side = get('side');
    const sec = get('section');
    if (front && top) {
      if (method === 'eu' && top.box.y0 < front.box.y1 + minGap) shift(top, 0, front.box.y1 + minGap - top.box.y0);
      if (method === 'us' && top.box.y1 > front.box.y0 - minGap) shift(top, 0, front.box.y0 - minGap - top.box.y1);
    }
    if (front && side && side.box.x0 < front.box.x1 + minGap) shift(side, front.box.x1 + minGap - side.box.x0, 0);
    const left = side ?? front;
    if (!portrait) {
      if (left && sec && sec.box.x0 < left.box.x1 + minGap) shift(sec, left.box.x1 + minGap - sec.box.x0, 0);
    } else if (sec) {
      // portrait: the section sits in its own row, clear of the views above / below it
      const others = placed.filter((p) => p !== sec);
      for (const o of others) {
        const overlapX = sec.box.x0 < o.box.x1 && sec.box.x1 > o.box.x0;
        const overlapY = sec.box.y0 < o.box.y1 + minGap && sec.box.y1 + minGap > o.box.y0;
        if (overlapX && overlapY) shift(sec, 0, method === 'eu' ? o.box.y1 + minGap - sec.box.y0 : o.box.y0 - minGap - sec.box.y1);
      }
    }
  }
  const toPaper = (pv: PlacedView, q: P2): P2 => [pv.origin[0] + (q[0] - pv.centre[0]) * pv.scale, pv.origin[1] - (q[1] - pv.centre[1]) * pv.scale];
  const snap: Sheet['snap'] = [];
  const circlesOut: Sheet['circles'] = [];
  const names: Record<ViewId, string> = {
    front: 'Vista frontale',
    top: 'Vista dall’alto',
    side: method === 'eu' ? 'Vista laterale sinistra' : 'Vista laterale destra',
    iso: 'Assonometria isometrica',
    section: meta.sectionName || 'Sezione A-A',
  };

  for (const pv of placed) {
    const v = pv.view;
    for (const s of v.segs) {
      const a = toPaper(pv, s.a), b = toPaper(pv, s.b);
      if (s.kind === 'visible' || s.kind === 'cut') L(a, b, lw.thick, s.kind === 'cut' ? 'TAGLIO' : 'CONTORNI');
      else if (s.kind === 'hidden') L(a, b, lw.thin, 'NASCOSTE', [3, 1.5]);
      else if (s.kind === 'tangent') L(a, b, lw.thin, 'TANGENTI');
      else if (s.kind === 'center') L(a, b, lw.thin, 'ASSI', [8, 1.5, 1, 1.5]);
    }
    const cut = (v as View2D & { cut?: [P2, P2][] }).cut;
    if (cut) for (const s of hatchLines(cut, 3 / scale)) L(toPaper(pv, s.a), toPaper(pv, s.b), lw.thin, 'TRATTEGGIO');
    T([pv.box.x0, pv.box.y0 - 3.5], lw.small, pv.scale !== scale ? `${names[v.id]} (scala ${scaleText(pv.scale)})` : names[v.id], 0, 'start', 'TESTI');
    v.points.forEach((p, i) => snap.push({ view: v.id, p, paper: toPaper(pv, p), p3: v.points3[i] }));
    for (const c of v.circles) circlesOut.push({ view: v.id, c: c.c, r: c.r, paper: toPaper(pv, c.c), pr: c.r * pv.scale, c3: c.c3, n3: c.n3 });
  }

  // ---- dimensions (ISO 129): thin lines, filled arrows, text above the line ----
  const arrow = (tip: P2, dir: P2, dim: number) => {
    const l = Math.hypot(dir[0], dir[1]) || 1;
    const ux = dir[0] / l, uy = dir[1] / l;
    const len = lw.arrow, half = len * Math.tan((15 * Math.PI) / 180);
    const base: P2 = [tip[0] - ux * len, tip[1] - uy * len];
    prims.push({ t: 'fill', pts: [tip, [base[0] - uy * half, base[1] + ux * half], [base[0] + uy * half, base[1] - ux * half]], layer: 'QUOTE', dim });
  };
  for (const dm of dims) {
    const pv = placed.find((p) => p.view.id === dm.view);
    if (!pv) continue;
    const red = selectedDim === dm.id;
    const layer: Layer = 'QUOTE';
    const w = lw.thin;
    const A = toPaper(pv, dm.a), B = toPaper(pv, dm.b);
    if (dm.kind === 'dia') {
      const r = Math.hypot(B[0] - A[0], B[1] - A[1]);
      const ang = ((dm.ang ?? -45) * Math.PI) / 180;
      const ux = Math.cos(ang), uy = Math.sin(ang);
      const p1: P2 = [A[0] - ux * r, A[1] - uy * r], p2: P2 = [A[0] + ux * r, A[1] + uy * r];
      const ext: P2 = [p2[0] + ux * (lw.text * 3), p2[1] + uy * (lw.text * 3)];
      L(p1, ext, w, layer, undefined, dm.id);
      arrow(p1, [-ux, -uy], dm.id);
      arrow(p2, [ux, uy], dm.id);
      const txt = `${dm.count && dm.count > 1 ? `${dm.count}× ` : ''}Ø${fmtNum(Math.hypot(dm.b[0] - dm.a[0], dm.b[1] - dm.a[1]) * 2)}`;
      // horizontal shoulder towards the outside, text on top of it
      const right = ux >= 0;
      const tl = txt.length * lw.text * 0.62;
      const end: P2 = [ext[0] + (right ? tl : -tl), ext[1]];
      L(ext, end, w, layer, undefined, dm.id);
      T([right ? ext[0] + 0.5 : ext[0] - 0.5, ext[1] - 0.8], lw.text, txt, 0, right ? 'start' : 'end', layer, red, dm.id);
      continue;
    }
    // direction of the dimension line and its normal (paper)
    let dir: P2;
    if (dm.kind === 'h') dir = [1, 0];
    else if (dm.kind === 'v') dir = [0, 1];
    else {
      const l = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1;
      dir = [(B[0] - A[0]) / l, (B[1] - A[1]) / l];
    }
    const nrm: P2 = [-dir[1], dir[0]];
    // dimension line position: offset from the first point along the normal
    const base = A[0] * nrm[0] + A[1] * nrm[1];
    const lineD = base + dm.off;
    const proj = (q: P2): P2 => {
      const t = q[0] * dir[0] + q[1] * dir[1];
      return [dir[0] * t + nrm[0] * lineD, dir[1] * t + nrm[1] * lineD];
    };
    const PA = proj(A), PB = proj(B);
    const value = dm.kind === 'h' ? Math.abs(dm.b[0] - dm.a[0]) : dm.kind === 'v' ? Math.abs(dm.b[1] - dm.a[1]) : Math.hypot(dm.b[0] - dm.a[0], dm.b[1] - dm.a[1]);
    // extension lines: 1 mm gap from the part, 2 mm beyond the dimension line
    for (const [Q, PQ] of [
      [A, PA],
      [B, PB],
    ] as [P2, P2][]) {
      const vx = PQ[0] - Q[0], vy = PQ[1] - Q[1];
      const l = Math.hypot(vx, vy);
      if (l < 1e-6) continue;
      const ux = vx / l, uy = vy / l;
      L([Q[0] + ux * 1, Q[1] + uy * 1], [PQ[0] + ux * 2, PQ[1] + uy * 2], w, layer, undefined, dm.id);
    }
    L(PA, PB, w, layer, undefined, dm.id);
    const dl = Math.hypot(PB[0] - PA[0], PB[1] - PA[1]);
    const inside = dl > lw.arrow * 2.6;
    const d1: P2 = [(PA[0] - PB[0]) / (dl || 1), (PA[1] - PB[1]) / (dl || 1)];
    if (inside) {
      arrow(PA, d1, dm.id);
      arrow(PB, [-d1[0], -d1[1]], dm.id);
    } else {
      arrow(PA, [-d1[0], -d1[1]], dm.id);
      arrow(PB, d1, dm.id);
    }
    const mid: P2 = [(PA[0] + PB[0]) / 2, (PA[1] + PB[1]) / 2];
    // text above the line (paper y grows downwards), rotated with vertical lines
    let angle = (Math.atan2(-(PB[1] - PA[1]), PB[0] - PA[0]) * 180) / Math.PI;
    if (angle > 90.01) angle -= 180;
    if (angle < -89.99) angle += 180;
    const ar = (angle * Math.PI) / 180;
    const up: P2 = [-Math.sin(ar), -Math.cos(ar)];
    T([mid[0] + up[0] * 1, mid[1] + up[1] * 1], lw.text, fmtNum(value), angle, 'middle', layer, red, dm.id);
  }

  // ---- notes: same font as the other texts, one line per row ----
  for (const n of opts.notes ?? []) {
    const h = noteHeight(format, n.size);
    n.s.split('\n').forEach((line, i) => {
      prims.push({ t: 'text', p: [n.p[0], n.p[1] + i * h * 1.6], h, s: line, angle: 0, anchor: 'start', layer: 'TESTI', bold: opts.selectedNote === n.id, note: n.id });
    });
  }
  return { w: W, h: H, scale, scaleText: st, prims, placed, snap, circles: circlesOut, fits, autoScale };
}

/** text height of a note (paper mm) */
export function noteHeight(format: Format, size: Note['size']) {
  const lw = widths(format);
  return size === 'small' ? lw.small : size === 'big' ? lw.text * 1.4 : lw.text;
}

/** automatic dimensions: overall sizes of each orthographic view and the hole diameters */
export function autoDims(views: View2D[], startId: number): Dim[] {
  const out: Dim[] = [];
  let id = startId;
  for (const v of views) {
    if (v.id === 'iso') continue;
    const w = v.max[0] - v.min[0], h = v.max[1] - v.min[1];
    if (w > 1e-6) out.push({ id: id++, view: v.id, kind: 'h', a: [v.min[0], v.min[1]], b: [v.max[0], v.min[1]], off: 9, auto: true });
    if (h > 1e-6) out.push({ id: id++, view: v.id, kind: 'v', a: [v.max[0], v.min[1]], b: [v.max[0], v.max[1]], off: -9, auto: true });
    // diameters: one per size, with the count
    // only the outer circle of concentric ones, inside the view and not larger than the part
    const limit = Math.min(w, h) * 0.48;
    const outer = v.circles.filter(
      (c) =>
        c.r <= limit &&
        c.c[0] >= v.min[0] - 1e-6 &&
        c.c[0] <= v.max[0] + 1e-6 &&
        c.c[1] >= v.min[1] - 1e-6 &&
        c.c[1] <= v.max[1] + 1e-6 &&
        !v.circles.some((q) => q !== c && q.r > c.r && q.r <= limit && Math.hypot(q.c[0] - c.c[0], q.c[1] - c.c[1]) < 1e-3),
    );
    const groups = new Map<string, { c: P2; r: number; n: number }>();
    for (const c of outer) {
      const k = c.r.toFixed(2);
      const g = groups.get(k);
      if (g) g.n++;
      else groups.set(k, { c: c.c, r: c.r, n: 1 });
    }
    const angles = [-45, -135, 45, 135];
    [...groups.values()]
      .sort((a, b) => b.r - a.r)
      .slice(0, 4)
      .forEach((g, i) => out.push({ id: id++, view: v.id, kind: 'dia', a: g.c, b: [g.c[0] + g.r, g.c[1]], off: 0, auto: true, count: g.n, ang: angles[i % 4] }));
  }
  return out;
}
