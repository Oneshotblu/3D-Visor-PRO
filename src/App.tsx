import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type JSX } from 'react';
import * as THREE from 'three';
import { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  Viewer,
  fmtLen,
  type Axis,
  type DisplayMode,
  type MeasureInfo,
  type MeasurePick,
  type MoveMode,
  type ModelStats,
  type ViewName,
  type ProjectViewState,
  type LightLevel,
  type OrdinateInfo,
  type OrientInfo,
  type Plane,
} from './viewer/Viewer';
import { PLANES } from './viewer/orient';
import { UsageMeters, GraphicsSettings, AuditDialog } from './ui/SystemUI';
import { loadModel, FORMATS, isSupported, type LoadedModel, type SourceFile } from './loaders';
import { extOf, baseName } from './loaders/common';
import { collectBom, treeRows, writeXlsx } from './bom';
import { DEMOS } from './demos';
import { APP_VERSION } from './version';
import { ModelTree, treeKids, initialExpanded, visibleRows } from './ui/ModelTree';
import { MaterialPicker } from './ui/MaterialPicker';
import type { DrawingSaved } from './drawing/DrawingDialog';
import { checkForUpdate, REPO_URL, type UpdateState } from './update';
import * as I from './ui/Icons';
import {
  isDesktop,
  appInfo,
  startupFiles,
  sourceFromPath,
  sourceFromFiles,
  pickFiles,
  saveScreenshot,
  shotDir,
  onDesktopDrop,
  setTitle,
  recentFiles,
  addRecent,
  removeRecent,
  revealInFolder,
  thumbSave,
  thumbLoad,
  saveBytes,
  sysAudit,
  gfxGet,
  gfxSet,
  ninjasightFind,
  ninjasightSend,
  ninjasightPick,
  openUrl,
  NINJASIGHT_URL,
  type AppInfo,
  type SysAudit,
} from './platform';

const DrawingDialog = lazy(() => import('./drawing/DrawingDialog').then((m) => ({ default: m.DrawingDialog })));
const ExportDialog = lazy(() => import('./ui/ExportDialog').then((m) => ({ default: m.ExportDialog })));
const SectionDxfDialog = lazy(() => import('./ui/SectionDxfDialog').then((m) => ({ default: m.SectionDxfDialog })));
const AssocDialog = lazy(() => import('./ui/AssocDialog').then((m) => ({ default: m.AssocDialog })));
const UpdateDialog = lazy(() => import('./ui/UpdateDialog').then((m) => ({ default: m.UpdateDialog })));

/** models above this many triangles are opened only after a confirmation */
const BIG_MODEL = 500_000;
/** tree panel width: default and limits while dragging its edge */
const TREE_WIDTH = 270;
const TREE_MIN = 180;
const TREE_MAX = 600;

function countTriangles(root: THREE.Object3D) {
  let n = 0;
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.geometry) return;
    const g = m.geometry;
    n += Math.floor((g.index ? g.index.count : (g.getAttribute('position')?.count ?? 0)) / 3);
  });
  return n;
}

/** what a project file (.3dvp) holds next to the model */
interface ProjectFile {
  app: '3D Visor PRO';
  version: string;
  saved: string;
  model: { name: string; demo?: string; files: string[]; pruned?: { upAxis: 'y' | 'z' } };
  view: ProjectViewState;
  drawing: DrawingSaved | null;
}

/** the files a model was read from, kept to save them inside a project */
interface ModelSource {
  name: string;
  data: Uint8Array | null;
  related: Map<string, Uint8Array>;
  demo?: string;
  pruned?: { upAxis: 'y' | 'z' }; // a reduced copy (GLB in millimetres) made for a drawing
}

interface FileInfo {
  name: string;
  path?: string;
  size?: number;
}

const nf = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 2 });
const PART_COLORS = ['#d9d9d9', '#3a3a3a', '#c0392b', '#e67e22', '#f1c40f', '#27ae60', '#2e86de', '#8e44ad'];
const nf0 = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 0 });

function fmtBytes(b?: number) {
  if (b === undefined) return '—';
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${nf.format(b / 1024)} KB`;
  return `${nf.format(b / 1024 / 1024)} MB`;
}

const VIEWS: { id: ViewName; label: string; key: string }[] = [
  { id: 'iso', label: 'Isometrica', key: '0' },
  { id: 'front', label: 'Fronte', key: '1' },
  { id: 'back', label: 'Retro', key: '2' },
  { id: 'right', label: 'Destra', key: '3' },
  { id: 'left', label: 'Sinistra', key: '4' },
  { id: 'top', label: 'Alto', key: '5' },
  { id: 'bottom', label: 'Basso', key: '6' },
];

const MODES: { id: DisplayMode; label: string; Icon: (p: { size?: number }) => JSX.Element }[] = [
  { id: 'shaded', label: 'Ombreggiato', Icon: I.IconShaded },
  { id: 'edges', label: 'Ombreggiato con spigoli', Icon: I.IconEdges },
  { id: 'wire', label: 'Fil di ferro', Icon: I.IconWire },
  { id: 'xray', label: 'Trasparente', Icon: I.IconXray },
];

export default function App() {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const colorEditing = useRef(false);
  const [colorKey, setColorKey] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [model, setModel] = useState<LoadedModel | null>(null);
  const [file, setFile] = useState<FileInfo | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<DisplayMode>('edges');
  const [ortho, setOrtho] = useState(false);
  const [grid, setGrid] = useState(true);
  const [section, setSection] = useState<{ on: boolean; axis: Axis; pos: number; flip: boolean; solid: boolean; hatch: boolean }>(() => ({
    on: false,
    axis: 'x',
    pos: 0.5,
    flip: false,
    solid: localStorage.getItem('visore3d.sectionSolid') !== '0',
    hatch: localStorage.getItem('visore3d.sectionHatch') !== '0',
  }));
  const [explode, setExplode] = useState<{ on: boolean; f: number }>({ on: false, f: 0 });
  const [measuring, setMeasuring] = useState(false);
  const [measure, setMeasure] = useState<MeasureInfo | null>(null);
  const [activeMeasure, setActiveMeasureState] = useState<number | null>(null);
  const [browse, setBrowse] = useState(false);
  const [ruler, setRuler] = useState(false);
  const [drawing, setDrawing] = useState(false); // drawing panel shown
  // the drawing stays ready (hidden) after it is closed, until the model is closed
  const [drawingMounted, setDrawingMounted] = useState(false);
  const [drawingInit, setDrawingInit] = useState<DrawingSaved | null>(null);
  const [drawingKey, setDrawingKey] = useState(0);
  const drawingState = useRef<DrawingSaved | null>(null);
  const onDrawingState = useCallback((s: DrawingSaved) => (drawingState.current = s), []);
  const sourceRef = useRef<ModelSource | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [focusMode, setFocusMode] = useState<'none' | 'hide' | 'ghost'>('none');
  const [recentThumbs, setRecentThumbs] = useState<Record<string, string>>({});
  // performance and graphics
  const [lightLevel, setLightLevel] = useState<LightLevel>(() => Math.max(0, Math.min(3, Number(localStorage.getItem('visore3d.lightLevel') ?? 1))) as LightLevel);
  const [renderScale, setRenderScale] = useState(() => Number(localStorage.getItem('visore3d.renderScale') ?? 1) || 1);
  const [audit, setAudit] = useState<SysAudit | null>(null);
  const [gpuInfo, setGpuInfo] = useState<{ renderer: string; software: boolean } | null>(null);
  const [showAudit, setShowAudit] = useState(false);
  const [bigModel, setBigModel] = useState<{ name: string; tris: number; resolve: (ok: boolean) => void } | null>(null);
  const [askPrune, setAskPrune] = useState<{ shown: number; total: number; shownParts: number; totalParts: number } | null>(null);
  const [pruneBusy, setPruneBusy] = useState(false);
  const pendingDrawing = useRef(false);
  const [ninjaMissing, setNinjaMissing] = useState(false);
  // continuous dimensions in the 3D view
  const [ord, setOrd] = useState<{ on: boolean; axis: Axis; kind: 'prog' | 'chain' }>({ on: false, axis: 'x', kind: 'prog' });
  const [ordInfo, setOrdInfo] = useState<OrdinateInfo | null>(null);
  const [confirmReplace, setConfirmReplace] = useState<{ name: string; go: () => void } | null>(null);
  const modelRef = useRef<LoadedModel | null>(null);
  modelRef.current = model;
  useEffect(() => viewerRef.current?.setRuler(ruler), [ruler, model, explode.f]);
  const [measureMode, setMeasureMode] = useState<MeasurePick>('auto');
  const [showAxes, setShowAxes] = useState(false);
  const [hist, setHist] = useState({ undo: false, redo: false });
  const [exporting, setExporting] = useState(false);
  const [sectionDxf, setSectionDxf] = useState(false);
  const [showLooks, setShowLooks] = useState(() => localStorage.getItem('visore3d.materialLooks') === '1');
  useEffect(() => {
    localStorage.setItem('visore3d.materialLooks', showLooks ? '1' : '0');
    viewerRef.current?.setShowMaterialLooks(showLooks);
  }, [showLooks, model]);
  const [update, setUpdate] = useState<UpdateState>({ status: 'idle' });
  const [showUpdate, setShowUpdate] = useState(false);
  const runUpdateCheck = useCallback(async () => {
    setUpdate((u) => ({ ...u, status: 'checking' }));
    setUpdate(await checkForUpdate());
  }, []);
  useEffect(() => {
    // check once at start, quietly
    const t = setTimeout(runUpdateCheck, 1500);
    return () => clearTimeout(t);
  }, [runUpdateCheck]);
  const [moving, setMoving] = useState(false);
  const [moveConsent, setMoveConsent] = useState(false);
  const [askMove, setAskMove] = useState(false);
  const [moveTarget, setMoveTarget] = useState<THREE.Object3D | null>(null);
  const [moveOpts, setMoveOpts] = useState<{ mode: MoveMode; space: 'local' | 'world'; snap: 0 | 1 | 2 }>({ mode: 'translate', space: 'world', snap: 0 });
  const [movedCount, setMovedCount] = useState(0);
  // Orienta: faces of the solid brought onto the planes XY, XZ, YZ
  const [orienting, setOrienting] = useState(false);
  const [orientOpts, setOrientOpts] = useState<{ plane: Plane; flip: boolean }>({ plane: 'XY', flip: false });
  const [orientInfo, setOrientInfo] = useState<OrientInfo | null>(null);
  const [orientKey, setOrientKey] = useState(0);
  const orientRev = useRef(0);
  const [selected, setSelected] = useState<THREE.Object3D | null>(null);
  const [treeVersion, setTreeVersion] = useState(0);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [selStats, setSelStats] = useState<ModelStats | null>(null);
  const [showLeft, setShowLeft] = useState(true);
  const [showRight, setShowRight] = useState(true);
  // width of the tree panel, dragged from its right edge and remembered
  const [treeWidth, setTreeWidth] = useState(() => {
    const w = Number(localStorage.getItem('visore3d.treeWidth'));
    return w >= TREE_MIN && w <= TREE_MAX ? w : TREE_WIDTH;
  });
  const treeDrag = useRef<{ x: number; w: number } | null>(null);
  useEffect(() => localStorage.setItem('visore3d.treeWidth', String(Math.round(treeWidth))), [treeWidth]);
  const [askBom, setAskBom] = useState<{ hidden: number } | null>(null);
  const [assoc, setAssoc] = useState<{ open: boolean; first: boolean }>({ open: false, first: false });
  const [about, setAbout] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => (isDesktop ? recentFiles() : []));
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [viewMenu, setViewMenu] = useState(false);
  const [light, setLight] = useState(() => localStorage.getItem('visore3d.theme') === 'light');
  const [bg, setBg] = useState<{ color: string | null; gradient: boolean }>(() => {
    try {
      return { color: null, gradient: true, ...JSON.parse(localStorage.getItem('visore3d.bg') || '{}') };
    } catch {
      return { color: null, gradient: true };
    }
  });
  useEffect(() => {
    localStorage.setItem('visore3d.bg', JSON.stringify(bg));
    const st = document.documentElement.style;
    if (!bg.color) {
      st.removeProperty('--stage-top');
      st.removeProperty('--stage-bottom');
      return;
    }
    const c = bg.color.replace('#', '');
    const rgb = [0, 2, 4].map((i) => parseInt(c.slice(i, i + 2), 16));
    const lum = (rgb[0] * 0.3 + rgb[1] * 0.59 + rgb[2] * 0.11) / 255;
    // gentle gradient: lighter at the top on dark colours, darker at the bottom on light ones
    const shift = (k: number) => '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(255, k > 0 ? v + (255 - v) * k : v * (1 + k)))).toString(16).padStart(2, '0')).join('');
    st.setProperty('--stage-top', bg.gradient ? (lum < 0.5 ? shift(0.16) : bg.color) : bg.color);
    st.setProperty('--stage-bottom', bg.gradient ? (lum < 0.5 ? bg.color : shift(-0.14)) : bg.color);
  }, [bg]);
  const [toast, setToast] = useState<string | null>(null);

  // ---------- viewer setup ----------
  useEffect(() => {
    const v = new Viewer(hostRef.current!);
    viewerRef.current = v;
    v.onSelect = (o) => {
      v.setSelectionColor('normal');
      setBrowse(false);
      setSelected(o);
    };
    v.onActiveMeasure = (id) => setActiveMeasureState(id);
    v.onMeasure = (m) => setMeasure(m);
    v.onMoveTarget = (o) => setMoveTarget(o);
    v.onMoved = () => setMovedCount(v.movedParts().length);
    v.onHistory = (undo, redo) => {
      setHist({ undo, redo });
      setTreeVersion((x) => x + 1);
    };
    v.onOrdinate = (i) => setOrdInfo(i);
    v.onOrient = (i) => {
      setOrientInfo(i);
      // after a face the next free plane is suggested
      if (i.ok && i.next && i.used.length) setOrientOpts((o) => ({ ...o, plane: i.next! }));
      // the model moved as a whole: its sizes (and the selection's) are read again
      if (i.rev !== orientRev.current) {
        orientRev.current = i.rev;
        setStats(v.stats());
        setOrientKey((k) => k + 1);
      }
    };
    v.setMode('edges');
    try {
      setGpuInfo(v.gpuInfo());
    } catch {
      /* no WebGL details */
    }
    return () => v.dispose();
  }, []);

  // lighting level and drawing resolution (remembered)
  useEffect(() => {
    localStorage.setItem('visore3d.lightLevel', String(lightLevel));
    viewerRef.current?.setLighting(lightLevel);
  }, [lightLevel]);
  useEffect(() => {
    localStorage.setItem('visore3d.renderScale', String(renderScale));
    viewerRef.current?.setRenderScale(renderScale);
  }, [renderScale]);
  useEffect(() => viewerRef.current?.setOrdinate(ord.on, ord.axis, ord.kind), [ord]);

  useEffect(() => {
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    localStorage.setItem('visore3d.theme', light ? 'light' : 'dark');
  }, [light]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), Math.max(2600, toast.length * 60));
    return () => clearTimeout(t);
  }, [toast]);

  // ---------- loading ----------
  const showModel = useCallback((m: LoadedModel, f: FileInfo) => {
    const v = viewerRef.current!;
    setSectionDxf(false);
    setSection((s) => ({ ...s, on: false, axis: 'x', pos: 0.5, flip: false }));
    v.setSection(false, 'x', 0.5, false);
    setExplode({ on: false, f: 0 });
    setMeasuring(false);
    v.setMeasuring(false);
    setMoving(false);
    v.setMoving(false);
    setOrienting(false);
    v.setOrienting(false);
    setOrientInfo(null);
    setOrientOpts((o) => ({ ...o, plane: 'XY' }));
    setMoveConsent(false);
    setMovedCount(0);
    v.setModel(m.root, m.upAxis);
    v.setMode(mode);
    v.setGrid(grid);
    setModel((old) => {
      if (old?.preview) URL.revokeObjectURL(old.preview);
      return m;
    });
    setFile(f);
    setSelected(null);
    setSelStats(null);
    setStats(null);
    setTreeVersion((x) => x + 1);
    setExpanded(initialExpanded(m.root));
    setFocusMode('none');
    setOrd((o) => ({ ...o, on: false }));
    setOrdInfo(null);
    // a new model starts without a drawing
    setDrawing(false);
    setDrawingMounted(false);
    setDrawingInit(null);
    drawingState.current = null;
    setDrawingKey((k) => k + 1);
    setTimeout(() => setStats(v.stats()), 30);
    setTitle(`${f.name} – 3D Visor PRO ${APP_VERSION}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, grid]);

  /** picture of the model just opened: recent files list and Explorer thumbnails */
  const rememberPicture = useCallback((path: string) => {
    if (!isDesktop) return;
    setTimeout(() => {
      const t = viewerRef.current?.thumbnail(256);
      if (!t) return;
      setRecentThumbs((r) => ({ ...r, [path]: t.url }));
      thumbSave(path, t.png, t.px).catch((e) => console.warn('miniatura', e));
    }, 700);
  }, []);

  /** very heavy models (more than 500 000 triangles) are shown only after asking */
  const okToShow = useCallback(async (name: string, m: LoadedModel) => {
    const tris = countTriangles(m.root);
    if (tris <= BIG_MODEL) return true;
    setLoading(null);
    return new Promise<boolean>((resolve) => setBigModel({ name, tris, resolve }));
  }, []);

  /** a project file: the model inside it, then measures, materials, colours and the drawing */
  const openProject = useCallback(
    async (src: SourceFile) => {
      const files = unzipSync(src.data);
      const meta = JSON.parse(strFromU8(files['progetto.json'])) as ProjectFile;
      const related = new Map<string, Uint8Array>();
      for (const [k, v] of Object.entries(files)) if (k.startsWith('modello/') && k !== `modello/${meta.model.name}`) related.set(k.slice(8).toLowerCase(), v);
      let m: LoadedModel;
      if (meta.model.pruned) {
        // reduced copy made for a drawing: a GLB in millimetres, with names, materials and colours in it
        const data = files[`modello/${meta.model.name}`];
        if (!data) throw new Error('il progetto non contiene il modello');
        const gltf = await new GLTFLoader().parseAsync(data.slice().buffer as ArrayBuffer, '');
        const root = gltf.scene.children.length === 1 ? gltf.scene.children[0] : gltf.scene;
        root.removeFromParent();
        if (!root.userData.kind) root.userData.kind = 'assembly';
        m = { root, format: 'Progetto 3D Visor PRO (solo le parti visibili)', units: 'mm', upAxis: meta.model.pruned.upAxis, meta: {}, warnings: [] };
        sourceRef.current = { name: meta.model.name, data, related: new Map(), pruned: meta.model.pruned };
      } else if (meta.model.demo) {
        const d = DEMOS.find((x) => x.id === meta.model.demo);
        if (!d) throw new Error('esempio non trovato');
        m = d.make();
        sourceRef.current = { name: d.title, data: null, related: new Map(), demo: d.id };
      } else {
        const data = files[`modello/${meta.model.name}`];
        if (!data) throw new Error('il progetto non contiene il modello');
        const inner: SourceFile = {
          name: meta.model.name,
          data,
          readRelated: async (wanted) => {
            const b = baseName(wanted).toLowerCase();
            const hit = related.get(b);
            if (hit) return { name: baseName(wanted), data: hit };
            return src.readRelated ? src.readRelated(wanted) : null;
          },
        };
        m = await loadModel(inner, (t) => setLoading(t));
        sourceRef.current = { name: meta.model.name, data, related: new Map([...related].map(([k, v]) => [k, v])) };
      }
      if (!(await okToShow(src.name, m))) return;
      showModel(m, { name: src.name, path: src.path, size: src.data.length });
      // the saved state goes on top of the freshly opened model
      setTimeout(() => {
        viewerRef.current?.importState(meta.view);
        setTreeVersion((x) => x + 1);
        setStats(viewerRef.current?.stats() ?? null);
        if (meta.drawing) {
          drawingState.current = meta.drawing;
          setDrawingInit(meta.drawing);
          setDrawingMounted(true); // ready, but closed: «Elabora proiezione» opens it as it was
        }
        // reduced copy just saved for a drawing: carry on with the drawing
        if (pendingDrawing.current) {
          pendingDrawing.current = false;
          setDrawingMounted(true);
          setDrawing(true);
        }
      }, 60);
    },
    [showModel, okToShow],
  );

  const loadSource = useCallback(
    async (src: SourceFile) => {
      setError(null);
      setLoading(`Apro ${src.name}…`);
      try {
        await new Promise((r) => setTimeout(r, 16));
        if (extOf(src.name) === '3dvp') {
          await openProject(src);
        } else {
          // remember every file read, so a project can carry them
          const related = new Map<string, Uint8Array>();
          const tracked: SourceFile = {
            ...src,
            readRelated: src.readRelated
              ? async (wanted) => {
                  const r = await src.readRelated!(wanted);
                  if (r) related.set(r.name.toLowerCase(), r.data);
                  return r;
                }
              : undefined,
          };
          const m = await loadModel(tracked, (t) => setLoading(t));
          if (!(await okToShow(src.name, m))) return;
          sourceRef.current = { name: src.name, data: src.data, related };
          showModel(m, { name: src.name, path: src.path, size: src.data.length });
        }
        if (src.path) {
          addRecent(src.path);
          setRecent(recentFiles());
          rememberPicture(src.path);
        }
      } catch (e) {
        console.error(e);
        setError(`Impossibile aprire «${src.name}»: ${(e as Error).message || e}`);
      } finally {
        setLoading(null);
      }
    },
    [showModel, openProject, rememberPicture, okToShow],
  );

  /** save model + measures + materials + drawing in one .3dvp file */
  const saveProject = async (): Promise<string | null> => {
    const v = viewerRef.current;
    const src = sourceRef.current;
    if (!v || !src || !file) return null;
    const meta: ProjectFile = {
      app: '3D Visor PRO',
      version: APP_VERSION,
      saved: new Date().toISOString(),
      model: { name: src.name, demo: src.demo, files: [...src.related.keys()], pruned: src.pruned },
      view: v.exportState(),
      drawing: drawingState.current,
    };
    const entries: Record<string, Uint8Array> = { 'progetto.json': strToU8(JSON.stringify(meta)) };
    if (src.data) entries[`modello/${src.name}`] = src.data;
    for (const [k, d] of src.related) entries[`modello/${k}`] = d;
    const t = v.thumbnail(256);
    if (t) entries['anteprima.png'] = t.png;
    const bytes = zipSync(entries, { level: 6 });
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
    const path = await saveBytes(`${base}.3dvp`, bytes, { name: 'Progetto 3D Visor PRO', extensions: ['3dvp'] });
    if (path) {
      addRecent(path);
      setRecent(recentFiles());
      if (t) {
        setRecentThumbs((r) => ({ ...r, [path]: t.url }));
        thumbSave(path, t.png, t.px).catch(() => {});
      }
    }
    return path;
  };

  /** «Elabora proiezione»: with some parts hidden or see-through, only the parts on show are drawn;
   *  first propose a lighter copy with only those parts (the original file is never changed) */
  const openDrawing = () => {
    if (drawingMounted) {
      setDrawing(true);
      return;
    }
    const f = viewerRef.current?.focusInfo();
    if (f && f.shown > 0 && f.shown < f.total) {
      setAskPrune(f);
      return;
    }
    setDrawingMounted(true);
    setDrawing(true);
  };

  const savePrunedAndContinue = async () => {
    const v = viewerRef.current;
    if (!v || !file || !model) return;
    setPruneBusy(true);
    try {
      const pc = v.prunedCopy();
      if (!pc) throw new Error('nessuna parte visibile');
      const glb = (await new GLTFExporter().parseAsync(pc.root, { binary: true })) as ArrayBuffer;
      const base = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
      const upAxis = sourceRef.current?.pruned?.upAxis ?? model.upAxis;
      const meta: ProjectFile = {
        app: '3D Visor PRO',
        version: APP_VERSION,
        saved: new Date().toISOString(),
        model: { name: `${base}.glb`, files: [], pruned: { upAxis } },
        view: pc.state,
        drawing: null,
      };
      const entries: Record<string, Uint8Array> = { 'progetto.json': strToU8(JSON.stringify(meta)), [`modello/${base}.glb`]: new Uint8Array(glb) };
      const t = v.thumbnail(256);
      if (t) entries['anteprima.png'] = t.png;
      const path = await saveBytes(`${base} - parti visibili.3dvp`, zipSync(entries, { level: 6 }), { name: 'Progetto 3D Visor PRO', extensions: ['3dvp'] });
      if (path === null) return; // cancelled: stay here
      setAskPrune(null);
      if (!path) {
        // browser preview: the file was downloaded, go on with the parts on show
        setDrawingMounted(true);
        setDrawing(true);
        return;
      }
      setToast(`Salvato «${baseName(path)}» con le sole parti visibili: lo apro e continuo da lì. Il file originale non è stato modificato.`);
      pendingDrawing.current = true;
      await openPath(path);
    } catch (e) {
      setError(`Impossibile salvare la copia con le parti visibili: ${String((e as Error).message || e)}`);
    } finally {
      setPruneBusy(false);
    }
  };

  /** «Distinta»: the visible components as an Excel file, after warning about the hidden ones */
  const exportBom = async (skipHiddenAsk = false) => {
    if (!model || !file) return;
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
    const bom = collectBom(model.root, base);
    if (bom.total === 0) {
      setError('Nessun componente visibile da esportare.');
      return;
    }
    if (bom.hidden > 0 && !skipHiddenAsk) {
      setAskBom({ hidden: bom.hidden });
      return;
    }
    try {
      const byAssembly = {
        title: 'Elenco per sottoassieme',
        rows: bom.sheets.flatMap((s, i) => [
          { name: s.title, bold: true },
          ...s.rows,
          ...(i < bom.sheets.length - 1 ? [{ name: '' }] : []),
        ]),
      };
      const path = await saveBytes(`${base}.xlsx`, writeXlsx([{ title: 'Riepilogo', rows: bom.summary }, ...bom.sheets, byAssembly, {
        title: 'Albero completo',
        headers: ['Componente', 'Quantità', 'Tipo', 'Visibile'],
        rows: treeRows(model.root, treeKids, (o) => kindLabel(o.userData.kind)),
      }]), { name: 'Excel', extensions: ['xlsx'] });
      if (path === null) return; // cancelled
      setToast(path ? `Distinta salvata: ${path}` : 'Distinta scaricata');
    } catch (e) {
      setError(`Impossibile esportare la distinta: ${String((e as Error).message || e)}`);
    }
  };

  /** the white-background picture, straight into NinjaSight PRO */
  const sendToNinja = async () => {
    const v = viewerRef.current;
    if (!v || !file) return;
    const exe = await ninjasightFind().catch(() => null);
    if (!exe) {
      setNinjaMissing(true);
      return;
    }
    const url = v.screenshot({ white: true });
    const png = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0));
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
    try {
      await ninjasightSend(`${base}_${stamp}_stampa.png`, png);
      setToast('Immagine su sfondo bianco inviata a NinjaSight PRO');
    } catch (e) {
      setError(`Impossibile inviare l’immagine a NinjaSight PRO: ${String((e as Error).message || e)}`);
    }
  };

  /** opening another file closes the current one: ask first */
  const guardReplace = (name: string, go: () => void) => {
    if (modelRef.current) setConfirmReplace({ name, go });
    else go();
  };

  const openPath = useCallback(
    async (path: string) => {
      if (!isSupported(path)) {
        setError(`«${baseName(path)}» non è un formato supportato.`);
        return;
      }
      setLoading(`Leggo ${baseName(path)}…`);
      try {
        const src = await sourceFromPath(path);
        await loadSource(src);
      } catch (e) {
        setLoading(null);
        setError(`Impossibile leggere «${baseName(path)}»: ${String((e as Error).message || e)}`);
        removeRecent(path);
        setRecent(recentFiles());
      }
    },
    [loadSource],
  );

  const openFiles = useCallback(
    async (files: File[]) => {
      const ok = files.filter((f) => isSupported(f.name));
      if (!ok.length) {
        setError('Nessun file supportato. Formati accettati: ' + FORMATS.map((f) => f.ext.toUpperCase()).join(', '));
        return;
      }
      // with several files, open the assembly (its parts are read from the others)
      const main = ok.find((f) => extOf(f.name) === 'sldasm') || ok[0];
      await loadSource(await sourceFromFiles(main, files));
    },
    [loadSource],
  );

  const openDialog = useCallback(async () => {
    if (isDesktop) {
      const p = await pickFiles();
      if (p && p[0]) guardReplace(baseName(p[0]), () => openPath(p[0]));
    } else fileInput.current?.click();
  }, [openPath]);

  const openDemo = (id: string) => {
    const d = DEMOS.find((x) => x.id === id)!;
    sourceRef.current = { name: d.title, data: null, related: new Map(), demo: d.id };
    showModel(d.make(), { name: d.title });
  };

  const closeModel = () => {
    viewerRef.current?.clear();
    setOrienting(false);
    setOrientInfo(null);
    setModel(null);
    setFile(null);
    setStats(null);
    setSelected(null);
    setDrawing(false);
    setDrawingMounted(false);
    setDrawingInit(null);
    drawingState.current = null;
    sourceRef.current = null;
    setTitle(`3D Visor PRO ${APP_VERSION}`);
  };

  // pictures of the recent files (home page)
  useEffect(() => {
    if (!isDesktop || model) return;
    const missing = recent.filter((p) => !(p in recentThumbs));
    if (!missing.length) return;
    let alive = true;
    thumbLoad(missing)
      .then((urls) => {
        if (!alive) return;
        setRecentThumbs((r) => {
          const n = { ...r };
          missing.forEach((p, i) => (n[p] = urls[i]));
          return n;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recent, model]);

  // a part chosen in the 3D view: open the tree down to it
  useEffect(() => {
    if (!selected || !model) return;
    const up: string[] = [];
    let p = selected.parent;
    while (p && p !== model.root.parent) {
      up.push(p.uuid);
      if (p === model.root) break;
      p = p.parent;
    }
    if (up.some((u) => !expanded.has(u))) setExpanded((s) => new Set([...s, ...up]));
    setTimeout(() => document.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'nearest' }), 30);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, model]);

  // "Nascondi altri" / "Altri trasparenti" follow the selection
  useEffect(() => {
    const v = viewerRef.current;
    if (!v || !model) return;
    if (focusMode === 'hide' && selected) {
      v.setGhost(null);
      v.isolate(selected);
      setTreeVersion((x) => x + 1);
    } else if (focusMode === 'ghost') {
      v.setGhost(selected);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusMode, selected]);
  const setFocus = (m: 'none' | 'hide' | 'ghost') => {
    const v = viewerRef.current;
    if (!v) return;
    const next = focusMode === m ? 'none' : m;
    if (focusMode === 'hide' || next === 'none') {
      v.isolate(null);
      setTreeVersion((x) => x + 1);
    }
    if (focusMode === 'ghost' || next !== 'ghost') v.setGhost(null);
    setFocusMode(next);
  };
  const showEverything = () => {
    const v = viewerRef.current;
    if (!v) return;
    v.setGhost(null);
    v.isolate(null);
    setFocusMode('none');
    setTreeVersion((x) => x + 1);
  };

  /** single material: name and density; several: "Vari"; total weight in kg when every part has one */
  // computed only when the model or its materials change, and only while a drawing exists
  const drawingMeta = useMemo(() => {
    const v = viewerRef.current;
    if (!v || !model || !drawingMounted) return { material: '—', weight: null as string | null };
    const s = v.materialSummary();
    const material = s.material ? `${s.material.name} · ${nf.format(s.material.density)} g/cm³` : s.several ? 'Vari' : '—';
    const weight = s.complete ? `${new Intl.NumberFormat('it-IT', { maximumFractionDigits: s.grams < 1000 ? 4 : 3 }).format(s.grams / 1000)} kg` : null;
    return { material, weight };
  }, [model, drawingMounted, hist, treeVersion]);
  const closeDrawing = useCallback(() => setDrawing(false), []);
  const drawingTitle = (file?.name ?? 'modello').replace(/\.[^.]+$/, '');

  // ---------- desktop start ----------
  useEffect(() => {
    if (!isDesktop) return;
    let un = () => {};
    (async () => {
      const inf = await appInfo();
      setInfo(inf);
      un = await onDesktopDrop((paths) => {
        const p = paths.find((x) => extOf(x) === 'sldasm') || paths.find(isSupported) || paths[0];
        if (p) guardReplace(baseName(p), () => openPath(p));
      }, setDragOver);
      const files = await startupFiles();
      if (files.length) openPath(files[0]);
      // which graphics card draws, and the system check the first time after installing
      const gi = viewerRef.current?.gpuInfo();
      if (gi) {
        const mode = await gfxGet().catch(() => 'high');
        setToast(
          gi.software
            ? mode === 'soft'
              ? 'Accelerazione grafica disattivata nelle impostazioni: il disegno 3D usa solo il processore.'
              : 'Attenzione: l’accelerazione grafica non è disponibile, il disegno 3D usa il processore. Controlla i driver della scheda video.'
            : `Accelerazione grafica attiva: ${gi.renderer.replace(/^ANGLE \(|\)$/g, '').replace(/, (Direct3D|D3D)\S*.*$/, '')}`,
        );
      }
      sysAudit()
        .then((a) => {
          setAudit(a);
          if (!localStorage.getItem('visore3d.auditDone')) setShowAudit(true);
        })
        .catch(() => {});
      if (inf?.openSettings) setAssoc({ open: true, first: false });
      else if (inf && inf.mode !== 'portable' && !localStorage.getItem('visore3d.assocAsked')) {
        localStorage.setItem('visore3d.assocAsked', '1');
        setAssoc({ open: true, first: true });
      }
    })().catch((e) => console.error(e));
    return () => un();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---------- viewer state sync ----------
  useEffect(() => viewerRef.current?.setMode(mode), [mode]);
  useEffect(() => viewerRef.current?.setGrid(grid), [grid]);
  useEffect(() => viewerRef.current?.setOrthographic(ortho), [ortho]);
  useEffect(() => viewerRef.current?.setSection(section.on, section.axis, section.pos, section.flip), [section, explode.f]);
  useEffect(() => {
    viewerRef.current?.setSectionStyle(section.solid, section.hatch);
    localStorage.setItem('visore3d.sectionSolid', section.solid ? '1' : '0');
    localStorage.setItem('visore3d.sectionHatch', section.hatch ? '1' : '0');
  }, [section.solid, section.hatch]);
  useEffect(() => viewerRef.current?.setExplode(explode.on ? explode.f : 0), [explode]);
  useEffect(() => viewerRef.current?.setMeasuring(measuring), [measuring]);
  useEffect(() => viewerRef.current?.setMeasureMode(measureMode), [measureMode]);
  useEffect(() => viewerRef.current?.setShowAxes(showAxes), [showAxes]);
  useEffect(() => viewerRef.current?.setMoving(moving), [moving]);
  useEffect(() => viewerRef.current?.setOrienting(orienting), [orienting]);
  useEffect(() => viewerRef.current?.setOrientOptions(orientOpts.plane, orientOpts.flip), [orientOpts]);
  // Orienta, Misura and Sposta all use the mouse on the model: one at a time
  useEffect(() => {
    if (measuring || moving) setOrienting(false);
  }, [measuring, moving]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.setMoveMode(moveOpts.mode);
    v.setMoveSpace(moveOpts.space);
    const steps = [
      [0, 0],
      [1, 5],
      [10, 15],
    ][moveOpts.snap];
    v.setMoveSnap(steps[0], steps[1]);
  }, [moveOpts]);
  useEffect(() => {
    const v = viewerRef.current;
    if (!v) return;
    v.select(selected);
    setSelStats(selected ? v.stats(selected) : null);
  }, [selected, orientKey]);

  // ---------- keyboard ----------
  // the handler is refreshed on every render so it always sees the current state
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    const tag = t?.tagName;
    if (tag === 'TEXTAREA' || (tag === 'INPUT' && !['checkbox', 'radio', 'range', 'button'].includes((t as HTMLInputElement).type))) return;
    const v = viewerRef.current;
    const k = e.key.toLowerCase();
    if (e.ctrlKey && !e.altKey) {
      if (k === 'o') {
        e.preventDefault();
        openDialog();
        return;
      }
      if (k === ',') {
        e.preventDefault();
        setAssoc({ open: true, first: false });
        return;
      }
      if (!model || !v) return;
      if (k === 'z' && !e.shiftKey) {
        e.preventDefault();
        if (v.undo()) setToast('Annullato');
      } else if (k === 'y' || (k === 'z' && e.shiftKey)) {
        e.preventDefault();
        if (v.redo()) setToast('Ripristinato');
      } else if (k === 's') {
        e.preventDefault();
        screenshot(e.shiftKey);
      } else if (k === 'w') {
        e.preventDefault();
        closeModel();
      } else if (k === 'e') {
        e.preventDefault();
        setExporting(true);
      }
      return;
    }
    if (e.altKey || e.metaKey) return;
    if (assoc.open || about || askMove || exporting || drawing || confirmReplace || bigModel || askPrune || ninjaMissing || showAudit || askBom) {
      if (e.key === "Escape") setConfirmReplace(null);
      if (e.key === 'Escape') setExporting(false);
      if (e.key === 'Escape') setAskBom(null);
      if (e.key === 'Escape') {
        setAssoc({ open: false, first: false });
        setAbout(false);
        setAskMove(false);
      }
      return;
    }
    if (!model || !v) return;
    const toggleMeasure = () => {
      if (!measuring) setMoving(false);
      setMeasuring(!measuring);
    };
    const toggleMove = () => {
      if (!canExplode) return;
      if (moving) setMoving(false);
      else if (!moveConsent) setAskMove(true);
      else startMoving();
    };
    switch (k) {
      case 'f':
        v.fit(true, selected ?? undefined);
        break;
      case 'arrowdown':
      case 'arrowup':
      case 'arrowright':
      case 'arrowleft': {
        // tree navigation: ↑ ↓ move between the rows, → opens (then goes in), ← closes (then goes up)
        const rows = visibleRows(model.root, expanded);
        const go = (o: THREE.Object3D | undefined) => {
          if (!o) return;
          v.setSelectionColor('browse');
          setBrowse(true);
          setSelected(o);
          setTimeout(() => document.querySelector('.tree-row.sel')?.scrollIntoView({ block: 'nearest' }), 30);
        };
        const cur = selected && rows.includes(selected) ? selected : null;
        const i = cur ? rows.indexOf(cur) : -1;
        if (k === 'arrowdown') go(rows[Math.min(rows.length - 1, i + 1)]);
        else if (k === 'arrowup') go(rows[Math.max(0, i - 1)]);
        else if (!cur) go(rows[0]);
        else if (k === 'arrowright') {
          const kids = treeKids(cur);
          if (!kids.length) go(rows[Math.min(rows.length - 1, i + 1)]);
          else if (!expanded.has(cur.uuid)) setExpanded((s) => new Set([...s, cur.uuid]));
          else go(kids[0]);
        } else {
          if (treeKids(cur).length && expanded.has(cur.uuid))
            setExpanded((s) => {
              const n = new Set(s);
              n.delete(cur.uuid);
              return n;
            });
          else if (cur !== model.root && cur.parent) {
            let p: THREE.Object3D | null = cur.parent;
            while (p && !rows.includes(p)) p = p.parent;
            go(p ?? undefined);
          }
        }
        break;
      }
      case 'q':
        setRuler(!ruler);
        break;
      case 'escape':
        v.setActiveMeasure(null);
        setSelected(null);
        if (measuring) setMeasuring(false);
        if (orienting) setOrienting(false);
        if (moving) v.attachMove(null);
        if (viewMenu) setViewMenu(false);
        break;
      case 'h':
        if (e.shiftKey) {
          v.isolate(null);
          setTreeVersion((x) => x + 1);
        } else if (selected) {
          v.setVisible(selected, false);
          setTreeVersion((x) => x + 1);
        }
        break;
      case 'i':
        if (selected) {
          v.isolate(selected);
          v.fit(true, selected);
          setTreeVersion((x) => x + 1);
        }
        break;
      case 'm':
        toggleMeasure();
        break;
      case 'a':
        setShowAxes(!showAxes);
        break;
      case 's':
        setSection({ ...section, on: !section.on });
        break;
      case 'e':
        if (canExplode) {
          if (!explode.on) setMoving(false);
          setExplode({ on: !explode.on, f: explode.on ? 0 : 0.5 });
        }
        break;
      case 't':
        toggleMove();
        break;
      case 'l':
        toggleOrient();
        break;
      case 'r':
        if (moving) setMoveOpts({ ...moveOpts, mode: moveOpts.mode === 'translate' ? 'rotate' : 'translate' });
        break;
      case 'p':
        setOrtho(!ortho);
        break;
      case 'g':
        setGrid(!grid);
        break;
      case 'v': {
        const i = MODES.findIndex((x) => x.id === mode);
        setMode(MODES[(i + 1) % MODES.length].id);
        break;
      }
      case 'delete':
      case 'backspace':
        if (measuring && ord.on) v.removeLastOrdinate();
        else v.removeLastMeasure();
        break;
      default: {
        const view = VIEWS.find((x) => x.key === e.key);
        if (view) v.setView(view.id);
        else return;
      }
    }
    e.preventDefault();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------- browser drag & drop ----------
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length) guardReplace(files[0].name, () => openFiles(files));
  };

  const screenshot = async (white = false) => {
    const v = viewerRef.current;
    if (!v || !file) return;
    const url = v.screenshot({ white });
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}-${pad(d.getMinutes())}-${pad(d.getSeconds())}`;
    const base = file.name.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '_');
    try {
      const saved = await saveScreenshot(`${base}_${stamp}${white ? '_stampa' : ''}.png`, url);
      if (saved === null) return;
      setToast(saved && shotDir() ? `Immagine salvata in ${shotDir()}` : 'Immagine salvata');
    } catch (err) {
      setError(`Impossibile salvare l’immagine: ${String((err as Error).message || err)}`);
    }
  };

  const toggleOrient = () => {
    if (!orienting) {
      setMeasuring(false);
      setMoving(false);
    }
    setOrienting(!orienting);
  };

  const startMoving = () => {
    setMeasuring(false);
    setExplode({ on: false, f: 0 });
    setMoving(true);
    if (selected && selected !== model?.root) setTimeout(() => viewerRef.current?.attachMove(selected), 0);
  };

  const hasModel = !!model;
  const canExplode = useMemo(() => (hasModel ? viewerRef.current?.canExplode() ?? false : false), [hasModel, treeVersion]);
  const showPreviewOnly = !!model?.notice;

  return (
    <div
      className={`app${dragOver ? ' drag' : ''}`}
      onDragOver={(e) => {
        if (!isDesktop) {
          e.preventDefault();
          setDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={onDrop}
    >
      <header className="topbar">
        <div className="brand" onClick={() => setAbout(true)} title="Informazioni">
          <img className="logo-img" src="./logo.png" alt="" />
          <span>3D Visor PRO</span>
          <span className="ver">{APP_VERSION}</span>
        </div>
        <button className="tb" onClick={openDialog} title="Apri un file (Ctrl+O)">
          <I.IconOpen />
          <span>Apri</span>
        </button>
        {hasModel && (
          <button className="tb" onClick={closeModel} title="Chiudi il modello e torna alla schermata iniziale (Ctrl+W)">
            <I.IconHome />
          </button>
        )}
        <div className="sep" />
        <button className="tb" onClick={() => viewerRef.current?.undo()} disabled={!hasModel || !hist.undo} title="Annulla (Ctrl+Z)">
          <I.IconUndo />
        </button>
        <button className="tb" onClick={() => viewerRef.current?.redo()} disabled={!hasModel || !hist.redo} title="Ripeti (Ctrl+Y)">
          <I.IconRedo />
        </button>
        <div className="sep" />
        <div className={`tools${hasModel ? '' : ' disabled'}`}>
          <button className="tb" onClick={() => viewerRef.current?.fit(true)} title="Adatta alla finestra (F)" disabled={!hasModel}>
            <I.IconFit />
          </button>
          <div className="dropdown">
            <button className="tb" onClick={() => setViewMenu(!viewMenu)} disabled={!hasModel} title="Viste standard">
              <I.IconCube />
              <span>Viste</span>
            </button>
            {viewMenu && (
              <div className="menu" onMouseLeave={() => setViewMenu(false)}>
                {VIEWS.map((v) => (
                  <button
                    key={v.id}
                    onClick={() => {
                      viewerRef.current?.setView(v.id);
                      setViewMenu(false);
                    }}
                  >
                    {v.label}
                    {v.key && <kbd>{v.key}</kbd>}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className={`tb${ortho ? ' on' : ''}`} onClick={() => setOrtho(!ortho)} disabled={!hasModel} title={ortho ? 'Vista ortogonale (clic per prospettiva) · P' : 'Vista prospettica (clic per ortogonale) · P'}>
            <I.IconPerspective />
          </button>
          <div className="sep" />
          <div className="seg">
            {MODES.map(({ id, label, Icon }) => (
              <button key={id} className={`tb${mode === id ? ' on' : ''}`} onClick={() => setMode(id)} disabled={!hasModel} title={`${label} (V per cambiare)`}>
                <Icon />
              </button>
            ))}
          </div>
          <div className="sep" />
          <button className={`tb${section.on ? ' on' : ''}`} onClick={() => setSection({ ...section, on: !section.on })} disabled={!hasModel} title="Sezione (S)">
            <I.IconSection />
            <span>Sezione</span>
          </button>
          <button
            className={`tb${explode.on ? ' on' : ''}`}
            onClick={() => {
              if (!explode.on) setMoving(false);
              setExplode({ on: !explode.on, f: explode.on ? 0 : 0.5 });
            }}
            disabled={!hasModel || !canExplode}
            title={canExplode ? 'Vista esplosa (E)' : 'Vista esplosa (serve un assieme)'}
          >
            <I.IconExplode />
            <span>Esploso</span>
          </button>
          <button
            className={`tb${measuring ? ' on' : ''}`}
            onClick={() => {
              if (!measuring) setMoving(false);
              setMeasuring(!measuring);
            }}
            disabled={!hasModel}
            title="Misura vertici, spigoli e facce: distanze e angoli (M)"
          >
            <I.IconRuler />
            <span>Misura</span>
          </button>
          <button className={`tb${showAxes ? ' on' : ''}`} onClick={() => setShowAxes(!showAxes)} disabled={!hasModel} title="Mostra gli assi dei fori e i centri di circonferenze e semicirconferenze (A)">
            <I.IconAxis />
            <span>Assi</span>
          </button>
          <button
            className={`tb${moving ? ' on' : ''}`}
            onClick={() => {
              if (moving) setMoving(false);
              else if (!moveConsent) setAskMove(true);
              else startMoving();
            }}
            disabled={!hasModel || !canExplode}
            title={canExplode ? 'Sposta e ruota le parti dell’assieme (T)' : 'Sposta parti (serve un assieme)'}
          >
            <I.IconMove />
            <span>Sposta</span>
          </button>
          <button className={`tb${orienting ? ' on' : ''}`} onClick={toggleOrient} disabled={!hasModel} title="Orienta il solido: appoggia una, due o tre facce piane ai piani XY, XZ, YZ (L)">
            <I.IconOrient />
            <span>Orienta</span>
          </button>
          <button className={`tb${grid ? ' on' : ''}`} onClick={() => setGrid(!grid)} disabled={!hasModel} title="Griglia (G)">
            <I.IconGrid />
          </button>
          <button className={`tb${ruler ? ' on' : ''}`} onClick={() => setRuler(!ruler)} disabled={!hasModel} title="Squadra graduata 1:1 in millimetri, per verificare la scala (Q)">
            <I.IconRuler2 />
          </button>
          <button className="tb" onClick={() => screenshot(false)} disabled={!hasModel} title="Salva un’immagine della vista (Ctrl+S)">
            <I.IconShotBg />
          </button>
          <button className="tb" onClick={() => screenshot(true)} disabled={!hasModel} title="Salva immagine su sfondo bianco, senza griglia: adatta alla stampa (Ctrl+Maiusc+S)">
            <I.IconShotWhite />
          </button>
          <button className="tb" onClick={sendToNinja} disabled={!hasModel} title="Invia l’immagine su sfondo bianco a NinjaSight PRO (se è installato)">
            <I.IconSendImage />
          </button>
          <button
            className={`tb${drawing ? ' on' : ''}`}
            onClick={openDrawing}
            disabled={!hasModel}
            title={drawingMounted ? 'Riapri la tavola 2D: il lavoro fatto è ancora lì (resta finché il modello è aperto)' : 'Elabora proiezione: tavola 2D in proiezione ortogonale, PDF e DXF'}
          >
            <I.IconDrawing />
            <span>Elabora proiezione</span>
            {drawingMounted && <span className="badge-dot" title="Tavola in corso" />}
          </button>
          <button className="tb" onClick={() => setExporting(true)} disabled={!hasModel} title="Esporta in STEP, STL, 3MF o come progetto 3D Visor PRO con quote e tavola (Ctrl+E)">
            <I.IconExportOut />
            <span>Esporta</span>
          </button>
          <button className="tb" onClick={() => exportBom()} disabled={!hasModel} title="Esporta l’elenco dei componenti visibili in un file Excel: una pagina di riepilogo e una per ogni sottoassieme">
            <I.IconBom />
            <span>Distinta</span>
          </button>
        </div>
        <div className="grow" />
        {update.status === 'available' && update.latest && (
          <button className="tb update-btn" onClick={() => setShowUpdate(true)} title={`È disponibile la versione ${update.latest.version}: clic per scaricarla`}>
            <I.IconExport />
            <b>Aggiorna a {update.latest.version}</b>
          </button>
        )}
        <button className="tb" onClick={() => setAssoc({ open: true, first: false })} title="Impostazioni, tipi di file e scorciatoie (Ctrl+,)">
          <I.IconGear />
          <span>Impostazioni</span>
        </button>
      </header>

      <main className="main">
        {hasModel && showLeft && (
          <aside className="panel left" style={{ width: treeWidth }}>
            <div className="panel-head">
              <span>Struttura</span>
              <div className="grow" />
              <div className="tree-tools">
                <button className={`icon-btn${focusMode === 'hide' ? ' on' : ''}`} disabled={!selected} onClick={() => setFocus('hide')} title="Nascondi altri: si vede solo la selezione (clic di nuovo per tornare)">
                  <I.IconHideOthers size={16} />
                </button>
                <button className={`icon-btn${focusMode === 'ghost' ? ' on' : ''}`} disabled={!selected} onClick={() => setFocus('ghost')} title="Altri trasparenti: le altre parti diventano trasparenti (clic di nuovo per tornare)">
                  <I.IconGhostOthers size={16} />
                </button>
                <button className="icon-btn" onClick={showEverything} title="Visualizza tutto: mostra tutte le parti, nessuna trasparente">
                  <I.IconShowAll size={16} />
                </button>
              </div>
              <button className="icon-btn" onClick={() => setShowLeft(false)} title="Nascondi pannello">
                <I.IconClose size={14} />
              </button>
            </div>
            <ModelTree
              root={model!.root}
              selected={selected}
              browse={browse}
              version={treeVersion}
              expanded={expanded}
              onExpand={(o, open) =>
                setExpanded((s) => {
                  const n = new Set(s);
                  if (open) n.add(o.uuid);
                  else n.delete(o.uuid);
                  return n;
                })
              }
              onSelect={(o) => {
                viewerRef.current?.setSelectionColor('normal');
                setBrowse(false);
                if (moving) {
                  viewerRef.current?.attachMove(o);
                  setSelected(o);
                } else setSelected(o === selected ? null : o);
              }}
              onToggle={(o, v) => {
                viewerRef.current?.setVisible(o, v);
                setTreeVersion((x) => x + 1);
              }}
              onIsolate={(o) => {
                viewerRef.current?.isolate(o);
                viewerRef.current?.fit(true, o);
                setTreeVersion((x) => x + 1);
              }}
              onFocus={(o) => viewerRef.current?.fit(true, o)}
            />
            <div
              className="panel-resizer"
              title="Trascina per allargare o stringere la struttura; doppio clic per la larghezza predefinita"
              onPointerDown={(e) => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                treeDrag.current = { x: e.clientX, w: treeWidth };
                document.body.classList.add('col-resizing');
              }}
              onPointerMove={(e) => {
                const d = treeDrag.current;
                if (d) setTreeWidth(Math.max(TREE_MIN, Math.min(TREE_MAX, d.w + e.clientX - d.x)));
              }}
              onPointerUp={(e) => {
                e.currentTarget.releasePointerCapture(e.pointerId);
                treeDrag.current = null;
                document.body.classList.remove('col-resizing');
              }}
              onPointerCancel={() => {
                treeDrag.current = null;
                document.body.classList.remove('col-resizing');
              }}
              onDoubleClick={() => setTreeWidth(TREE_WIDTH)}
            />
          </aside>
        )}

        <section className="stage">
          <div ref={hostRef} className="viewer-host" />
          {hasModel && !showLeft && (
            <button className="reopen left" onClick={() => setShowLeft(true)} title="Mostra la struttura">
              Struttura
            </button>
          )}
          {hasModel && !showRight && (
            <button className="reopen right" onClick={() => setShowRight(true)} title="Mostra le proprietà">
              Proprietà
            </button>
          )}

          {hasModel && (section.on || explode.on || measuring || moving || orienting || (measure?.items.length ?? 0) > 0) && (
            <div className="float-panels">
              {section.on && (
                <div className="float">
                  <div className="float-title">Sezione</div>
                  <div className="row">
                    {(['x', 'y', 'z'] as Axis[]).map((a) => (
                      <button key={a} className={`chip${section.axis === a ? ' on' : ''}`} onClick={() => setSection({ ...section, axis: a })}>
                        {a.toUpperCase()}
                      </button>
                    ))}
                    <button className={`chip${section.flip ? ' on' : ''}`} onClick={() => setSection({ ...section, flip: !section.flip })} title="Inverti il lato tagliato">
                      Inverti
                    </button>
                  </div>
                  <input type="range" min={0} max={1} step={0.001} value={section.pos} onChange={(e) => setSection({ ...section, pos: +e.target.value })} />
                  <div className="row">
                    <span className="muted small">Vista</span>
                    <button className={`chip${section.solid ? ' on' : ''}`} onClick={() => setSection({ ...section, solid: true })} title="Le parti tagliate appaiono piene">
                      Solida
                    </button>
                    <button className={`chip${!section.solid ? ' on' : ''}`} onClick={() => setSection({ ...section, solid: false })} title="Si vedono solo le superfici, vuote all’interno">
                      Superfici
                    </button>
                  </div>
                  {section.solid && (
                    <label className="check">
                      <input type="checkbox" checked={section.hatch} onChange={(e) => setSection({ ...section, hatch: e.target.checked })} />
                      Campitura a tratteggio sulle parti tagliate
                    </label>
                  )}
                  <button className="btn small" onClick={() => setSectionDxf(true)} title="Salva la sezione del modello come disegno DXF con linee, archi e cerchi">
                    Esporta sezione DXF…
                  </button>
                </div>
              )}
              {explode.on && (
                <div className="float">
                  <div className="float-title">Esploso · {Math.round(explode.f * 100)}%</div>
                  <input type="range" min={0} max={3} step={0.01} value={explode.f} onChange={(e) => setExplode({ on: true, f: +e.target.value })} />
                </div>
              )}
              {measuring && (
                <div className="float measure-panel">
                  <div className="float-head">
                    <div className="float-title">Misura</div>
                    <button className="icon-btn" title="Chiudi lo strumento (le quote restano)" onClick={() => setMeasuring(false)}>
                      <I.IconClose size={14} />
                    </button>
                  </div>
                  <div className="row">
                    {(
                      [
                        ['auto', 'Auto'],
                        ['vertex', 'Vertice'],
                        ['edge', 'Spigolo'],
                        ['face', 'Faccia'],
                        ['point', 'Punto'],
                      ] as [MeasurePick, string][]
                    ).map(([id, label]) => (
                      <button key={id} className={`chip${measureMode === id ? ' on' : ''}`} onClick={() => setMeasureMode(id)} title={id === 'auto' ? 'Riconosce da solo vertici, spigoli, facce, assi e centri' : undefined}>
                        {label}
                      </button>
                    ))}
                  </div>
                  <label className="check">
                    <input type="checkbox" checked={showAxes} onChange={(e) => setShowAxes(e.target.checked)} />
                    Mostra assi dei fori e centri (si possono usare per misurare)
                  </label>
                  <div className={`ord-box${ord.on ? ' on' : ''}`}>
                    <label className="check">
                      <input type="checkbox" checked={ord.on} onChange={(e) => setOrd({ ...ord, on: e.target.checked })} />
                      <b>Quota continua</b> <span className="muted small">da un punto zero, lungo X, Y o Z</span>
                    </label>
                    {ord.on && (
                      <>
                        <div className="row">
                          {(['x', 'y', 'z'] as Axis[]).map((a) => (
                            <button key={a} className={`chip${ord.axis === a ? ' on' : ''}`} onClick={() => setOrd({ ...ord, axis: a })}>
                              {a.toUpperCase()}
                            </button>
                          ))}
                          <span className="sep-dot" />
                          <button className={`chip${ord.kind === 'prog' ? ' on' : ''}`} onClick={() => setOrd({ ...ord, kind: 'prog' })} title="Ogni quota parte dallo zero">
                            Progressiva da 0
                          </button>
                          <button className={`chip${ord.kind === 'chain' ? ' on' : ''}`} onClick={() => setOrd({ ...ord, kind: 'chain' })} title="Ogni quota parte dal punto precedente">
                            In serie
                          </button>
                        </div>
                        <div className="muted small">
                          {ordInfo?.hasZero ? 'Fai clic sui punti successivi: le quote compaiono nella vista.' : 'Fai clic sul punto zero (vertice, spigolo, centro…), poi sui punti da quotare.'}
                        </div>
                        {ordInfo?.hasZero && ordInfo.items.length > 0 && (
                          <table className="ord-table">
                            <thead>
                              <tr>
                                <th>#</th>
                                <th>da 0</th>
                                <th>dalla precedente</th>
                              </tr>
                            </thead>
                            <tbody>
                              {ordInfo.items.map((it) => (
                                <tr key={it.n}>
                                  <td>{it.n}</td>
                                  <td>
                                    {ordInfo.axis.toUpperCase()} {fmtLen(it.value)}
                                  </td>
                                  <td>{fmtLen(it.step)}</td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        )}
                        <div className="row">
                          <button className="btn small" disabled={!ordInfo?.hasZero} onClick={() => viewerRef.current?.removeLastOrdinate()}>
                            Togli l’ultima
                          </button>
                          <button className="btn small" disabled={!ordInfo?.hasZero} onClick={() => (viewerRef.current?.clearOrdinate(), viewerRef.current?.setOrdinate(ord.on, ord.axis, ord.kind))}>
                            Nuovo zero
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                  {!measure && <div className="muted small">Fai clic su vertici, spigoli, facce, assi o centri. Ogni coppia diventa una misura e resta visibile: puoi farne quante vuoi e poi salvare l’immagine.</div>}
                  {measure?.pending && (
                    <div className="pending">
                      <div className="small">
                        <span className="pick-n">1</span> {measure.pending.label}
                        <span className="muted"> · scegli il secondo elemento</span>
                      </div>
                      {measure.pending.lines.length > 0 && (
                        <dl className="measure-lines">
                          {measure.pending.lines.map((l, i) => (
                            <FragmentRow key={i} k={l.label} v={l.value} />
                          ))}
                        </dl>
                      )}
                      {measure.pending.main && (
                        <button className="btn small" onClick={() => viewerRef.current?.pinPending()}>
                          Tieni questa misura ({measure.pending.main})
                        </button>
                      )}
                    </div>
                  )}
                  {measure && measure.items.length > 0 && (
                    <ol className="measure-list">
                      {measure.items.map((it, i) => {
                        const last = i === measure.items.length - 1;
                        const act = activeMeasure === it.id;
                        return (
                          <li key={it.id} className={`${last ? 'last' : ''}${act ? ' active' : ''}${it.changed ? ' changed' : ''}`}>
                            <div className="mi-head">
                              <button className="pick-n" title="Seleziona questa quota (Canc per cancellarla)" onClick={() => viewerRef.current?.setActiveMeasure(act ? null : it.id)}>
                                {i + 1}
                              </button>
                              <span className="mi-main">{it.main ?? '—'}</span>
                              <span className="mi-title" title={it.title}>
                                {it.title}
                              </span>
                              <label className="mi-hl" title="Colora superfici, spigoli e punti di questa misura">
                                <input type="checkbox" checked={it.highlight} onChange={(e) => viewerRef.current?.setMeasureHighlight(it.id, e.target.checked)} />
                              </label>
                              <button className="mini" title="Togli questa misura" onClick={() => viewerRef.current?.removeMeasure(it.id)}>
                                <I.IconClose size={13} />
                              </button>
                            </div>
                            {it.changed && <div className="mi-changed">Valore cambiato dopo lo spostamento delle parti</div>}
                            {(act || (last && activeMeasure === null)) && it.lines.length > 0 && (
                              <dl className="measure-lines">
                                {it.lines.map((l, k) => (
                                  <FragmentRow key={k} k={l.label} v={l.value} />
                                ))}
                              </dl>
                            )}
                          </li>
                        );
                      })}
                    </ol>
                  )}
                  <div className="row">
                    <button className="btn small" disabled={!hist.undo} onClick={() => viewerRef.current?.undo()} title="Annulla (Ctrl+Z)">
                      <I.IconUndo size={14} /> Annulla
                    </button>
                    <button className="btn small" disabled={!hist.redo} onClick={() => viewerRef.current?.redo()} title="Ripeti (Ctrl+Y)">
                      <I.IconRedo size={14} /> Ripeti
                    </button>
                  </div>
                  {measure && (
                    <div className="row">
                      <button className="btn small" onClick={() => screenshot(false)}>
                        <I.IconCamera size={14} /> Salva immagine con le misure
                      </button>
                      <button className="btn small" onClick={() => viewerRef.current?.clearMeasure()}>
                        Cancella tutte
                      </button>
                    </div>
                  )}
                </div>
              )}
              {!measuring && measure && measure.items.length > 0 && (
                <div className="float">
                  <div className="row">
                    <span className="small">
                      {measure.items.length === 1 ? '1 misura visibile' : `${measure.items.length} misure visibili`}
                    </span>
                    <button className="btn small" onClick={() => setMeasuring(true)}>
                      Modifica
                    </button>
                    <button className="btn small" onClick={() => viewerRef.current?.clearMeasure()}>
                      Cancella
                    </button>
                  </div>
                </div>
              )}
              {orienting && (
                <div className="float move-panel">
                  <div className="float-head">
                    <div className="float-title">Orienta</div>
                    <button className="icon-btn" title="Chiudi lo strumento (L)" onClick={() => setOrienting(false)}>
                      <I.IconClose size={14} />
                    </button>
                  </div>
                  <div className="row">
                    <span className="muted small">Piano</span>
                    {PLANES.map((p) => (
                      <button key={p} className={`chip${orientOpts.plane === p ? ' on' : ''}`} onClick={() => setOrientOpts({ ...orientOpts, plane: p })} title={`Piano ${p}, con gli assi del disegno in basso a sinistra`}>
                        {p}
                        {orientInfo?.used.includes(p) ? ' ✓' : ''}
                      </button>
                    ))}
                  </div>
                  <label className="check" title="Spenta: il solido sta dal lato positivo del piano (la faccia guarda verso −asse, come appoggiata sul pavimento). Accesa: dal lato opposto.">
                    <input type="checkbox" checked={orientOpts.flip} onChange={(e) => setOrientOpts({ ...orientOpts, flip: e.target.checked })} />
                    Capovolgi
                  </label>
                  <div className="small">
                    Facce allineate: <b>{orientInfo?.used.length ?? 0}/3</b>
                    {orientInfo?.used.length ? ` (${orientInfo.used.join(', ')})` : ''}
                  </div>
                  {orientInfo?.message ? (
                    <div className="small warn-text">{orientInfo.message}</div>
                  ) : (
                    <div className="muted small">{(orientInfo?.used.length ?? 0) >= 3 ? 'Orientamento completo: premi Ricomincia per cambiare' : 'Clicca una faccia piana'}</div>
                  )}
                  <div className="row">
                    <button className="btn small" disabled={!orientInfo?.used.length} onClick={() => viewerRef.current?.restartOrient()} title="Azzera l’elenco delle facce scelte e tiene l’orientamento attuale">
                      Ricomincia
                    </button>
                    <button className="btn small" disabled={!orientInfo?.oriented} onClick={() => viewerRef.current?.resetOrient()} title="Torna alla posizione che il file aveva all’apertura">
                      Orientamento originale
                    </button>
                  </div>
                </div>
              )}
              {moving && (
                <div className="float move-panel">
                  <div className="float-title">Sposta parti</div>
                  {!moveTarget ? (
                    <div className="muted small">Fai clic su una parte (o sceglila nella struttura), poi trascina le frecce per spostarla o gli anelli per ruotarla.</div>
                  ) : (
                    <div className="small">
                      Parte: <b>{moveTarget.name || 'Senza nome'}</b>
                    </div>
                  )}
                  <div className="row">
                    <button className={`chip${moveOpts.mode === 'translate' ? ' on' : ''}`} onClick={() => setMoveOpts({ ...moveOpts, mode: 'translate' })}>
                      Sposta
                    </button>
                    <button className={`chip${moveOpts.mode === 'rotate' ? ' on' : ''}`} onClick={() => setMoveOpts({ ...moveOpts, mode: 'rotate' })}>
                      Ruota
                    </button>
                    <span className="sep-dot" />
                    <button className={`chip${moveOpts.space === 'world' ? ' on' : ''}`} onClick={() => setMoveOpts({ ...moveOpts, space: 'world' })} title="Assi dell’assieme">
                      Assi assieme
                    </button>
                    <button className={`chip${moveOpts.space === 'local' ? ' on' : ''}`} onClick={() => setMoveOpts({ ...moveOpts, space: 'local' })} title="Assi della parte">
                      Assi parte
                    </button>
                  </div>
                  <div className="row">
                    <span className="muted small">Passo</span>
                    {(['Libero', '1 mm · 5°', '10 mm · 15°'] as const).map((l, i) => (
                      <button key={l} className={`chip${moveOpts.snap === i ? ' on' : ''}`} onClick={() => setMoveOpts({ ...moveOpts, snap: i as 0 | 1 | 2 })}>
                        {l}
                      </button>
                    ))}
                  </div>
                  <div className="row">
                    <button className="btn small" disabled={!moveTarget} onClick={() => viewerRef.current?.resetMoved(moveTarget)}>
                      Ripristina parte
                    </button>
                    <button className="btn small" disabled={movedCount === 0} onClick={() => viewerRef.current?.resetMoved(null)}>
                      Ripristina tutte{movedCount ? ` (${movedCount})` : ''}
                    </button>
                    <button className="btn small" onClick={() => setMoving(false)}>
                      Fine
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}

          {!hasModel && !loading && (
            <Home
              onOpen={openDialog}
              onDemo={openDemo}
              recent={recent}
              thumbs={recentThumbs}
              onRecent={openPath}
              onForget={(p) => {
                removeRecent(p);
                setRecent(recentFiles());
              }}
              onAssoc={() => setAssoc({ open: true, first: false })}
            />
          )}

          {model?.notice && (
            <div className={`notice${showPreviewOnly && isEmptyModel(model) ? ' full' : ''}`}>
              {model.preview && <img src={model.preview} alt="Anteprima salvata nel file" />}
              <p>{model.notice}</p>
            </div>
          )}

          {loading && (
            <div className="loading">
              <div className="spinner" />
              <div>{loading}</div>
            </div>
          )}
          {error && (
            <div className="error" role="alert">
              <span>{error}</span>
              <button className="icon-btn" onClick={() => setError(null)}>
                <I.IconClose size={14} />
              </button>
            </div>
          )}
          {toast && <div className="toast">{toast}</div>}
          {dragOver && (
            <div className="dropzone-overlay">
              <div>Rilascia qui il file da aprire</div>
            </div>
          )}
        </section>

        {hasModel && showRight && (
          <aside className="panel right">
            <div className="panel-head">
              <span>Proprietà</span>
              <div className="grow" />
              <button className="icon-btn" onClick={() => setShowRight(false)} title="Nascondi pannello">
                <I.IconClose size={14} />
              </button>
            </div>
            <div className="props">
              {selected && (
                <section className="card sel">
                  <h4>Selezione</h4>
                  <dl>
                    <dt>Nome</dt>
                    <dd title={selected.name}>{selected.name || '—'}</dd>
                    <dt>Tipo</dt>
                    <dd>{kindLabel(selected.userData.kind)}</dd>
                    {selected.userData.kind === 'missing' && selected.userData.file && (
                      <>
                        <dt>File cercato</dt>
                        <dd title={selected.userData.file}>{baseName(selected.userData.file)}</dd>
                      </>
                    )}
                    {selStats && <StatRows s={selStats} />}
                  </dl>
                  <div className="sel-focus">
                    <button className={`chip${focusMode === 'hide' ? ' on' : ''}`} onClick={() => setFocus('hide')} title="Si vede solo la selezione; clic di nuovo per rivedere tutto">
                      <I.IconHideOthers size={14} /> Nascondi altri
                    </button>
                    <button className={`chip${focusMode === 'ghost' ? ' on' : ''}`} onClick={() => setFocus('ghost')} title="Le altre parti diventano trasparenti; clic di nuovo per tornare">
                      <I.IconGhostOthers size={14} /> Altri trasparenti
                    </button>
                    <button className="chip" onClick={showEverything} title="Mostra tutte le parti, nessuna trasparente">
                      <I.IconShowAll size={14} /> Visualizza tutto
                    </button>
                  </div>
                  {viewerRef.current && (
                    <div className="part-color">
                      <span className="mat-label">Colore</span>
                      <div className="row">
                        <label className="color-swatch" title="Scegli il colore">
                          <input
                            type="color"
                            key={selected.uuid + colorKey}
                            defaultValue={viewerRef.current.shownColorOf(selected)}
                            onChange={(e) => {
                              const v = viewerRef.current;
                              if (!v) return;
                              // one undo step per colour session: record only on the first change
                              v.setPartColor(selected, e.target.value, !colorEditing.current);
                              colorEditing.current = true;
                            }}
                            onBlur={() => (colorEditing.current = false)}
                          />
                        </label>
                        {PART_COLORS.map((c) => (
                          <button key={c} className="color-chip" style={{ background: c }} title={c} onClick={() => (viewerRef.current?.setPartColor(selected, c), setColorKey((x) => x + 1))} />
                        ))}
                        <button
                          className="btn small"
                          disabled={!selected.userData.customColor}
                          onClick={() => (viewerRef.current?.setPartColor(selected, null), setColorKey((x) => x + 1))}
                          title="Torna al colore del file"
                        >
                          Originale
                        </button>
                      </div>
                    </div>
                  )}
                  {viewerRef.current && (
                    <MaterialPicker
                      key={selected.uuid}
                      own={selected.userData.material ?? null}
                      inherited={selected.parent ? viewerRef.current.materialOf(selected.parent) : null}
                      weight={viewerRef.current.weightOf(selected)}
                      onChange={(m) => viewerRef.current?.setMaterial(selected, m)}
                      label={selected.userData.kind === 'assembly' ? 'Materiale (per tutto il sotto-assieme)' : 'Materiale'}
                      showLooks={showLooks}
                      onShowLooks={setShowLooks}
                    />
                  )}
                  <div className="row">
                    <button className="btn small" onClick={() => viewerRef.current?.fit(true, selected)}>
                      Inquadra
                    </button>
                    <button
                      className="btn small"
                      onClick={() => {
                        viewerRef.current?.setVisible(selected, false);
                        setTreeVersion((x) => x + 1);
                      }}
                    >
                      Nascondi
                    </button>
                  </div>
                </section>
              )}
              <section className="card">
                <h4>File</h4>
                <dl>
                  <dt>Nome</dt>
                  <dd title={file?.name}>{file?.name}</dd>
                  <dt>Formato</dt>
                  <dd>{model!.format}</dd>
                  {file?.size !== undefined && (
                    <>
                      <dt>Dimensione</dt>
                      <dd>{fmtBytes(file.size)}</dd>
                    </>
                  )}
                  <dt>Unità</dt>
                  <dd>{model!.units}</dd>
                  {file?.path && (
                    <>
                      <dt>Percorso</dt>
                      <dd className="path" title={file.path}>
                        <button className="link" onClick={() => revealInFolder(file.path!)}>
                          {file.path.replace(/[\\/][^\\/]*$/, '')}
                        </button>
                      </dd>
                    </>
                  )}
                </dl>
              </section>
              <section className="card">
                <h4>Modello</h4>
                <dl>{stats ? <StatRows s={stats} /> : <dd className="muted">Calcolo…</dd>}</dl>
                {stats && stats.triangles > 0 && viewerRef.current && (
                  <MaterialPicker
                    key="root"
                    own={model!.root.userData.material ?? null}
                    inherited={null}
                    weight={viewerRef.current.weightOf(null)}
                    onChange={(m) => viewerRef.current?.setMaterial(model!.root, m)}
                    label="Materiale di tutto il modello (le parti con un materiale proprio restano così)"
                    showLooks={showLooks}
                    onShowLooks={setShowLooks}
                  />
                )}
              </section>
              {model!.preview && !model!.notice && (
                <section className="card">
                  <h4>{model!.format === 'EPUB' ? 'Copertina' : 'Anteprima salvata nel file'}</h4>
                  <img className="thumb" src={model!.preview} alt="Anteprima" />
                </section>
              )}
              {Object.keys(model!.meta).length > 0 && (
                <section className="card">
                  <h4>Informazioni</h4>
                  <dl>
                    {Object.entries(model!.meta).map(([k, v]) => (
                      <FragmentRow key={k} k={k} v={v} />
                    ))}
                  </dl>
                </section>
              )}
              {model!.warnings.length > 0 && (
                <section className="card warn">
                  <h4>Avvisi</h4>
                  <ul>
                    {model!.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </aside>
        )}
      </main>

      <footer className="status">
        {hasModel ? (
          <>
            <span>Sinistro / centrale: ruota</span>
            <span>Destro: sposta</span>
            <span>Rotella: zoom</span>
            <span>Doppio clic: centra il punto</span>
            <span>Clic: seleziona</span>
            <div className="grow" />
            {movedCount > 0 && <span className="moved-note">{movedCount === 1 ? '1 parte spostata (solo nella vista)' : `${movedCount} parti spostate (solo nella vista)`}</span>}
            {stats && <span>{nf0.format(stats.triangles)} triangoli</span>}
          </>
        ) : (
          <>
            <span>Pronto</span>
            <div className="grow" />
          </>
        )}
        <UsageMeters />
        <span className="muted">{info ? (info.mode === 'portable' ? 'Versione portatile' : info.mode === 'machine' ? 'Installato per tutti gli utenti' : 'Installato per l’utente corrente') : isDesktop ? '' : 'Anteprima web'}</span>
      </footer>

      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        accept={FORMATS.map((f) => '.' + f.ext).join(',')}
        onChange={(e) => {
          const files = Array.from(e.target.files || []);
          e.target.value = '';
          if (files.length) openFiles(files);
        }}
      />

      {assoc.open && (
        <Suspense fallback={null}>
        <AssocDialog
          info={info}
          firstRun={assoc.first}
          onClose={() => setAssoc({ open: false, first: false })}
          onApplied={(m) => setToast(m)}
          light={light}
          onLight={setLight}
          bg={bg}
          onBg={setBg}
          update={update}
          onCheckUpdate={runUpdateCheck}
          onOpenUpdate={() => (setAssoc({ open: false, first: false }), setShowUpdate(true))}
          graphics={
            <GraphicsSettings
              light={lightLevel}
              onLight={setLightLevel}
              scale={renderScale}
              onScale={setRenderScale}
              gpuInfo={gpuInfo}
              audit={audit}
              onAudit={() => setShowAudit(true)}
            />
          }
        />
        </Suspense>
      )}
      {showAudit && (
        <AuditDialog
          audit={audit}
          gpuInfo={gpuInfo}
          current={{ light: lightLevel, scale: renderScale }}
          onApply={(r) => {
            setLightLevel(r.light);
            setRenderScale(r.scale);
            gfxSet(r.gpu).catch(() => {});
            localStorage.setItem('visore3d.auditDone', '1');
            setShowAudit(false);
            setToast('Impostazioni grafiche consigliate applicate');
          }}
          onClose={() => {
            localStorage.setItem('visore3d.auditDone', '1');
            setShowAudit(false);
          }}
        />
      )}
      {bigModel && (
        <div className="modal-back">
          <div className="modal small" role="alertdialog" aria-label="Modello molto pesante">
            <div className="modal-head">
              <I.IconCube />
              <h2>Modello molto pesante</h2>
            </div>
            <div className="modal-body">
              <p className="lead">
                «{bigModel.name}» ha <b>{nf0.format(bigModel.tris)} triangoli</b>, più di {nf0.format(BIG_MODEL)}. Mostrarlo può rallentare molto il computer o bloccarlo per qualche
                istante, soprattutto con le ombre attive.
              </p>
              <p className="muted small">Se il PC fatica, scegli l’illuminazione «Essenziale» e una risoluzione più bassa in Impostazioni → Prestazioni e grafica.</p>
            </div>
            <div className="modal-foot">
              <button
                className="btn ghost"
                onClick={() => {
                  bigModel.resolve(false);
                  setBigModel(null);
                }}
              >
                Non aprirlo
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  bigModel.resolve(true);
                  setBigModel(null);
                }}
              >
                Aprilo comunque
              </button>
            </div>
          </div>
        </div>
      )}
      {askPrune && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !pruneBusy && setAskPrune(null)}>
          <div className="modal small" role="dialog" aria-label="Tavola con le sole parti visibili">
            <div className="modal-head">
              <I.IconDrawing />
              <h2>Tavola con le sole parti visibili</h2>
              <button className="icon-btn" onClick={() => setAskPrune(null)} disabled={pruneBusy} title="Annulla">
                <I.IconClose />
              </button>
            </div>
            <div className="modal-body">
              <p className="lead">
                Nella vista 3D ci sono <b>{askPrune.shownParts}</b> parti su {askPrune.totalParts}: la proiezione userà <b>solo queste</b>. Le parti nascoste o trasparenti non
                compaiono e la scala della tavola si adatta.
              </p>
              <ul className="consent-list">
                <li>
                  Per risparmiare memoria salvo un <b>nuovo progetto 3D Visor PRO (.3dvp)</b> con le sole parti visibili (nella posizione in cui le vedi), con materiali, colori e
                  quote che le riguardano, poi lo apro e continuo da lì.
                </li>
                <li>
                  Il file originale <b>non viene toccato</b>.
                </li>
              </ul>
            </div>
            <div className="modal-foot">
              <button
                className="btn ghost"
                disabled={pruneBusy}
                onClick={() => {
                  setAskPrune(null);
                  setDrawingMounted(true);
                  setDrawing(true);
                }}
              >
                Continua senza salvare
              </button>
              <button className="btn primary" disabled={pruneBusy} onClick={savePrunedAndContinue}>
                {pruneBusy ? 'Salvo…' : 'Salva il nuovo file e continua…'}
              </button>
            </div>
          </div>
        </div>
      )}
      {ninjaMissing && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setNinjaMissing(false)}>
          <div className="modal small" role="dialog" aria-label="NinjaSight PRO non trovato">
            <div className="modal-head">
              <I.IconSendImage />
              <h2>NinjaSight PRO non è installato</h2>
              <button className="icon-btn" onClick={() => setNinjaMissing(false)} title="Chiudi">
                <I.IconClose />
              </button>
            </div>
            <div className="modal-body">
              <p className="lead">Per inviare l’immagine su sfondo bianco direttamente al visualizzatore di immagini NinjaSight PRO, installalo prima: è gratuito su GitHub.</p>
              <p className="muted small">Dopo averlo installato, premi di nuovo questo pulsante: 3D Visor PRO lo trova da solo.</p>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setNinjaMissing(false)}>
                Chiudi
              </button>
              <button
                className="btn"
                onClick={async () => {
                  const p = await ninjasightPick();
                  if (!p) return;
                  setNinjaMissing(false);
                  sendToNinja();
                }}
                title="Indica il file NinjaSightPro.exe: verrà ricordato"
              >
                L’ho già installato: indicalo…
              </button>
              <button className="btn primary" onClick={() => (openUrl(NINJASIGHT_URL), setNinjaMissing(false))}>
                Scarica l’ultima versione da GitHub
              </button>
            </div>
          </div>
        </div>
      )}
      {about && <About info={info} update={update} onCheck={runUpdateCheck} onOpenUpdate={() => (setAbout(false), setShowUpdate(true))} onClose={() => setAbout(false)} />}
      {showUpdate && update.latest && (
        <Suspense fallback={null}>
          <UpdateDialog info={update.latest} app={info} onClose={() => setShowUpdate(false)} />
        </Suspense>
      )}
      {exporting && model && viewerRef.current && (
        <Suspense fallback={null}>
        <ExportDialog
          viewer={viewerRef.current}
          title={(file?.name ?? 'modello').replace(/\.[^.]+$/, '')}
          selected={selected}
          exactStep={model.exactStep}
          source3mf={model.source3mf}
          sourceFormat={model.format}
          onClose={() => setExporting(false)}
          onDone={(m) => setToast(m)}
          onSaveProject={saveProject}
          hasDrawing={drawingMounted}
          onSectionDxf={() => setSectionDxf(true)}
        />
        </Suspense>
      )}
      {sectionDxf && model && viewerRef.current && (
        <Suspense fallback={null}>
          <SectionDxfDialog viewer={viewerRef.current} title={(file?.name ?? 'modello').replace(/\.[^.]+$/, '')} onClose={() => setSectionDxf(false)} onDone={(m) => setToast(m)} />
        </Suspense>
      )}
      {confirmReplace && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setConfirmReplace(null)}>
          <div className="modal small" role="alertdialog" aria-label="Aprire un altro file?">
            <div className="modal-head">
              <I.IconOpen />
              <h2>Aprire un altro file?</h2>
              <button className="icon-btn" onClick={() => setConfirmReplace(null)} title="Annulla">
                <I.IconClose />
              </button>
            </div>
            <div className="modal-body">
              <p className="lead">
                Stai per aprire <b>«{confirmReplace.name}»</b>. Il progetto attuale verrà chiuso e le modifiche in corso andranno perse: misure, parti spostate, colori,
                materiali e sezione.
              </p>
              <p className="muted small">Il file del progetto attuale sul disco non viene modificato.</p>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setConfirmReplace(null)}>
                Annulla
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  const go = confirmReplace.go;
                  setConfirmReplace(null);
                  go();
                }}
              >
                Chiudi e apri il nuovo file
              </button>
            </div>
          </div>
        </div>
      )}
      {drawingMounted && model && viewerRef.current && (
        <Suspense fallback={null}>
        <DrawingDialog
          key={drawingKey}
          viewer={viewerRef.current}
          title={drawingTitle}
          hidden={!drawing}
          initial={drawingInit}
          onState={onDrawingState}
          meta={drawingMeta}
          onClose={closeDrawing}
          onDone={setToast}
        />
        </Suspense>
      )}
      {askMove && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setAskMove(false)}>
          <div className="modal small" role="dialog" aria-label="Consenti lo spostamento delle parti">
            <div className="modal-head">
              <I.IconMove />
              <h2>Spostare le parti dell’assieme?</h2>
              <button className="icon-btn" onClick={() => setAskMove(false)} title="Chiudi">
                <I.IconClose />
              </button>
            </div>
            <div className="modal-body">
              <p className="lead">Potrai trascinare e ruotare le singole parti per vederle meglio o controllare gli ingombri.</p>
              <ul className="consent-list">
                <li>Le modifiche valgono solo in questa vista: il file originale non viene toccato.</li>
                <li>Puoi rimettere ogni parte al suo posto con «Ripristina» in qualsiasi momento.</li>
                <li>Riaprendo il file le parti tornano nella posizione originale.</li>
              </ul>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setAskMove(false)}>
                Annulla
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setMoveConsent(true);
                  setAskMove(false);
                  startMoving();
                }}
              >
                Sì, consenti lo spostamento
              </button>
            </div>
          </div>
        </div>
      )}
      {askBom && (
        <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && setAskBom(null)}>
          <div className="modal small" role="dialog" aria-label="Componenti nascosti">
            <div className="modal-head">
              <I.IconBom />
              <h2>Componenti nascosti</h2>
              <button className="icon-btn" onClick={() => setAskBom(null)} title="Annulla">
                <I.IconClose />
              </button>
            </div>
            <div className="modal-body">
              <p className="lead">
                {askBom.hidden === 1 ? 'C’è ' : 'Ci sono '}
                <b>{askBom.hidden}</b>
                {askBom.hidden === 1 ? ' componente nascosto: non verrà conteggiato' : ' componenti nascosti: non verranno conteggiati'} nella distinta. Vengono esportati solo i componenti visibili.
              </p>
            </div>
            <div className="modal-foot">
              <button className="btn ghost" onClick={() => setAskBom(null)}>
                Annulla
              </button>
              <button
                className="btn primary"
                onClick={() => {
                  setAskBom(null);
                  void exportBom(true);
                }}
              >
                Esporta comunque
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function isEmptyModel(m: LoadedModel) {
  let any = false;
  m.root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) any = true;
  });
  return !any;
}

function kindLabel(k: string) {
  return ({ assembly: 'Assieme', part: 'Parte', body: 'Corpo', missing: 'Parte non trovata', group: 'Gruppo' } as Record<string, string>)[k] || 'Elemento';
}

function FragmentRow({ k, v }: { k: string; v: string }) {
  return (
    <>
      <dt>{k}</dt>
      <dd title={v}>{v}</dd>
    </>
  );
}

function StatRows({ s }: { s: ModelStats }) {
  if (!s.triangles)
    return (
      <>
        <dt>Geometria</dt>
        <dd className="muted">Nessuna</dd>
      </>
    );
  return (
    <>
      <dt>Ingombro X</dt>
      <dd>{fmtLen(s.size.x)}</dd>
      <dt>Ingombro Y</dt>
      <dd>{fmtLen(s.size.y)}</dd>
      <dt>Ingombro Z</dt>
      <dd>{fmtLen(s.size.z)}</dd>
      {s.parts > 0 && (
        <>
          <dt>Parti</dt>
          <dd>{nf0.format(s.parts)}</dd>
        </>
      )}
      <dt>Triangoli</dt>
      <dd>{nf0.format(s.triangles)}</dd>
      {s.area !== null && (
        <>
      <dt>Superficie</dt>
      <dd>{s.area >= 1e6 ? `${nf.format(s.area / 1e6)} m²` : s.area >= 100 ? `${nf.format(s.area / 100)} cm²` : `${nf.format(s.area)} mm²`}</dd>
        </>
      )}
      {s.volume !== null && (
        <>
          <dt title="Valido per solidi chiusi">Volume</dt>
          <dd>{s.volume >= 1e9 ? `${nf.format(s.volume / 1e9)} m³` : s.volume >= 1000 ? `${nf.format(s.volume / 1000)} cm³` : `${nf.format(s.volume)} mm³`}</dd>
        </>
      )}
    </>
  );
}

function Home(props: {
  onOpen: () => void;
  onDemo: (id: string) => void;
  recent: string[];
  thumbs: Record<string, string>;
  onRecent: (p: string) => void;
  onForget: (p: string) => void;
  onAssoc: () => void;
}) {
  const recent = props.recent.slice(0, 10);
  return (
    <div className="home">
      <div className="home-inner">
        <div className="hero">
          <img className="hero-logo" src="./logo.png" alt="" />
          <h1>
            3D Visor PRO <span className="ver big">{APP_VERSION}</span>
          </h1>
          <p>Apri parti e assiemi dei formati più utilizzati.</p>
          <div className="hero-actions">
            <button className="btn primary big" onClick={props.onOpen}>
              <I.IconOpen /> Apri un file…
            </button>
            <span className="muted">oppure trascinalo qui</span>
          </div>
        </div>
        <div className="home-cols">
          <div className="home-col">
            <h3>Esempi</h3>
            <div className="demos">
              {DEMOS.map((d) => (
                <button key={d.id} className="demo" onClick={() => props.onDemo(d.id)}>
                  <span className="demo-art" style={{ ['--c' as string]: d.color }}>
                    <I.IconCube size={34} />
                  </span>
                  <span className="demo-text">
                    <b>{d.title}</b>
                    <span>{d.sub}</span>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <div className="home-col">
            <h3>
              File recenti{recent.length > 0 && <span className="muted recent-count">{recent.length} di 10</span>}
            </h3>
            {recent.length === 0 ? (
              <p className="muted small">{isDesktop ? 'I file che apri compariranno qui.' : 'Nell’anteprima web i file recenti non vengono ricordati.'}</p>
            ) : (
              <ul className="recent scroll">
                {recent.map((p) => (
                  <li key={p}>
                    <button className="recent-item" onClick={() => props.onRecent(p)} title={p}>
                      <span className="recent-thumb">{props.thumbs[p] ? <img src={props.thumbs[p]} alt="" /> : <span className="ext-badge">{extOf(p).toUpperCase()}</span>}</span>
                      <span className="recent-text">
                        <b>{baseName(p)}</b>
                        <span>
                          {extOf(p).toUpperCase()} · {p.replace(/[\\/][^\\/]*$/, '')}
                        </span>
                      </span>
                    </button>
                    <button className="icon-btn" title="Togli dall’elenco" onClick={() => props.onForget(p)}>
                      <I.IconClose size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="home-assoc">
          <button className="btn ghost small assoc-cta" onClick={props.onAssoc}>
            <I.IconLink size={15} /> Scegli quali file aprire sempre con 3D Visor PRO
          </button>
        </div>
      </div>
    </div>
  );
}

function About({ info, update, onCheck, onOpenUpdate, onClose }: { info: AppInfo | null; update: UpdateState; onCheck: () => void; onOpenUpdate: () => void; onClose: () => void }) {
  const when = update.checkedAt ? new Date(update.checkedAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : null;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small about-modal">
        <div className="modal-head">
          <img className="logo-img" src="./logo.png" alt="" />
          <h2>3D Visor PRO</h2>
          <button className="icon-btn" onClick={onClose}>
            <I.IconClose />
          </button>
        </div>
        <div className="modal-body">
          <img className="about-logo" src="./logo.png" alt="" />
          <p>Visualizzatore di parti e assiemi 3D.</p>
          <dl className="about">
            <dt>Versione</dt>
            <dd>{info?.version ?? APP_VERSION}</dd>
            <dt>Modalità</dt>
            <dd>{info ? (info.mode === 'portable' ? 'Portatile (nessuna installazione)' : info.mode === 'machine' ? 'Installato per tutti gli utenti' : 'Installato per l’utente corrente') : 'Anteprima web'}</dd>
            {info && (
              <>
                <dt>Programma</dt>
                <dd className="path">{info.exe}</dd>
              </>
            )}
          </dl>
          <section className={`upd-state ${update.status}`}>
            <h4>Stato degli aggiornamenti</h4>
            <p>
              {update.status === 'checking' && 'Verifica in corso…'}
              {update.status === 'idle' && 'Non ancora verificato.'}
              {update.status === 'latest' &&
                (update.latest && update.latest.version !== APP_VERSION
                  ? `Il programma è aggiornato (${APP_VERSION}). L’ultima versione pubblicata su GitHub è la ${update.latest.version}.`
                  : `Il programma è aggiornato: la ${APP_VERSION} è l’ultima versione pubblicata.`)}
              {update.status === 'available' && update.latest && `È disponibile la versione ${update.latest.version}: questa copia (${info?.version ?? APP_VERSION}) non è aggiornata.`}
              {update.status === 'error' && `Impossibile verificare gli aggiornamenti (${update.error}). Controlla la connessione a Internet.`}
              {when && update.status !== 'checking' && <span className="muted"> Ultima verifica: {when}.</span>}
            </p>
            <div className="row">
              <button className="btn small" onClick={onCheck} disabled={update.status === 'checking'}>
                Controlla ora
              </button>
              {update.status === 'available' && (
                <button className="btn small danger" onClick={onOpenUpdate}>
                  Scarica l’aggiornamento
                </button>
              )}
            </div>
            <p className="disclaimer">
              Avvertenza: 3D Visor PRO è fornito «così com’è», senza garanzie. Misure, pesi, volumi e file convertiti sono calcolati sulla geometria di visualizzazione e possono differire dal modello originale: per usi di produzione o certificazione verificali sempre con il software CAD di origine. Usa sempre l’ultima versione disponibile: le versioni precedenti possono contenere errori già corretti. Il programma controlla gli aggiornamenti all’avvio
              interrogando le release pubbliche su GitHub ({REPO_URL.replace('https://', '')}); nessun dato personale o file viene inviato. Gli aggiornamenti si scaricano solo quando premi il pulsante.
            </p>
          </section>
          <section className="legal">
            <h4>Marchi e interoperabilità</h4>
            <p>
              SOLIDWORKS e eDrawings sono marchi o marchi registrati di Dassault Systèmes SE o delle sue controllate. Blender è un marchio della Blender Foundation. Gli altri nomi di
              programmi e formati appartengono ai rispettivi proprietari e sono citati solo per indicare con quali file il programma è compatibile.
            </p>
            <p>
              3D Visor PRO è un progetto indipendente: non è affiliato, approvato né sostenuto da Dassault Systèmes o da altri titolari di marchi. Non contiene né usa codice,
              librerie o componenti di SOLIDWORKS o eDrawings, e non richiede che siano installati.
            </p>
            <p>
              I file SOLIDWORKS (.sldprt, .sldasm, .slddrw) vengono letti solo per l’interoperabilità con file creati dall’utente: il programma estrae i dati di
              visualizzazione che il file stesso contiene (mesh di visualizzazione, anteprima, elenco e posizione dei componenti). Non legge né ricostruisce la storia
              delle feature, le quote o la geometria esatta, e non modifica mai i file originali. Le misure calcolate sono approssimate e vanno verificate nel software
              di origine. I file eDrawings vengono letti con la libreria open source edrawings-kit, anch’essa indipendente da Dassault Systèmes. I file .blend vengono
              aperti con Blender, se installato sul computer.
            </p>
            <p>
              L’uso di 3D Visor PRO è a rischio dell’utente, che resta responsabile di avere il diritto di aprire e convertire i file che usa. Questa nota è
              informativa e non costituisce consulenza legale.
            </p>
          </section>
          <section className="legal">
            <h4>Componenti open source</h4>
            <p>
              3D Visor PRO usa questi componenti, ciascuno sotto la propria licenza. I testi delle licenze di OpenCascade, occt-import-js ed edrawings-kit sono nella cartella
              «licenze» della distribuzione; gli altri sono pubblicati dai rispettivi progetti.
            </p>
            <ul className="licenses">
              <li>
                <b>OpenCascade Technology</b> e <b>occt-import-js</b> — lettura di STEP, IGES e BREP · LGPL 2.1 (con eccezione OCCT)
              </li>
              <li>
                <b>edrawings-kit</b> e <b>hsf-core</b> — lettura dei file eDrawings · Apache 2.0
              </li>
              <li>
                <b>three.js</b> — grafica 3D · MIT
              </li>
              <li>
                <b>three-mesh-bvh</b> — selezione e misura veloci sui modelli pesanti · MIT
              </li>
              <li>
                <b>React</b> — interfaccia · MIT
              </li>
              <li>
                <b>Tauri</b> — programma per Windows · MIT o Apache 2.0
              </li>
              <li>
                <b>fflate</b> e <b>fzstd</b> — archivi compressi (3MF, EPUB, Blender) · MIT
              </li>
              <li>
                <b>cfb</b> — vecchi file SOLIDWORKS · Apache 2.0
              </li>
              <li>
                <b>ureq</b>, <b>winreg</b>, <b>windows-sys</b>, <b>serde</b>, <b>base64</b> — download, registro di Windows, dati · MIT o Apache 2.0
              </li>
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}
