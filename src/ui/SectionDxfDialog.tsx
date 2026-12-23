import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { zipSync } from 'fflate';
import { saveBytes } from '../platform';
import type { Viewer } from '../viewer/Viewer';
import { chainSegments, fitContour, nestingDepth, planeFor, planeFrom, sliceTriangles, writeContoursDxf, type Axis, type Contour, type DxfLayer, type Ent, type SlicePlane } from '../drawing/contours';
import { IconClose, IconSection } from './Icons';

type V3 = [number, number, number];
type Units = 'mm' | 'cm' | 'in';
type Face = { point: V3; normal: V3 };

const PLANES: { label: string; axis: Axis }[] = [
  { label: 'XY', axis: 'Z' },
  { label: 'XZ', axis: 'Y' },
  { label: 'YZ', axis: 'X' },
];
const UNIT_K: Record<Units, number> = { mm: 1, cm: 0.1, in: 1 / 25.4 };
const UNIT_LABEL: Record<Units, string> = { mm: 'mm', cm: 'cm', in: 'pollici' };
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const nf = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 3 });
const parse = (s: string) => (s.trim() === '' ? NaN : Number(s.replace(',', '.')));
const fmt = (n: number) => String(+n.toFixed(4)).replace('.', ',');

/** number field that keeps what is being typed (also with a comma) and reports only valid numbers */
function Num({ value, onChange, title }: { value: number; onChange: (n: number) => void; title?: string }) {
  const [txt, setTxt] = useState(fmt(value));
  useEffect(() => {
    if (parse(txt) !== value) setTxt(fmt(value));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);
  return (
    <input
      className="sdxf-num"
      type="text"
      inputMode="decimal"
      value={txt}
      title={title}
      onChange={(e) => {
        setTxt(e.target.value);
        const n = parse(e.target.value);
        if (Number.isFinite(n)) onChange(n);
      }}
      onBlur={() => setTxt(fmt(value))}
    />
  );
}

interface Cut {
  contours: Contour[];
  depth: number[];
  ents: Ent[][] | null; // fitted entities per contour (null: as cut)
  bbox: [number, number, number, number] | null;
}

function analyse(pos: Float32Array, plane: SlicePlane | null, tol: number, fit: boolean): Cut {
  const contours = plane ? chainSegments(sliceTriangles(pos, plane)) : [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const c of contours) for (const p of c.pts) {
    x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]);
    y0 = Math.min(y0, p[1]); y1 = Math.max(y1, p[1]);
  }
  return { contours, depth: nestingDepth(contours), ents: fit ? contours.map((c) => fitContour(c, tol)) : null, bbox: contours.length ? [x0, y0, x1, y1] : null };
}

/** CONTORNI: outlines, FORI: inner contours, APERTI: contours that do not close */
function layersOf(cut: Cut): DxfLayer[] {
  const defs = [
    { name: 'CONTORNI', color: 7, pick: (c: Contour, d: number) => c.closed && d % 2 === 0 },
    { name: 'FORI', color: 1, pick: (c: Contour, d: number) => c.closed && d % 2 === 1 },
    { name: 'APERTI', color: 2, pick: (c: Contour, _d: number) => !c.closed },
  ];
  return defs.map((l) => {
    const idx = cut.contours.map((_, i) => i).filter((i) => l.pick(cut.contours[i], cut.depth[i]));
    return cut.ents ? { name: l.name, color: l.color, ents: idx.flatMap((i) => cut.ents![i]) } : { name: l.name, color: l.color, polylines: idx.map((i) => cut.contours[i]) };
  });
}

function Preview({ cut }: { cut: Cut }) {
  if (!cut.bbox) return <div className="sdxf-prev empty">Il piano non taglia il modello</div>;
  const [x0, y0, x1, y1] = cut.bbox;
  const m = Math.max(x1 - x0, y1 - y0) * 0.06 || 1;
  const X = (x: number) => +(x - x0 + m).toFixed(4);
  const Y = (y: number) => +(y1 - y + m).toFixed(4);
  const green: string[] = [], blue: string[] = [], red: string[] = [];
  const poly = (c: Contour) => c.pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[0])} ${Y(p[1])}`).join('') + (c.closed ? 'Z' : '');
  cut.contours.forEach((c, i) => {
    if (!c.closed) return void red.push(poly(c));
    if (!cut.ents) return void green.push(poly(c));
    for (const e of cut.ents[i]) {
      if (e.type === 'line') green.push(`M${X(e.a[0])} ${Y(e.a[1])}L${X(e.b[0])} ${Y(e.b[1])}`);
      else if (e.type === 'circle') blue.push(`M${X(e.c[0] - e.r)} ${Y(e.c[1])}a${e.r} ${e.r} 0 1 0 ${2 * e.r} 0a${e.r} ${e.r} 0 1 0 ${-2 * e.r} 0`);
      else {
        const a0 = (e.start * Math.PI) / 180, a1 = (e.end * Math.PI) / 180;
        const span = (((e.end - e.start) % 360) + 360) % 360;
        // y is flipped for the screen, so a counter-clockwise arc is drawn with sweep 0
        blue.push(`M${X(e.c[0] + e.r * Math.cos(a0))} ${Y(e.c[1] + e.r * Math.sin(a0))}A${e.r} ${e.r} 0 ${span > 180 ? 1 : 0} 0 ${X(e.c[0] + e.r * Math.cos(a1))} ${Y(e.c[1] + e.r * Math.sin(a1))}`);
      }
    }
  });
  const path = (d: string[], color: string) => d.length > 0 && <path d={d.join('')} stroke={color} fill="none" strokeWidth={1.6} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />;
  return (
    <div className="sdxf-prev">
      <svg viewBox={`0 0 ${x1 - x0 + 2 * m} ${y1 - y0 + 2 * m}`} preserveAspectRatio="xMidYMid meet">
        {path(green, '#3ddc84')}
        {path(blue, '#4aa8ff')}
        {path(red, '#ff5a5a')}
      </svg>
    </div>
  );
}

interface Props {
  viewer: Viewer;
  title: string; // model file name without extension
  onClose: () => void;
  onDone: (msg: string) => void;
}

export function SectionDxfDialog({ viewer, title, onClose, onDone }: Props) {
  // the shown bodies in the file frame (mm), as one list of loose triangles
  const geo = useMemo(() => {
    const bodies = viewer.exportBodies(null, true, true);
    const pos = new Float32Array(bodies.reduce((n, b) => n + b.positions.length, 0));
    let o = 0;
    for (const b of bodies) {
      pos.set(b.positions, o);
      o += b.positions.length;
    }
    const lo: V3 = [Infinity, Infinity, Infinity], hi: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i++) {
      lo[i % 3] = Math.min(lo[i % 3], pos[i]);
      hi[i % 3] = Math.max(hi[i % 3], pos[i]);
    }
    if (!pos.length) lo.fill(0), hi.fill(0);
    const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i): V3 => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]]);
    return { pos, lo, hi, corners, diag: Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) };
  }, [viewer]);

  const [mode, setMode] = useState<'axis' | 'face'>('axis');
  const [axis, setAxis] = useState<Axis>('Z');
  const [face, setFace] = useState<Face | null>(null);
  const [count, setCount] = useState(1);
  const [first, setFirst] = useState((geo.lo[2] + geo.hi[2]) / 2);
  const [last, setLast] = useState((geo.lo[2] + geo.hi[2]) / 2);
  const [pv, setPv] = useState(0);
  const [fit, setFit] = useState(true);
  const [tol, setTol] = useState(() => +Math.max(0.005, 0.0005 * geo.diag).toFixed(3));
  const [units, setUnits] = useState<Units>('mm');
  const [picking, setPicking] = useState(false);
  const [pickMsg, setPickMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  /** where the plane can sit: coordinates along the axis, or the shift along the normal of the picked face */
  const rangeOf = (m: 'axis' | 'face', a: Axis, f: Face | null): [number, number] => {
    if (m === 'axis') return [geo.lo['XYZ'.indexOf(a)], geo.hi['XYZ'.indexOf(a)]];
    if (!f) return [0, 0];
    const d = geo.corners.map((c) => dot(f.normal, c) - dot(f.normal, f.point));
    return [Math.min(...d), Math.max(...d)];
  };
  const range = rangeOf(mode, axis, face);
  /** starting positions for a new axis or face: the middle (axis) or the face itself; spread when there are several sections */
  const start = (m: 'axis' | 'face', a: Axis, f: Face | null, n: number) => {
    const [lo, hi] = rangeOf(m, a, f);
    if (n > 1) return [lo + 0.1 * (hi - lo), hi - 0.1 * (hi - lo)];
    return m === 'axis' ? [(lo + hi) / 2, (lo + hi) / 2] : [0, 0];
  };
  const reset = (m: 'axis' | 'face', a: Axis, f: Face | null, n = count) => {
    const [s, e] = start(m, a, f, n);
    setMode(m);
    setAxis(a);
    setFace(f);
    setFirst(s);
    setLast(e);
    setPv(0);
  };
  const changeCount = (n: number) => {
    const c = Math.max(1, Math.min(200, Math.round(n)));
    setCount(c);
    setPv((p) => Math.min(p, c - 1));
    if (c > 1 && first === last) {
      const [s, e] = start(mode, axis, face, c);
      setFirst(s);
      setLast(e);
    }
  };

  const valueAt = (k: number) => (count > 1 ? first + ((last - first) * k) / (count - 1) : first);
  const planeAt = (x: number): SlicePlane | null => {
    if (mode === 'axis') return planeFor(axis, x);
    if (!face) return null;
    const n = face.normal;
    return planeFrom([face.point[0] + n[0] * x, face.point[1] + n[1] * x, face.point[2] + n[2] * x], n);
  };

  // wait for a click on a flat face of the 3D model
  useEffect(() => {
    if (!picking) return;
    viewer.setFacePicker((f) => {
      if (typeof f === 'string') return setPickMsg(f);
      setPickMsg(null);
      setPicking(false);
      reset('face', axis, f);
    });
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setPicking(false);
    window.addEventListener('keydown', esc);
    return () => {
      viewer.setFacePicker(null);
      window.removeEventListener('keydown', esc);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picking, viewer, count]);

  // the cutting plane shown in the 3D, for the section being previewed
  const pvValue = valueAt(Math.min(pv, count - 1));
  useEffect(() => {
    const p = planeAt(pvValue);
    if (!p) return viewer.setCutPlane(null);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const c of geo.corners) {
      const q: V3 = [c[0] - p.origin[0], c[1] - p.origin[1], c[2] - p.origin[2]];
      u0 = Math.min(u0, dot(q, p.u)); u1 = Math.max(u1, dot(q, p.u));
      v0 = Math.min(v0, dot(q, p.v)); v1 = Math.max(v1, dot(q, p.v));
    }
    const pad = 0.06 * (Math.max(u1 - u0, v1 - v0) || 1);
    viewer.setCutPlane({ origin: p.origin, u: p.u, v: p.v, rect: [u0 - pad, u1 + pad, v0 - pad, v1 + pad] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewer, geo, mode, axis, face, pvValue]);
  useEffect(() => () => viewer.setCutPlane(null), [viewer]);

  // preview (kept off the typing path: the cut of a big model takes a moment)
  const dValue = useDeferredValue(pvValue);
  const dTol = useDeferredValue(tol);
  const cut = useMemo(
    () => analyse(geo.pos, planeAt(dValue), dTol, fit),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [geo, mode, axis, face, dValue, dTol, fit],
  );
  const open = cut.contours.filter((c) => !c.closed).length;
  const holes = cut.contours.filter((c, i) => c.closed && cut.depth[i] % 2 === 1).length;
  const outlines = cut.contours.filter((c, i) => c.closed && cut.depth[i] % 2 === 0).length;
  const k = UNIT_K[units];
  const size = cut.bbox ? `${nf.format((cut.bbox[2] - cut.bbox[0]) * k)} × ${nf.format((cut.bbox[3] - cut.bbox[1]) * k)} ${UNIT_LABEL[units]}` : '—';

  const tag = mode === 'axis' ? axis : 'F';
  const name = title.replace(/[\\/:*?"<>|]+/g, '_');
  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      await new Promise((r) => setTimeout(r, 30));
      const files: Record<string, Uint8Array> = {};
      for (let i = 0; i < count; i++) {
        const x = valueAt(i);
        const c = analyse(geo.pos, planeAt(x), tol, fit);
        if (c.contours.length) files[`${name}_${tag}${x.toFixed(2)}.dxf`] = new TextEncoder().encode(writeContoursDxf(layersOf(c), units));
      }
      const names = Object.keys(files);
      if (!names.length) throw new Error('Il piano non taglia il modello: non c’è niente da salvare.');
      const path = count === 1 ? await saveBytes(names[0], files[names[0]], { name: 'DXF', extensions: ['dxf'] }) : await saveBytes(`${name}_sezioni.zip`, zipSync(files), { name: 'ZIP', extensions: ['zip'] });
      if (path === null) return setBusy(false);
      const skipped = count - names.length;
      onDone(`${path ? `Salvato: ${path}` : 'Sezione scaricata'}${skipped ? ` (${skipped} sezioni vuote saltate)` : ''}`);
      onClose();
    } catch (e) {
      setErr(String((e as Error).message || e));
      setBusy(false);
    }
  };

  const [lo, hi] = range;
  const posLabel = mode === 'axis' ? `Posizione ${axis} (mm)` : 'Spostamento (mm)';
  return (
    <div className="modal-back sdxf-back">
      <div className="modal small sdxf" role="dialog" aria-label="Sezione DXF">
        <div className="modal-head">
          <IconSection />
          <h2>Sezione DXF</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        <div className="modal-body export">
          <h3>Piano di taglio</h3>
          <div className="row">
            {PLANES.map((p) => (
              <button key={p.label} className={`chip${mode === 'axis' && axis === p.axis ? ' on' : ''}`} onClick={() => reset('axis', p.axis, null)} title={`Piano ${p.label}, perpendicolare a ${p.axis}`}>
                {p.label}
              </button>
            ))}
            <button className={`chip${mode === 'face' ? ' on' : ''}`} onClick={() => (face ? reset('face', axis, face) : setPicking(true))} title="Il piano di una faccia piana del modello">
              Da faccia
            </button>
            {mode === 'face' && (
              <button className={`chip${picking ? ' on' : ''}`} onClick={() => setPicking(!picking)}>
                {picking ? 'Annulla scelta' : 'Cambia faccia'}
              </button>
            )}
          </div>
          {picking && <div className="hint">Clicca una faccia piana del modello nel 3D (Esc per annullare).{pickMsg ? ` ${pickMsg}.` : ''}</div>}
          {mode === 'face' && !face && !picking && <div className="hint warn-text">Nessuna faccia scelta.</div>}
          {(mode === 'axis' || face) && (
            <>
              {count === 1 ? (
                <>
                  <div className="sdxf-row">
                    <label>{posLabel}</label>
                    <Num value={first} onChange={setFirst} />
                  </div>
                  <input className="sdxf-slider" type="range" min={lo} max={hi} step={(hi - lo) / 1000 || 1} value={Math.min(hi, Math.max(lo, first))} onChange={(e) => setFirst(+e.target.value)} disabled={hi <= lo} />
                </>
              ) : (
                <>
                  <div className="sdxf-row">
                    <label>Prima ({mode === 'axis' ? 'mm' : 'spostamento'})</label>
                    <Num value={first} onChange={setFirst} />
                  </div>
                  <div className="sdxf-row">
                    <label>Ultima</label>
                    <Num value={last} onChange={setLast} />
                  </div>
                </>
              )}
              <div className="sdxf-row">
                <label>Numero di sezioni</label>
                <Num value={count} onChange={changeCount} title="Con più sezioni (equidistanti) si salva un file ZIP con un DXF per ciascuna" />
              </div>
              {count > 1 && (
                <div className="sdxf-row">
                  <label>
                    Anteprima {Math.min(pv, count - 1) + 1}/{count}
                  </label>
                  <input className="sdxf-slider" type="range" min={0} max={count - 1} step={1} value={Math.min(pv, count - 1)} onChange={(e) => setPv(+e.target.value)} />
                </div>
              )}
            </>
          )}
          <h3>Uscita</h3>
          <div className="row">
            <button className={`chip${fit ? ' on' : ''}`} onClick={() => setFit(true)} title="Linee, archi e cerchi veri al posto delle spezzate">
              Adattata (linee, archi, cerchi)
            </button>
            <button className={`chip${!fit ? ' on' : ''}`} onClick={() => setFit(false)} title="Polilinee che seguono i triangoli del modello">
              Come tagliata (polilinee)
            </button>
          </div>
          {fit && (
            <div className="sdxf-row">
              <label>Tolleranza (mm)</label>
              <Num value={tol} onChange={(n) => n > 0 && setTol(n)} title="Quanto può scostarsi una linea o un arco dal contorno tagliato" />
            </div>
          )}
          <div className="row" style={{ marginTop: 8 }}>
            <span className="muted small">Unità</span>
            {(['mm', 'cm', 'in'] as Units[]).map((u) => (
              <button key={u} className={`chip${units === u ? ' on' : ''}`} onClick={() => setUnits(u)}>
                {UNIT_LABEL[u]}
              </button>
            ))}
          </div>
          <h3>Anteprima</h3>
          <Preview cut={cut} />
          <div className="hint">
            {cut.bbox ? `${size} · ${nf.format(outlines)} ${outlines === 1 ? 'contorno' : 'contorni'}, ${nf.format(holes)} ${holes === 1 ? 'foro' : 'fori'}` : 'Nessun contorno su questo piano.'}
            {fit && cut.bbox ? ' · verde: linee, blu: archi e cerchi' : ''}
          </div>
          {open > 0 && (
            <div className="hint warn-text">
              {open} {open === 1 ? 'contorno aperto' : 'contorni aperti'}: il modello non è chiuso (in rosso, layer APERTI).
            </div>
          )}
          {err && <div className="msg err">{err}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            Chiudi
          </button>
          <button className="btn primary" onClick={save} disabled={busy || geo.pos.length === 0 || (mode === 'face' && !face)}>
            {busy ? 'Salvo…' : count > 1 ? `Salva ${count} sezioni (ZIP)…` : 'Salva DXF…'}
          </button>
        </div>
      </div>
    </div>
  );
}
