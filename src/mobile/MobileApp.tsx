import { useCallback, useEffect, useRef, useState, type ChangeEvent } from 'react';
import { Viewer, type DisplayMode, type ModelStats, type ViewName } from '../viewer/Viewer';
import { loadModel, FORMATS, SUPPORTED_EXTS, isSupported, type LoadedModel, type SourceFile } from '../loaders';
import { baseName, extOf } from '../loaders/common';
import { sourceFromFiles } from '../platform';
import { unzipSync, strFromU8 } from 'fflate';
import { IconOpen, IconFit, IconCube, IconInfo, IconShaded, IconEdges, IconWire, IconXray } from '../ui/Icons';

declare global {
  interface Window {
    /** chiamata dall'app Android per i file aperti da altre app */
    openFromUrl?: (url: string, name: string) => void;
    /** chiamata dall'app Android col tasto Indietro: true se ha chiuso il foglio Info */
    closeSheet?: () => boolean;
  }
}

// openFromUrl esiste già prima che l'interfaccia sia pronta: la richiesta aspetta
let opener: ((url: string, name: string) => void) | null = null;
let queued: [string, string] | null = null;
window.openFromUrl = (url, name) => (opener ? opener(url, name) : void (queued = [url, name]));

const VIEWS: [ViewName, string][] = [['iso', 'Iso'], ['front', 'Fronte'], ['top', 'Alto'], ['right', 'Destra']];
const MODES: [DisplayMode, string, typeof IconShaded][] = [
  ['shaded', 'Ombreggiato', IconShaded],
  ['edges', 'Con spigoli', IconEdges],
  ['wire', 'Fil di ferro', IconWire],
  ['xray', 'Trasparente', IconXray],
];
// questi formati si aprono solo con il programma per Windows
const DESKTOP_ONLY = ['blend', 'easm', 'eprt', 'edrw'];
const SHOWN_FORMATS = FORMATS.filter((f) => !DESKTOP_ONLY.includes(f.ext)).map((f) => '.' + f.ext).join('  ');
const ACCEPT = SUPPORTED_EXTS.map((e) => '.' + e).join(',');

/** come loadModel, ma per i progetti .3dvp apre il modello che contengono (quote e tavola qui non servono) */
async function loadAny(src: SourceFile, progress: (t: string) => void): Promise<LoadedModel> {
  if (extOf(src.name) !== '3dvp') return loadModel(src, progress);
  const files = unzipSync(src.data);
  const meta = JSON.parse(strFromU8(files['progetto.json'])) as { model: { name: string; demo?: string; pruned?: { upAxis: 'y' | 'z' } } };
  if (meta.model.demo) throw new Error('il progetto contiene un esempio, non un file');
  const data = files[`modello/${meta.model.name}`];
  if (!data) throw new Error('il progetto non contiene il modello');
  const related = new Map(Object.entries(files).filter(([k]) => k.startsWith('modello/')).map(([k, v]) => [baseName(k).toLowerCase(), v]));
  const inner: SourceFile = {
    name: meta.model.pruned ? 'modello.glb' : meta.model.name, // la copia ridotta per le tavole è un GLB
    data,
    readRelated: async (w) => {
      const d = related.get(baseName(w).toLowerCase());
      return d ? { name: baseName(w), data: d } : null;
    },
  };
  const m = await loadModel(inner, progress);
  return meta.model.pruned ? { ...m, upAxis: meta.model.pruned.upAxis, units: 'mm' } : m;
}

const num = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 2 });

export default function MobileApp() {
  const hostRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewerRef = useRef<Viewer | null>(null);
  const toastTimer = useRef(0);
  const [model, setModel] = useState<{ m: LoadedModel; name: string } | null>(null);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState(1); // parte con gli spigoli, come il programma per Windows
  const [view, setView] = useState(0);
  const [sheet, setSheet] = useState(false);
  const [stats, setStats] = useState<ModelStats | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;

  const flash = (text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 1400);
  };

  // ---- visualizzatore e gesti ----
  useEffect(() => {
    const host = hostRef.current!;
    const v = new Viewer(host);
    viewerRef.current = v;
    v.setGrid(false);
    v.onSelect = () => v.select(null); // solo visualizzatore: un tocco non evidenzia le parti
    // il doppio clic del visualizzatore centra sul punto toccato: qui il doppio tocco è «Adatta»
    const noDbl = (e: Event) => e.stopPropagation();
    host.addEventListener('dblclick', noDbl, true);
    let down: { x: number; y: number; t: number } | null = null;
    let multi = false;
    let active = 0;
    let last: { x: number; y: number; t: number } | null = null;
    const onDown = (e: PointerEvent) => {
      active++;
      if (active > 1) multi = true;
      else {
        multi = false;
        down = { x: e.clientX, y: e.clientY, t: performance.now() };
      }
    };
    const onUp = (e: PointerEvent) => {
      active = Math.max(0, active - 1);
      if (active > 0) return;
      const now = performance.now();
      const tap = e.type === 'pointerup' && !multi && down && now - down.t < 350 && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 12;
      down = null;
      if (!tap) return;
      if (last && now - last.t < 350 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
        last = null;
        v.fit();
      } else last = { x: e.clientX, y: e.clientY, t: now };
    };
    host.addEventListener('pointerdown', onDown);
    host.addEventListener('pointerup', onUp);
    host.addEventListener('pointercancel', onUp);
    return () => {
      host.removeEventListener('dblclick', noDbl, true);
      host.removeEventListener('pointerdown', onDown);
      host.removeEventListener('pointerup', onUp);
      host.removeEventListener('pointercancel', onUp);
      v.dispose();
      viewerRef.current = null;
    };
  }, []);

  // ---- apertura ----
  const openSource = useCallback(async (src: SourceFile) => {
    const v = viewerRef.current;
    if (!v) return;
    setError(null);
    setSheet(false);
    setLoading(`Apro ${src.name}…`);
    try {
      await new Promise((r) => setTimeout(r, 30)); // lascia disegnare l'indicatore
      const ext = extOf(src.name);
      if (!isSupported(src.name)) throw new Error(`il formato .${ext || '?'} non è supportato`);
      if (DESKTOP_ONLY.includes(ext)) throw new Error(`il formato .${ext} si apre solo con il programma per Windows`);
      const m = await loadAny(src, (t) => setLoading(t));
      v.setModel(m.root, m.upAxis);
      v.setMode(MODES[modeRef.current][0]);
      setView(0);
      setStats(null);
      setModel((old) => {
        if (old?.m.preview) URL.revokeObjectURL(old.m.preview);
        return { m, name: src.name };
      });
    } catch (e) {
      console.error(e);
      setError(`Impossibile aprire «${src.name}»: ${(e as Error).message || e}`);
    } finally {
      setLoading(null);
    }
  }, []);

  const onPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    const main = files.find((f) => isSupported(f.name)) ?? files[0];
    try {
      await openSource(await sourceFromFiles(main, files));
    } catch (err) {
      setError(`Impossibile leggere «${main.name}»: ${(err as Error).message || err}`);
    }
  };

  // file passati dall'app Android (aperti da altre app) e tasto Indietro
  useEffect(() => {
    const run = async (url: string, name: string) => {
      setError(null);
      setLoading(`Apro ${name}…`);
      try {
        const r = await fetch(url);
        if (!r.ok) throw new Error(`lettura non riuscita (${r.status})`);
        await openSource({ name, data: new Uint8Array(await r.arrayBuffer()) });
      } catch (e) {
        setLoading(null);
        setError(`Impossibile aprire «${name}»: ${(e as Error).message || e}`);
      }
    };
    opener = run;
    if (queued) {
      run(...queued);
      queued = null;
    }
    window.closeSheet = () => {
      if (!sheetRef.current) return false;
      setSheet(false);
      return true;
    };
    return () => {
      opener = null;
      window.closeSheet = undefined;
    };
  }, [openSource]);

  // ---- pulsanti ----
  const hasModel = !!model && !model.m.notice;
  const fit = () => viewerRef.current?.fit();
  const nextView = () => {
    const i = (view + 1) % VIEWS.length;
    setView(i);
    viewerRef.current?.setView(VIEWS[i][0]);
    flash(`Vista: ${VIEWS[i][1]}`);
  };
  const nextMode = () => {
    const i = (mode + 1) % MODES.length;
    setMode(i);
    viewerRef.current?.setMode(MODES[i][0]);
    flash(MODES[i][1]);
  };
  const openInfo = () => {
    setStats(viewerRef.current?.stats() ?? null);
    setSheet(true);
  };
  const ModeIcon = MODES[mode][2];

  return (
    <div className="m-app">
      <input ref={inputRef} type="file" multiple accept={ACCEPT} hidden onChange={onPick} />
      <header className="m-top">
        <button className="m-btn row" onClick={() => inputRef.current?.click()}>
          <IconOpen size={24} />
          <span>Apri</span>
        </button>
        <div className="m-name">{model ? model.name : '3D Visor'}</div>
      </header>

      <main className="m-stage">
        <div ref={hostRef} className="viewer-host" />

        {!model && !loading && (
          <div className="m-card">
            <img src="./logo.png" alt="" width={72} height={72} />
            <button className="m-big" onClick={() => inputRef.current?.click()}>
              <IconOpen size={26} />
              <span>Apri un file 3D</span>
            </button>
            <p className="m-formats">
              Formati: {SHOWN_FORMATS}
            </p>
            <p className="m-hint">Un dito ruota, due dita avvicinano e spostano, doppio tocco adatta alla vista.</p>
          </div>
        )}

        {model?.m.notice && (
          <div className="m-card">
            {model.m.preview && <img className="m-preview" src={model.m.preview} alt="Anteprima salvata nel file" />}
            <p>{model.m.notice}</p>
          </div>
        )}

        {loading && (
          <div className="m-loading">
            <div className="m-spinner" />
            <div>{loading}</div>
          </div>
        )}

        {error && (
          <div className="m-error" onClick={() => setError(null)}>
            {error}
            <small>Tocca per chiudere</small>
          </div>
        )}

        {toast && <div className="m-toast">{toast}</div>}
      </main>

      <nav className="m-bottom">
        <button className="m-btn col" disabled={!hasModel} onClick={fit}>
          <IconFit size={24} />
          <span>Adatta</span>
        </button>
        <button className="m-btn col" disabled={!hasModel} onClick={nextView}>
          <IconCube size={24} />
          <span>Vista</span>
        </button>
        <button className="m-btn col" disabled={!hasModel} onClick={nextMode}>
          <ModeIcon size={24} />
          <span>Aspetto</span>
        </button>
        <button className="m-btn col" disabled={!model} onClick={openInfo}>
          <IconInfo size={24} />
          <span>Info</span>
        </button>
      </nav>

      {sheet && model && (
        <div className="m-backdrop" onClick={() => setSheet(false)}>
          <div className="m-sheet" onClick={(e) => e.stopPropagation()}>
            <h2>{model.name}</h2>
            <dl>
              <dt>Formato</dt>
              <dd>{model.m.format}</dd>
              {stats && (
                <>
                  <dt>Dimensioni</dt>
                  <dd>
                    {num(stats.size.x)} × {num(stats.size.y)} × {num(stats.size.z)} mm
                  </dd>
                  <dt>Parti</dt>
                  <dd>{stats.parts.toLocaleString('it-IT')}</dd>
                  <dt>Triangoli</dt>
                  <dd>{stats.triangles.toLocaleString('it-IT')}</dd>
                </>
              )}
              <dt>Unità del file</dt>
              <dd>{model.m.units}</dd>
            </dl>
            {model.m.warnings.map((w, i) => (
              <p key={i} className="m-warn">
                {w}
              </p>
            ))}
            <button className="m-big" onClick={() => setSheet(false)}>
              Chiudi
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
