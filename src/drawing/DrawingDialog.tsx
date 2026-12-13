import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX } from 'react';
import type { Viewer } from '../viewer/Viewer';
import { extractEdges, projectView, rotateInput, rotY, viewBasis, type DrawingInput, type P2, type V3, type View2D, type ViewId } from './project';
import {
  autoDims,
  layoutSheet,
  widths,
  scaleText,
  NO_MOVES,
  FORMAT_LABEL,
  SCALE_CHOICES,
  type Dim,
  type Format,
  type Method,
  type Note,
  type Sheet,
  type ViewMoves,
} from './sheet.ts';
import { writeDxf, writePdf } from './writers';
import { saveBytes } from '../platform';
import { IconClose, IconDrawing, IconUndo, IconRedo } from '../ui/Icons';

interface EditState {
  manual: Dim[];
  removedAuto: string[];
  overrides: Record<string, Partial<Dim>>;
  moves: ViewMoves;
  rot: number; // quarter turns of the part around the vertical axis (as seen in the top view)
  notes: Note[];
  scale: number | null; // chosen drawing scale (null: automatic)
  isoScale: number | null; // chosen scale of the isometric view (null: automatic)
}

/** everything needed to bring a drawing back (kept while the model is open, saved in project files) */
export interface DrawingSaved {
  format: Format;
  method: Method;
  sel: Record<ViewId, boolean>;
  hidden: boolean;
  tangent: boolean;
  centers: boolean;
  auto: boolean;
  ed: EditState;
  seq: number;
  showTitle?: boolean;
  showFrame?: boolean;
}

interface Props {
  viewer: Viewer;
  title: string;
  hidden: boolean; // closed: the work stays, the panel is only hidden
  initial?: DrawingSaved | null;
  onState?: (s: DrawingSaved) => void;
  meta: { material: string; weight: string | null };
  onClose: () => void;
  onDone: (msg: string) => void;
}

type Mode = 'select' | 'lin' | 'dia' | 'note' | 'ord';
type LinKind = 'auto' | 'h' | 'v' | 'al';

const VIEW_LABELS = (m: Method): [ViewId, string, string][] => [
  ['front', 'PV', 'Vista frontale'],
  ['top', 'PO', 'Vista dall’alto (pianta)'],
  ['side', 'PL', m === 'eu' ? 'Vista laterale sinistra' : 'Vista laterale destra'],
  ['iso', 'ISO', 'Isometrica'],
  ['section', 'SEZ', 'Sezione (dalla vista sezione)'],
];

const EMPTY: EditState = { manual: [], removedAuto: [], overrides: {}, moves: NO_MOVES, rot: 0, notes: [], scale: null, isoScale: null };
const MM_PX = 96 / 25.4; // screen pixels of one real millimetre at 100 %

/** redrawn only when its own inputs change (it stays mounted, hidden, while the model is open) */
export const DrawingDialog = memo(DrawingDialogImpl);

function DrawingDialogImpl({ viewer, title, hidden: closed, initial, onState, meta, onClose, onDone }: Props) {
  const [input, setInput] = useState<DrawingInput>(() => viewer.drawingInput());
  const [rotApplied, setRotApplied] = useState(initial?.ed.rot ?? 0);
  const rinput = useMemo(() => rotateInput(input, rotApplied), [input, rotApplied]);
  const edges = useMemo(() => extractEdges(rinput), [rinput]);
  const hasSection = !!input.section;
  const [format, setFormat] = useState<Format>(initial?.format ?? 'A3');
  const [method, setMethod] = useState<Method>(initial?.method ?? 'eu');
  const [sel, setSel] = useState<Record<ViewId, boolean>>(initial?.sel ?? { front: true, top: true, side: true, iso: true, section: hasSection });
  const [hidden, setHidden] = useState(initial?.hidden ?? true);
  const [tangent, setTangent] = useState(initial?.tangent ?? true);
  const [centers, setCenters] = useState(initial?.centers ?? true);
  const [showTitle, setShowTitle] = useState(initial?.showTitle ?? true);
  const [showFrame, setShowFrame] = useState(initial?.showFrame ?? true);
  // continuous dimensions: a zero, the axis of the view, progressive from 0 or each from the previous point
  const [ordAxis, setOrdAxis] = useState<'h' | 'v'>('h');
  const [ordKind, setOrdKind] = useState<'prog' | 'chain'>('prog');
  const [ordZero, setOrdZero] = useState<{ view: ViewId; p: P2; p3?: V3 } | null>(null);
  const [ordLast, setOrdLast] = useState<{ p: P2; p3?: V3; n: number } | null>(null);
  const lastEsc = useRef(0);
  const [auto, setAuto] = useState(initial?.auto ?? true);
  // ---- editable state (undo / redo) ----
  const [ed, setEd] = useState<EditState>(() => ({ ...EMPTY, ...(initial?.ed ?? {}) }));
  const [pendRot, setPendRot] = useState(ed.rot);
  useEffect(() => {
    setPendRot(ed.rot);
    setRotApplied(ed.rot);
  }, [ed.rot]);
  const undoStack = useRef<EditState[]>([]);
  const redoStack = useRef<EditState[]>([]);
  const [, bump] = useState(0);
  /** change the editable state, remembering the previous one for Annulla */
  const commit = (next: EditState, prev: EditState = ed) => {
    undoStack.current.push(prev);
    if (undoStack.current.length > 200) undoStack.current.shift();
    redoStack.current = [];
    setEd(next);
    bump((x) => x + 1);
  };
  const undo = () => {
    const p = undoStack.current.pop();
    if (!p) return;
    redoStack.current.push(ed);
    setEd(p);
    setSelDim(null);
    bump((x) => x + 1);
  };
  const redo = () => {
    const n = redoStack.current.pop();
    if (!n) return;
    undoStack.current.push(ed);
    setEd(n);
    bump((x) => x + 1);
  };
  const [mode, setMode] = useState<Mode>('select');
  const [linKind, setLinKind] = useState<LinKind>('auto');
  const [first, setFirst] = useState<{ view: ViewId; p: P2; p3?: V3 } | null>(null);
  const [hover, setHover] = useState<P2 | null>(null);
  const [selDim, setSelDim] = useState<number | null>(null);
  const [selNote, setSelNote] = useState<number | null>(null);
  const [selView, setSelView] = useState<ViewId | null>(null);
  const [noteText, setNoteText] = useState('Nota');
  const [noteSize, setNoteSize] = useState<Note['size']>('text');
  const [views, setViews] = useState<View2D[] | null>(null);
  const [busy, setBusy] = useState(true);
  const [dragging, setDragging] = useState<string | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const scrollRef = useRef<HTMLElement>(null);
  const seq = useRef(initial?.seq ?? 1);
  const drag = useRef<{ kind: 'view' | 'dim' | 'note'; target: ViewId | number; start: P2; base: EditState; moved: boolean } | null>(null);
  const pan = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);

  // the work is kept by the program while the model stays open
  useEffect(() => {
    onState?.({ format, method, sel, hidden, tangent, centers, auto, ed, seq: seq.current, showTitle, showFrame });
  }, [format, method, sel, hidden, tangent, centers, auto, ed, onState, showTitle, showFrame]);

  // ---- views (heavy): recomputed when the set, method or line options change ----
  const key = `${rotApplied}|${method}|${hidden}|${tangent}|${Object.entries(sel)
    .filter(([, v]) => v)
    .map(([k]) => k)
    .join(',')}`;
  useEffect(() => {
    setBusy(true);
    const t = setTimeout(() => {
      const ids = (Object.keys(sel) as ViewId[]).filter((k) => sel[k] && (k !== 'section' || hasSection));
      setViews(ids.map((id) => projectView(id, rinput, edges, method, hidden, tangent)));
      setBusy(false);
    }, 30);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, rinput]);

  // auto dimensions keep their identity by view + kind + position; moved ones keep their new place
  const autoList = useMemo(() => {
    if (!views || !auto) return [];
    return autoDims(views, 100000)
      .filter((d) => !ed.removedAuto.includes(dimKey(d)))
      .map((d) => ({ ...d, ...(ed.overrides[dimKey(d)] ?? {}) }));
  }, [views, auto, ed.removedAuto, ed.overrides]);
  const allDims = useMemo(() => [...autoList, ...ed.manual.filter((d) => views?.some((v) => v.id === d.view))], [autoList, ed.manual, views]);

  // centre lines and hole axes can be switched off
  const shownViews = useMemo(() => (views && !centers ? views.map((v) => ({ ...v, segs: v.segs.filter((s) => s.kind !== 'center') })) : views), [views, centers]);
  const date = useMemo(() => new Date().toLocaleDateString('it-IT'), []);
  const sheetMeta = useMemo(() => ({ title, date, material: meta.material, weight: meta.weight }), [title, date, meta.material, meta.weight]);
  const layoutOpts = useMemo(() => ({ scale: ed.scale, isoScale: ed.isoScale, notes: ed.notes, showTitle, showFrame }), [ed.scale, ed.isoScale, ed.notes, showTitle, showFrame]);
  const sheet: Sheet | null = useMemo(() => {
    if (!shownViews) return null;
    return layoutSheet(shownViews, format, method, allDims, sheetMeta, selDim, ed.moves, { ...layoutOpts, selectedNote: selNote });
  }, [shownViews, format, method, allDims, sheetMeta, selDim, ed.moves, layoutOpts, selNote]);
  const isoPlaced = sheet?.placed.find((p) => p.view.id === 'iso');

  /** world point of the rotated part -> part coordinates (no rotation) */
  const unrot = (p: V3): V3 => rotY(p, -rotApplied);

  /** regenerate the views with the new orientation and move each manual dimension to the view that shows it */
  const regenerate = () => {
    const k = pendRot;
    if (k === ed.rot) return;
    const sec = rotateInput(input, k).section;
    const enabled = (Object.keys(sel) as ViewId[]).filter((v) => sel[v] && v !== 'iso' && (v !== 'section' || hasSection));
    let lost = 0;
    const manual: Dim[] = [];
    for (const d of ed.manual) {
      if (!d.a3 || !d.w3) {
        lost++;
        continue;
      }
      const A = rotY(d.a3, k), W = rotY(d.w3, k);
      const lw = Math.hypot(W[0], W[1], W[2]) || 1;
      const Wn: V3 = [W[0] / lw, W[1] / lw, W[2] / lw];
      const B = d.b3 ? rotY(d.b3, k) : null;
      const dotv = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      const order = [d.view, 'front', 'top', 'side', 'section'].filter((v, i, arr) => arr.indexOf(v) === i && enabled.includes(v as ViewId)) as ViewId[];
      let placed: Dim | null = null;
      for (const vid of order) {
        const { r, u, d: dir } = viewBasis(vid, method, sec);
        if (vid === 'section' && sec && (dotv(sec.n, A) + sec.c < -1e-6 || (B && dotv(sec.n, B) + sec.c < -1e-6))) continue;
        const a2: P2 = [dotv(A, r), dotv(A, u)];
        if (d.kind === 'dia') {
          if (Math.abs(dotv(Wn, dir)) < 0.999) continue;
          const rad = Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]);
          placed = { ...d, view: vid, a: a2, b: [a2[0] + rad, a2[1]] };
          break;
        }
        if (!B || Math.abs(dotv(Wn, dir)) > 1e-3) continue;
        const kind: Dim['kind'] = Math.abs(dotv(Wn, r)) > 0.999 ? 'h' : Math.abs(dotv(Wn, u)) > 0.999 ? 'v' : 'al';
        const b2: P2 = [dotv(B, r), dotv(B, u)];
        if (Math.hypot(b2[0] - a2[0], b2[1] - a2[1]) < 1e-6) continue;
        placed = { ...d, view: vid, kind, a: a2, b: b2 };
        break;
      }
      if (placed) manual.push(placed);
      else lost++;
    }
    // auto dimensions are made again for the new views; manual ones, notes and scales are kept
    commit({ ...ed, rot: k, manual, removedAuto: [], overrides: {}, moves: { ...ed.moves, top: 0, side: 0, section: 0 } });
    setSelDim(null);
    setFirst(null);
    if (lost) onDone(`${lost === 1 ? 'Una quota non è' : `${lost} quote non sono`} più visibile nelle nuove viste ed è stata tolta (Annulla per tornare indietro).`);
  };

  const removeDim = (id: number) => {
    const d = allDims.find((x) => x.id === id);
    if (!d) return;
    if (d.auto) commit({ ...ed, removedAuto: [...ed.removedAuto, dimKey(d)] });
    else commit({ ...ed, manual: ed.manual.filter((x) => x.id !== id) });
    setSelDim(null);
  };
  const removeNote = (id: number) => {
    commit({ ...ed, notes: ed.notes.filter((n) => n.id !== id) });
    setSelNote(null);
  };

  // ---- keyboard: Delete removes the selected dimension or note, Ctrl+Z / Ctrl+Y, Esc ----
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  keyRef.current = (e: KeyboardEvent) => {
    if (closed) return;
    const t = e.target as HTMLElement;
    const typing = t?.tagName === 'TEXTAREA' || (t?.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text');
    const k = e.key.toLowerCase();
    if (e.ctrlKey && (k === 'z' || k === 'y') && !typing) {
      if (k === 'z' && !e.shiftKey) undo();
      else redo();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (typing) {
        t.blur();
        return;
      }
      const now = performance.now();
      const double = now - lastEsc.current < 600;
      lastEsc.current = now;
      // Esc leaves the tools and goes back to Seleziona, nothing else
      if (mode !== 'select' || first) {
        setMode('select');
        setFirst(null);
        setHover(null);
        setOrdZero(null);
        setOrdLast(null);
        return;
      }
      if (selView || selNote !== null || selDim !== null) {
        setSelView(null);
        setSelNote(null);
        setSelDim(null);
      }
      // a double Esc closes the panel (the drawing stays: it can be opened again)
      if (double) {
        lastEsc.current = 0;
        onClose();
      }
      return;
    }
    if (typing) return;
    if ((e.key === 'Delete' || e.key === 'Backspace') && (selDim !== null || selNote !== null)) {
      if (selDim !== null) removeDim(selDim);
      else if (selNote !== null) removeNote(selNote);
      e.preventDefault();
      e.stopPropagation();
    }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // ---- zoom: 100 % = real size on screen; the wheel zooms around the pointer, the middle button pans ----
  const [area, setArea] = useState({ w: 800, h: 600 });
  const [zoom, setZoom] = useState(1); // 1 = whole sheet in the window
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setArea({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const fitPx = sheet ? Math.max(0.05, Math.min((area.w - 28) / sheet.w, (area.h - 28) / sheet.h)) : 1;
  const pxPerMm = fitPx * zoom;
  const percent = Math.round((pxPerMm / MM_PX) * 100);
  const anchor = useRef<{ paper: P2; mx: number; my: number } | null>(null);
  const zoomAt = (factor: number, client?: { x: number; y: number }) => {
    const el = scrollRef.current;
    const svg = svgRef.current;
    if (el && svg && sheet) {
      const r = svg.getBoundingClientRect();
      const er = el.getBoundingClientRect();
      const cx = client?.x ?? er.left + er.width / 2;
      const cy = client?.y ?? er.top + er.height / 2;
      anchor.current = { paper: [(cx - r.left) / pxPerMm, (cy - r.top) / pxPerMm], mx: cx, my: cy };
    }
    setZoom((z) => Math.max(0.25, Math.min(60, z * factor)));
  };
  useLayoutEffect(() => {
    const a = anchor.current;
    const el = scrollRef.current;
    const svg = svgRef.current;
    if (!a || !el || !svg) return;
    anchor.current = null;
    const r = svg.getBoundingClientRect();
    el.scrollLeft += r.left + a.paper[0] * pxPerMm - a.mx;
    el.scrollTop += r.top + a.paper[1] * pxPerMm - a.my;
  }, [pxPerMm]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, { x: e.clientX, y: e.clientY });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  });

  const toPaper = (e: { clientX: number; clientY: number }): P2 | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const m = svg.getScreenCTM();
    if (!m) return null;
    const q = pt.matrixTransform(m.inverse());
    return [q.x, q.y];
  };
  const nearestSnap = (p: P2) => {
    if (!sheet) return null;
    let best: Sheet['snap'][number] | null = null,
      bd = Math.max(1.5, 4 / Math.max(zoom, 1));
    for (const s of sheet.snap) {
      const d = Math.hypot(s.paper[0] - p[0], s.paper[1] - p[1]);
      if (d < bd && (!first || s.view === first.view)) {
        bd = d;
        best = s;
      }
    }
    return best;
  };
  const nearestCircle = (p: P2) => {
    if (!sheet) return null;
    let best: Sheet['circles'][number] | null = null,
      bd = 3;
    for (const c of sheet.circles) {
      const d = Math.abs(Math.hypot(c.paper[0] - p[0], c.paper[1] - p[1]) - c.pr);
      const inside = Math.hypot(c.paper[0] - p[0], c.paper[1] - p[1]) < c.pr;
      const score = inside ? Math.min(d, 1) : d;
      if (score < bd) {
        bd = score;
        best = c;
      }
    }
    return best;
  };
  const viewAt = (p: P2) => {
    if (!sheet) return null;
    const m = 3; // a little margin around each view
    const hit = sheet.placed.filter((pv) => p[0] >= pv.box.x0 - m && p[0] <= pv.box.x1 + m && p[1] >= pv.box.y0 - m && p[1] <= pv.box.y1 + m);
    hit.sort((a, b) => (a.box.x1 - a.box.x0) * (a.box.y1 - a.box.y0) - (b.box.x1 - b.box.x0) * (b.box.y1 - b.box.y0));
    return hit[0] ?? null;
  };

  // ---- dragging (select mode): views, dimensions and notes; middle button pans ----
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button === 1) {
      const el = scrollRef.current;
      if (el) pan.current = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, st: el.scrollTop };
      (e.currentTarget as Element).setPointerCapture(e.pointerId);
      e.preventDefault();
      return;
    }
    if (mode !== 'select' || e.button !== 0) return;
    const p = toPaper(e);
    if (!p || !sheet) return;
    const target = e.target as Element;
    const dimAttr = target.closest('[data-dim]')?.getAttribute('data-dim');
    const noteAttr = target.closest('[data-note]')?.getAttribute('data-note');
    if (noteAttr) {
      drag.current = { kind: 'note', target: +noteAttr, start: p, base: ed, moved: false };
      setSelNote(+noteAttr);
      setSelDim(null);
      setSelView(null);
      const n = ed.notes.find((x) => x.id === +noteAttr);
      if (n) {
        setNoteText(n.s);
        setNoteSize(n.size);
      }
    } else if (dimAttr) {
      drag.current = { kind: 'dim', target: +dimAttr, start: p, base: ed, moved: false };
      setSelDim(+dimAttr);
      setSelNote(null);
      setSelView(null);
    } else {
      const pv = viewAt(p);
      setSelNote(null);
      if (!pv) {
        setSelDim(null);
        setSelView(null);
        return;
      }
      setSelView(pv.view.id);
      drag.current = { kind: 'view', target: pv.view.id, start: p, base: ed, moved: false };
    }
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };

  const applyDrag = (p: P2) => {
    const d = drag.current;
    if (!d || !sheet) return;
    const dx = p[0] - d.start[0],
      dy = p[1] - d.start[1];
    if (!d.moved && Math.hypot(dx, dy) < 0.8) return;
    d.moved = true;
    const b = d.base;
    if (d.kind === 'note') {
      setEd({ ...b, notes: b.notes.map((n) => (n.id === d.target ? { ...n, p: [n.p[0] + dx, n.p[1] + dy] } : n)) });
      setDragging('note');
      return;
    }
    if (d.kind === 'view') {
      const id = d.target as ViewId;
      const mv = { ...b.moves };
      if (id === 'iso') mv.iso = [b.moves.iso[0] + dx, b.moves.iso[1] + dy];
      else if (id === 'top') mv.top = b.moves.top + dy; // stays aligned under / over the front view
      else if (id === 'side') mv.side = b.moves.side + dx; // stays at the height of the front view
      else if (id === 'section') mv.section = b.moves.section + dx;
      else mv.group = [b.moves.group[0] + dx, b.moves.group[1] + dy]; // front view: moves the whole group
      setEd({ ...b, moves: mv });
      setDragging(id);
      return;
    }
    // dimension: only along its own normal (linear) or around its circle (diameter)
    const dim = allDims.find((x) => x.id === d.target);
    if (!dim) return;
    let change: Partial<Dim>;
    const pv = sheet.placed.find((q) => q.view.id === dim.view);
    if (!pv) return;
    if (dim.kind === 'dia') {
      const c: P2 = [pv.origin[0] + (dim.a[0] - pv.centre[0]) * pv.scale, pv.origin[1] - (dim.a[1] - pv.centre[1]) * pv.scale];
      change = { ang: (Math.atan2(p[1] - c[1], p[0] - c[0]) * 180) / Math.PI };
    } else {
      const A: P2 = [pv.origin[0] + (dim.a[0] - pv.centre[0]) * pv.scale, pv.origin[1] - (dim.a[1] - pv.centre[1]) * pv.scale];
      const B: P2 = [pv.origin[0] + (dim.b[0] - pv.centre[0]) * pv.scale, pv.origin[1] - (dim.b[1] - pv.centre[1]) * pv.scale];
      let dir: P2 = dim.kind === 'h' ? [1, 0] : dim.kind === 'v' ? [0, 1] : [B[0] - A[0], B[1] - A[1]];
      const l = Math.hypot(dir[0], dir[1]) || 1;
      dir = [dir[0] / l, dir[1] / l];
      const nrm: P2 = [-dir[1], dir[0]];
      // new offset = pointer position measured along the normal, from the first point
      change = { off: (p[0] - A[0]) * nrm[0] + (p[1] - A[1]) * nrm[1] };
    }
    if (dim.auto) setEd({ ...b, overrides: { ...b.overrides, [dimKey(dim)]: { ...(b.overrides[dimKey(dim)] ?? {}), ...change } } });
    else setEd({ ...b, manual: b.manual.map((x) => (x.id === dim.id ? { ...x, ...change } : x)) });
    setDragging('dim');
  };

  // dragging: at most one new layout per screen frame (pointer moves can come much faster)
  const applyRef = useRef(applyDrag);
  applyRef.current = applyDrag;
  const dragNext = useRef<P2 | null>(null);
  const dragFrame = useRef(0);
  const queueDrag = (p: P2) => {
    dragNext.current = p;
    if (dragFrame.current) return;
    dragFrame.current = requestAnimationFrame(() => {
      dragFrame.current = 0;
      const q = dragNext.current;
      dragNext.current = null;
      if (q && drag.current) applyRef.current(q);
    });
  };

  const onPointerUp = () => {
    pan.current = null;
    // the last position of the drag is not lost
    if (dragFrame.current) {
      cancelAnimationFrame(dragFrame.current);
      dragFrame.current = 0;
      if (dragNext.current && drag.current) applyDrag(dragNext.current);
      dragNext.current = null;
    }
    const d = drag.current;
    drag.current = null;
    setDragging(null);
    if (d?.moved) {
      // one undo step for the whole drag
      undoStack.current.push(d.base);
      redoStack.current = [];
      bump((x) => x + 1);
    }
  };

  const onMove = (e: React.PointerEvent) => {
    if (pan.current) {
      const el = scrollRef.current;
      if (el) {
        el.scrollLeft = pan.current.sl - (e.clientX - pan.current.x);
        el.scrollTop = pan.current.st - (e.clientY - pan.current.y);
      }
      return;
    }
    const p = toPaper(e);
    if (!p) return;
    if (drag.current) {
      queueDrag(p);
      return;
    }
    if (mode === 'select' || mode === 'note') return setHover(null);
    if (mode === 'lin' || mode === 'ord') {
      const s = nearestSnap(p);
      setHover(s && (mode !== 'ord' || !ordZero || s.view === ordZero.view) ? s.paper : null);
    } else {
      const c = nearestCircle(p);
      setHover(c ? c.paper : null);
    }
  };

  const onClick = (e: React.MouseEvent) => {
    if (mode === 'select' || e.button !== 0) return; // handled by the pointer events
    const target = e.target as Element;
    const p = toPaper(e);
    if (!p || !sheet || !views) return;
    if (mode === 'note') {
      const id = seq.current++;
      const s = noteText.trim() ? noteText : 'Nota';
      commit({ ...ed, notes: [...ed.notes, { id, p, s, size: noteSize }] });
      setSelNote(id);
      setMode('select');
      return;
    }
    if (mode === 'ord') {
      const s = nearestSnap(p);
      if (!s) return;
      if (!ordZero) {
        setOrdZero({ view: s.view, p: s.p, p3: s.p3 });
        setOrdLast({ p: s.p, p3: s.p3, n: 0 });
        return;
      }
      if (s.view !== ordZero.view) return;
      const last = ordLast ?? { p: ordZero.p, p3: ordZero.p3, n: 0 };
      const k = ordAxis;
      const along = k === 'h' ? 0 : 1;
      if (Math.abs(s.p[along] - (ordKind === 'chain' ? last.p : ordZero.p)[along]) < 1e-6) return;
      const v = views.find((x) => x.id === ordZero.view)!;
      const w = widths(format);
      const cy = (v.min[1] + v.max[1]) / 2, cx = (v.min[0] + v.max[0]) / 2;
      // outside the part, on the side of the zero; progressive dimensions stack one above the other
      const side = k === 'h' ? (ordZero.p[1] <= cy ? 1 : -1) : ordZero.p[0] >= cx ? -1 : 1;
      const base = w.text * 2.4;
      const n = last.n + 1;
      const a = ordKind === 'chain' ? last : ordZero;
      const off = side * (ordKind === 'prog' ? base + (n - 1) * w.text * 2.3 : base);
      const bas = viewBasis(ordZero.view, method, rinput.section);
      const w3: V3 = k === 'h' ? bas.r : bas.u;
      commit({
        ...ed,
        manual: [...ed.manual, { id: seq.current++, view: ordZero.view, kind: k, a: a.p, b: s.p, off, a3: a.p3 && unrot(a.p3), b3: s.p3 && unrot(s.p3), w3: unrot(w3) }],
      });
      setOrdLast({ p: s.p, p3: s.p3, n });
      return;
    }
    const dimAttr = target.closest('[data-dim]')?.getAttribute('data-dim');
    if (dimAttr && !first) {
      setSelDim(+dimAttr);
      return;
    }
    if (mode === 'dia') {
      const c = nearestCircle(p);
      if (!c) return;
      commit({
        ...ed,
        manual: [...ed.manual, { id: seq.current++, view: c.view, kind: 'dia', a: c.c, b: [c.c[0] + c.r, c.c[1]], off: 0, a3: unrot(c.c3), w3: unrot(c.n3) }],
      });
      return;
    }
    const s = nearestSnap(p);
    if (!s) return;
    if (!first) {
      setFirst({ view: s.view, p: s.p, p3: s.p3 });
      return;
    }
    if (s.view !== first.view || (Math.abs(s.p[0] - first.p[0]) < 1e-6 && Math.abs(s.p[1] - first.p[1]) < 1e-6)) return;
    const v = views.find((x) => x.id === first.view)!;
    const dx = Math.abs(s.p[0] - first.p[0]),
      dy = Math.abs(s.p[1] - first.p[1]);
    const kind: Dim['kind'] = linKind === 'auto' ? (dx >= dy ? 'h' : 'v') : linKind;
    const cx = (v.min[0] + v.max[0]) / 2,
      cy = (v.min[1] + v.max[1]) / 2;
    const mx = (first.p[0] + s.p[0]) / 2,
      my = (first.p[1] + s.p[1]) / 2;
    const w = widths(format);
    const gap = w.text * 2.4;
    // put the dimension line on the outer side, away from the centre of the view
    let off = gap;
    if (kind === 'h') off = my <= cy ? gap : -gap;
    if (kind === 'v') off = mx >= cx ? -gap : gap;
    const bas = viewBasis(first.view, method, rinput.section);
    const w3: V3 | undefined = kind === 'h' ? bas.r : kind === 'v' ? bas.u : first.p3 && s.p3 ? [s.p3[0] - first.p3[0], s.p3[1] - first.p3[1], s.p3[2] - first.p3[2]] : undefined;
    commit({
      ...ed,
      manual: [...ed.manual, { id: seq.current++, view: first.view, kind, a: first.p, b: s.p, off, a3: first.p3 && unrot(first.p3), b3: s.p3 && unrot(s.p3), w3: w3 && unrot(w3) }],
    });
    setFirst(null);
  };

  const exportAs = async (kind: 'pdf' | 'dxf') => {
    if (!sheet || !shownViews) return;
    const clean = layoutSheet(shownViews, format, method, allDims, sheetMeta, null, ed.moves, { ...layoutOpts, selectedNote: null });
    const name = `${title.replace(/[\\/:*?"<>|]+/g, '_')}_${format === 'FREE' ? '1-1' : format}`;
    const bytes = kind === 'pdf' ? writePdf(clean, title) : writeDxf(clean);
    const path = await saveBytes(`${name}.${kind}`, bytes, kind === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'DXF', extensions: ['dxf'] });
    if (path !== null) onDone(path ? `Tavola salvata: ${path}` : 'Tavola scaricata');
  };

  // the sheet's graphics: built only when the sheet changes (not on every pointer move); the many plain
  // lines go into a few paths, one per line style, so the page stays light even with large drawings
  const primsJsx = useMemo(() => {
    if (!sheet) return null;
    const paths = new Map<string, { w: number; dash?: number[]; d: string[] }>();
    const out: JSX.Element[] = [];
    const f = (v: number) => v.toFixed(3);
    sheet.prims.forEach((p, i) => {
      const red = p.dim !== undefined && p.dim === selDim;
      const col = red ? '#d32f2f' : '#000';
      if (p.t === 'line' && p.dim === undefined) {
        const k = `${p.w}|${p.dash?.join(',') ?? ''}`;
        let g = paths.get(k);
        if (!g) paths.set(k, (g = { w: p.w, dash: p.dash, d: [] }));
        g.d.push(`M${f(p.a[0])} ${f(p.a[1])}L${f(p.b[0])} ${f(p.b[1])}`);
        return;
      }
      if (p.t === 'line') {
        // dimension lines: a wide invisible band makes them easy to grab
        out.push(
          <g key={i} data-dim={p.dim}>
            <line x1={p.a[0]} y1={p.a[1]} x2={p.b[0]} y2={p.b[1]} stroke="transparent" strokeWidth={2.4} />
            <line x1={p.a[0]} y1={p.a[1]} x2={p.b[0]} y2={p.b[1]} stroke={col} strokeWidth={Math.max(p.w, 0.12)} strokeLinecap="round" />
          </g>,
        );
        return;
      }
      if (p.t === 'fill') {
        out.push(<polygon key={i} data-dim={p.dim} points={p.pts.map((q) => q.join(',')).join(' ')} fill={col} />);
        return;
      }
      const isNote = p.note !== undefined;
      out.push(
        <text
          key={i}
          data-dim={p.dim}
          data-note={p.note}
          x={p.p[0]}
          y={p.p[1]}
          fontSize={p.h / 0.72}
          fontFamily="Helvetica, Arial, sans-serif"
          fontWeight={p.bold && !isNote ? 700 : 400}
          textAnchor={p.anchor}
          fill={isNote && p.note === selNote ? '#1565c0' : col}
          transform={p.angle ? `rotate(${-p.angle} ${p.p[0]} ${p.p[1]})` : undefined}
          className={p.dim !== undefined ? 'dim-text' : isNote ? 'note-text' : undefined}
          style={{ whiteSpace: 'pre' }}
        >
          {p.s}
        </text>,
      );
    });
    const lines = [...paths.entries()].map(([k, g]) => (
      <path key={`p${k}`} d={g.d.join('')} fill="none" stroke="#000" strokeWidth={Math.max(g.w, 0.12)} strokeDasharray={g.dash?.join(' ')} strokeLinecap="round" />
    ));
    return [...lines, ...out];
  }, [sheet, selDim, selNote]);

  const firstPaper = first && sheet ?sheet.snap.find((s) => s.view === first.view && s.p[0] === first.p[0] && s.p[1] === first.p[1])?.paper : null;
  const curNote = selNote !== null ? ed.notes.find((n) => n.id === selNote) : undefined;
  const noteEditBase = useRef<EditState | null>(null);
  const editNote = (patch: Partial<Note>) => {
    if (!curNote) return;
    if (!noteEditBase.current) {
      noteEditBase.current = ed;
      undoStack.current.push(ed);
      redoStack.current = [];
    }
    setEd({ ...ed, notes: ed.notes.map((n) => (n.id === curNote.id ? { ...n, ...patch } : n)) });
  };
  const isoIdx = ed.isoScale ? SCALE_CHOICES.findIndex((s) => Math.abs(s - ed.isoScale!) < 1e-9) : -1;
  const stepIso = (dir: 1 | -1) => {
    const cur = ed.isoScale ?? isoPlaced?.scale ?? sheet?.scale ?? 1;
    let i = isoIdx >= 0 ? isoIdx : SCALE_CHOICES.findIndex((s) => s <= cur + 1e-9);
    if (i < 0) i = SCALE_CHOICES.length - 1;
    // the list goes from big to small: "+" means a bigger picture
    const ni = Math.max(0, Math.min(SCALE_CHOICES.length - 1, i - dir));
    commit({ ...ed, isoScale: SCALE_CHOICES[ni] });
  };

  return (
    <div className="modal-back drawing-back" style={closed ? { display: 'none' } : undefined}>
      <div className="modal drawing" role="dialog" aria-label="Elabora proiezione">
        <div className="modal-head">
          <IconDrawing />
          <h2>Elabora proiezione — tavola 2D</h2>
          <div className="grow" />
          <div className="zoom-box" title="Zoom della tavola: 100 % = dimensione reale sullo schermo. Rotella per lo zoom, tasto centrale per spostarsi">
            <button className="icon-btn" onClick={() => zoomAt(1 / 1.25)} title="Riduci">
              −
            </button>
            <button className="zoom-val" onClick={() => setZoom(MM_PX / fitPx)} title="Dimensione reale (100 %)">
              {percent} %
            </button>
            <button className="icon-btn" onClick={() => zoomAt(1.25)} title="Ingrandisci">
              +
            </button>
            <button className="btn small ghost" onClick={() => setZoom(1)} title="Tutta la tavola nella finestra">
              Adatta
            </button>
          </div>
          <button className="icon-btn" onClick={onClose} title="Chiudi (o Esc due volte): la tavola resta pronta finché il modello è aperto">
            <IconClose />
          </button>
        </div>
        <div className="drawing-body">
          <aside className="drawing-side">
            <h3>Formato</h3>
            <div className="row">
              {(['A4', 'A4V', 'A3', 'A3V', 'FREE'] as Format[]).map((f) => (
                <button
                  key={f}
                  className={`chip${format === f ? ' on' : ''}`}
                  onClick={() => setFormat(f)}
                  title={f === 'FREE' ? 'Le viste ortogonali in vera grandezza (1:1) su un foglio grande quanto serve: comodo per il DXF. La visualizzazione si adatta alla finestra.' : undefined}
                >
                  {FORMAT_LABEL[f]}
                </button>
              ))}
            </div>
            <label className="check">
              <input type="checkbox" checked={showTitle} onChange={(e) => setShowTitle(e.target.checked)} />
              Cartiglio
            </label>
            <label className="check">
              <input type="checkbox" checked={showFrame} onChange={(e) => setShowFrame(e.target.checked)} />
              Squadratura (cornice e segni di centraggio)
            </label>
            <h3>Scala del disegno</h3>
            <div className="row">
              <select
                className="select"
                value={ed.scale === null ? 'auto' : String(ed.scale)}
                onChange={(e) => commit({ ...ed, scale: e.target.value === 'auto' ? null : +e.target.value })}
                title="Cambia solo la rappresentazione sulla tavola: le quote restano le misure reali e il modello 3D non cambia"
              >
                <option value="auto">Automatica{sheet ? ` (${scaleText(sheet.autoScale)})` : ''}</option>
                {SCALE_CHOICES.map((s) => (
                  <option key={s} value={String(s)}>
                    {scaleText(s)}
                  </option>
                ))}
              </select>
              {sel.iso && (
                <button className={`chip${selView === 'iso' ? ' on' : ''}`} onClick={() => setSelView(selView === 'iso' ? null : 'iso')} title="Seleziona l’assonometria per cambiarne la scala da sola">
                  Assonometria…
                </button>
              )}
            </div>
            {sheet && !sheet.fits && <p className="hint warn-text">Con questa scala le viste escono dall’area del foglio: scegli un formato più grande o una scala più piccola.</p>}
            <h3>Orientamento del pezzo</h3>
            <div className="row rot-row">
              <button className="chip" onClick={() => setPendRot(pendRot + 1)} title="Ruota di 90° in senso antiorario, come visto dall’alto">
                ↺ 90°
              </button>
              <button className="chip" onClick={() => setPendRot(pendRot - 1)} title="Ruota di 90° in senso orario, come visto dall’alto">
                ↻ 90°
              </button>
              <span className="rot-val">Vista dall’alto ruotata di {(((pendRot % 4) + 4) % 4) * 90}°</span>
            </div>
            <div className="row">
              <button className={`btn small${pendRot !== ed.rot ? ' primary' : ''}`} disabled={pendRot === ed.rot || busy} onClick={regenerate}>
                Rielabora proiezione
              </button>
              <button
                className="btn small"
                disabled={busy}
                onClick={() => setInput(viewer.drawingInput())}
                title="Rifà le viste dal modello 3D com’è adesso (parti nascoste, sezione, parti spostate); quote, note e posizioni restano"
              >
                Aggiorna dal modello
              </button>
            </div>
            {pendRot !== ed.rot && <p className="hint">Premi «Rielabora proiezione» per rigenerare le viste: le quote manuali vengono conservate.</p>}
            <h3>Metodo di proiezione</h3>
            <div className="row">
              <button className={`chip${method === 'eu' ? ' on' : ''}`} onClick={() => setMethod('eu')} title="Primo diedro (ISO-E)">
                Europeo
              </button>
              <button className={`chip${method === 'us' ? ' on' : ''}`} onClick={() => setMethod('us')} title="Terzo diedro (ISO-A)">
                Americano
              </button>
            </div>
            <h3>Viste</h3>
            {VIEW_LABELS(method).map(([id, short, label]) => (
              <label key={id} className={`check${id === 'section' && !hasSection ? ' disabled' : ''}`} title={id === 'section' && !hasSection ? 'Attiva prima una sezione nel visualizzatore, poi «Aggiorna dal modello»' : undefined}>
                <input type="checkbox" disabled={id === 'section' && !hasSection} checked={sel[id] && (id !== 'section' || hasSection)} onChange={(e) => setSel({ ...sel, [id]: e.target.checked })} />
                <b>{short}</b> {label}
              </label>
            ))}
            <label className="check">
              <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} />
              Linee nascoste (tratteggiate)
            </label>
            <label className="check">
              <input type="checkbox" checked={tangent} onChange={(e) => setTangent(e.target.checked)} />
              Spigoli tangenti (linea sottile)
            </label>
            <label className="check">
              <input type="checkbox" checked={centers} onChange={(e) => setCenters(e.target.checked)} />
              Centri e assi (linea mista)
            </label>
            <div className="row">
              <button className="btn small" disabled={!undoStack.current.length} onClick={undo} title="Annulla (Ctrl+Z)">
                <IconUndo size={14} /> Annulla
              </button>
              <button className="btn small" disabled={!redoStack.current.length} onClick={redo} title="Ripeti (Ctrl+Y)">
                <IconRedo size={14} /> Ripeti
              </button>
            </div>
            <h3>Quote e note</h3>
            <label className="check">
              <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
              Quotatura automatica (ingombri e diametri)
            </label>
            <div className="row">
              <button className={`chip${mode === 'select' ? ' on' : ''}`} onClick={() => (setMode('select'), setFirst(null))}>
                Seleziona
              </button>
              <button className={`chip${mode === 'lin' ? ' on' : ''}`} onClick={() => (setMode('lin'), setFirst(null))}>
                Quota lineare
              </button>
              <button className={`chip${mode === 'dia' ? ' on' : ''}`} onClick={() => (setMode('dia'), setFirst(null))}>
                Diametro
              </button>
              <button className={`chip${mode === 'note' ? ' on' : ''}`} onClick={() => (setMode('note'), setFirst(null), setSelNote(null))} title="Scrivi il testo, poi fai clic sulla tavola dove metterlo">
                Nota
              </button>
              <button
                className={`chip${mode === 'ord' ? ' on' : ''}`}
                onClick={() => (setMode('ord'), setFirst(null), setOrdZero(null), setOrdLast(null))}
                title="Quote continue da un punto zero, lungo X (orizzontale) o Y (verticale) della vista"
              >
                Quota continua
              </button>
            </div>
            {mode === 'ord' && (
              <div className="row">
                <button className={`chip small${ordAxis === 'h' ? ' on' : ''}`} onClick={() => setOrdAxis('h')}>
                  Asse X (orizz.)
                </button>
                <button className={`chip small${ordAxis === 'v' ? ' on' : ''}`} onClick={() => setOrdAxis('v')}>
                  Asse Y (vert.)
                </button>
                <button className={`chip small${ordKind === 'prog' ? ' on' : ''}`} onClick={() => setOrdKind('prog')} title="Ogni quota parte dallo zero: 0, 25, 40, 70…">
                  Progressiva da 0
                </button>
                <button className={`chip small${ordKind === 'chain' ? ' on' : ''}`} onClick={() => setOrdKind('chain')} title="Ogni quota parte dal punto precedente">
                  In serie
                </button>
                <button className="btn small" disabled={!ordZero} onClick={() => (setOrdZero(null), setOrdLast(null))}>
                  Nuovo zero
                </button>
              </div>
            )}
            {mode === 'lin' && (
              <div className="row">
                {(
                  [
                    ['auto', 'Auto'],
                    ['h', 'Orizz.'],
                    ['v', 'Vert.'],
                    ['al', 'Allineata'],
                  ] as [LinKind, string][]
                ).map(([k, l]) => (
                  <button key={k} className={`chip small${linKind === k ? ' on' : ''}`} onClick={() => setLinKind(k)}>
                    {l}
                  </button>
                ))}
              </div>
            )}
            {(mode === 'note' || curNote) && (
              <div className="note-box">
                <textarea
                  rows={3}
                  value={curNote ? curNote.s : noteText}
                  placeholder="Testo della nota"
                  onChange={(e) => (curNote ? editNote({ s: e.target.value }) : setNoteText(e.target.value))}
                  onBlur={() => (noteEditBase.current = null)}
                />
                <div className="row">
                  {(
                    [
                      ['small', 'Piccolo'],
                      ['text', 'Normale'],
                      ['big', 'Grande'],
                    ] as [Note['size'], string][]
                  ).map(([k, l]) => (
                    <button
                      key={k}
                      className={`chip small${(curNote ? curNote.size : noteSize) === k ? ' on' : ''}`}
                      onClick={() => {
                        if (curNote) {
                          commit({ ...ed, notes: ed.notes.map((n) => (n.id === curNote.id ? { ...n, size: k } : n)) });
                        }
                        setNoteSize(k);
                      }}
                    >
                      {l}
                    </button>
                  ))}
                  {curNote && (
                    <button className="btn small" onClick={() => removeNote(curNote.id)}>
                      Togli la nota
                    </button>
                  )}
                </div>
              </div>
            )}
            <p className="hint">
              {mode === 'lin'
                ? first
                  ? 'Ora fai clic sul secondo punto, nella stessa vista.'
                  : 'Fai clic su due spigoli o centri della stessa vista: i punti si agganciano da soli.'
                : mode === 'ord'
                  ? ordZero
                    ? `Fai clic sui punti successivi nella stessa vista: ogni quota ${ordKind === 'prog' ? 'parte dallo zero' : 'parte dal punto precedente'}. «Nuovo zero» o Esc per ricominciare.`
                    : 'Fai clic sul punto zero (spigolo o centro), poi sui punti da quotare.'
                  : mode === 'dia'
                  ? 'Fai clic su una circonferenza vista di fronte.'
                  : mode === 'note'
                    ? 'Scrivi il testo qui sopra (Invio per andare a capo), poi fai clic sulla tavola dove metterlo.'
                    : 'Esc torna a Seleziona; due volte Esc chiude il pannello, che resta pronto con tutto il lavoro finché il modello è aperto. Trascina la vista frontale per spostare il gruppo di viste; la vista dall’alto si sposta solo in verticale, quella laterale e la sezione solo in orizzontale, l’isometrica liberamente (clic per sceglierne la scala). Trascina una quota o una nota per spostarla; clic e Canc per cancellarla. Rotella: zoom; tasto centrale: sposta la vista.'}
            </p>
            {ed.manual.length > 0 && (
              <button className="btn small" onClick={() => (commit({ ...ed, manual: [] }), setSelDim(null))}>
                Cancella le quote manuali
              </button>
            )}
            {(ed.moves !== NO_MOVES || Object.keys(ed.overrides).length > 0) && (
              <button className="btn small" onClick={() => commit({ ...ed, moves: NO_MOVES, overrides: {} })}>
                Rimetti viste e quote al loro posto
              </button>
            )}
            {sheet && (
              <p className="hint">
                Scala del disegno: <b>{sheet.scaleText}</b> su {format === 'FREE' ? 'foglio libero' : FORMAT_LABEL[format]}. Il PDF viene stampato in questa scala; il DXF è sempre in scala 1:1 (millimetri reali).
                {meta.weight ? ` Peso nel cartiglio: ${meta.weight}.` : ''}
              </p>
            )}
            <div className="drawing-actions">
              <button className="btn primary" disabled={!sheet || busy} onClick={() => exportAs('pdf')}>
                Salva PDF
              </button>
              <button className="btn" disabled={!sheet || busy} onClick={() => exportAs('dxf')}>
                Salva DXF (1:1)
              </button>
            </div>
          </aside>
          <section
            ref={scrollRef}
            className={`drawing-sheet mode-${mode}${dragging ? ' dragging' : ''}${zoom > 1.001 ? ' zoomed' : ''}`}
            onPointerDown={onPointerDown}
            onPointerMove={onMove}
            onPointerUp={onPointerUp}
            onPointerCancel={onPointerUp}
            onClick={onClick}
            onAuxClick={(e) => e.preventDefault()}
          >
            {busy && <div className="drawing-busy">Calcolo le viste…</div>}
            {selView === 'iso' && isoPlaced && (
              <div className="iso-box" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
                <b>Assonometria</b>
                <span>scala</span>
                <button className="icon-btn" onClick={() => stepIso(-1)} title="Più piccola">
                  −
                </button>
                <span className="iso-val">{scaleText(isoPlaced.scale)}</span>
                <button className="icon-btn" onClick={() => stepIso(1)} title="Più grande">
                  +
                </button>
                <button className={`chip small${ed.isoScale === null ? ' on' : ''}`} onClick={() => commit({ ...ed, isoScale: null })} title="Scala scelta dal programma">
                  Auto
                </button>
                {sheet && Math.abs(isoPlaced.scale - sheet.scale) > 1e-9 && <span className="muted small">diversa dal disegno ({sheet.scaleText}): annotata vicino al nome</span>}
              </div>
            )}
            {sheet && (
              <div className="sheet-pad">
                <svg ref={svgRef} viewBox={`0 0 ${sheet.w} ${sheet.h}`} width={sheet.w * pxPerMm} height={sheet.h * pxPerMm}>
                  <rect x={0} y={0} width={sheet.w} height={sheet.h} fill="#fff" />
                  {primsJsx}
                  {selView === 'iso' && isoPlaced && (
                    <rect
                      x={isoPlaced.box.x0 - 2}
                      y={isoPlaced.box.y0 - 2}
                      width={isoPlaced.box.x1 - isoPlaced.box.x0 + 4}
                      height={isoPlaced.box.y1 - isoPlaced.box.y0 + 4}
                      fill="none"
                      stroke="#1976d2"
                      strokeWidth={0.35}
                      strokeDasharray="2 1.2"
                      pointerEvents="none"
                    />
                  )}
                  {firstPaper && <circle cx={firstPaper[0]} cy={firstPaper[1]} r={1.2} fill="#d32f2f" />}
                  {mode === 'ord' &&
                    ordZero &&
                    (() => {
                      const z = sheet.snap.find((s) => s.view === ordZero.view && s.p[0] === ordZero.p[0] && s.p[1] === ordZero.p[1])?.paper;
                      return z ? (
                        <g pointerEvents="none">
                          <circle cx={z[0]} cy={z[1]} r={1.6} fill="none" stroke="#2e7d32" strokeWidth={0.45} />
                          <text x={z[0] + 2} y={z[1] - 2} fontSize={3.2} fill="#2e7d32" fontFamily="Helvetica, Arial, sans-serif">
                            0
                          </text>
                        </g>
                      ) : null;
                    })()}
                  {hover && <circle cx={hover[0]} cy={hover[1]} r={1.6} fill="none" stroke="#1976d2" strokeWidth={0.35} />}
                </svg>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}

function dimKey(d: Dim) {
  return `${d.view}|${d.kind}|${d.a.map((v) => v.toFixed(3)).join(',')}|${d.b.map((v) => v.toFixed(3)).join(',')}`;
}
