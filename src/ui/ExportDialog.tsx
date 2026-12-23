import { useMemo, useState } from 'react';
import type * as THREE from 'three';
import { writeStep, writeStl } from '../export';
import { clean3mf, writeNew3mf, type CleanOptions } from '../threemf';
import { saveBytes, isDesktop } from '../platform';
import type { Viewer } from '../viewer/Viewer';
import { IconClose, IconExportOut } from './Icons';

interface Props {
  viewer: Viewer;
  title: string; // model file name without extension
  selected: THREE.Object3D | null;
  exactStep?: Uint8Array;
  source3mf?: Uint8Array;
  sourceFormat: string;
  onClose: () => void;
  onDone: (msg: string) => void;
  /** save a 3D Visor PRO project (model + measures + drawing); returns the path, '' in the browser, null if cancelled */
  onSaveProject?: () => Promise<string | null>;
  hasDrawing?: boolean;
  /** open the Sezione DXF dialog (this one closes) */
  onSectionDxf?: () => void;
}

const nf = new Intl.NumberFormat('it-IT');

export function ExportDialog({ viewer, title, selected, exactStep, source3mf, sourceFormat, onClose, onDone, onSaveProject, hasDrawing, onSectionDxf }: Props) {
  const [format, setFormat] = useState<'step' | 'stl' | '3mf' | 'project' | 'sectiondxf'>(source3mf ? '3mf' : 'step');
  // reoriented model: the files and the exact STEP of the original keep the old position, so they start unticked
  const oriented = viewer.isOriented();
  const [fromOriginal, setFromOriginal] = useState(!oriented);
  const [clean, setClean] = useState<CleanOptions>({ metadata: true, slicer: true, thumbnails: true });
  const [what, setWhat] = useState<'all' | 'sel'>('all');
  const [onlyVisible, setOnlyVisible] = useState(true);
  const [exact, setExact] = useState(!!exactStep && !oriented);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const canExact = format === 'step' && what === 'all' && !!exactStep;
  const useExact = canExact && exact;
  const canClean = format === '3mf' && what === 'all' && !!source3mf;
  const useClean = canClean && fromOriginal;
  const preview = useMemo(() => (useClean ? clean3mf(source3mf!, clean) : null), [useClean, source3mf, clean]);
  const target = what === 'sel' ? selected : null;
  const bodies = useMemo(() => viewer.exportBodies(target, onlyVisible), [viewer, target, onlyVisible]);
  const tris = bodies.reduce((n, b) => n + b.positions.length / 9, 0);
  const safe = (s: string) => s.replace(/[\\/:*?"<>|]+/g, '_');
  const name = safe(what === 'sel' && selected ? selected.name || title : title);

  const run = async () => {
    if (format === 'sectiondxf') {
      onSectionDxf?.();
      onClose();
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      await new Promise((r) => setTimeout(r, 30));
      if (format === 'project') {
        const path = await onSaveProject!();
        if (path === null) {
          setBusy(false);
          return;
        }
        onDone(path ? `Progetto salvato: ${path}` : 'Progetto scaricato');
        onClose();
        return;
      }
      let bytes: Uint8Array;
      if (format === 'stl') bytes = writeStl(bodies, name);
      else if (format === '3mf') bytes = useClean ? preview!.bytes : writeNew3mf(bodies);
      else if (useExact) bytes = exactStep!;
      else bytes = new TextEncoder().encode(writeStep(bodies, name));
      const ext = format;
      const filters = { stl: { name: 'STL', extensions: ['stl'] }, step: { name: 'STEP', extensions: ['step', 'stp'] }, '3mf': { name: '3MF', extensions: ['3mf'] } };
      const path = await saveBytes(`${name}${useClean ? '_pulito' : ''}.${ext}`, bytes, filters[format]);
      if (path === null) {
        setBusy(false);
        return;
      }
      onDone(path ? `Salvato: ${path}` : 'File esportato scaricato');
      onClose();
    } catch (e) {
      setErr(String((e as Error).message || e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small" role="dialog" aria-label="Esporta">
        <div className="modal-head">
          <IconExportOut />
          <h2>Esporta</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        <div className="modal-body export">
          <h3>Formato</h3>
          <div className="row">
            <button className={`chip${format === 'step' ? ' on' : ''}`} onClick={() => setFormat('step')}>
              STEP (.step)
            </button>
            <button className={`chip${format === 'stl' ? ' on' : ''}`} onClick={() => setFormat('stl')}>
              STL (.stl)
            </button>
            <button className={`chip${format === '3mf' ? ' on' : ''}`} onClick={() => setFormat('3mf')}>
              3MF (.3mf)
            </button>
            {onSectionDxf && (
              <button className={`chip${format === 'sectiondxf' ? ' on' : ''}`} onClick={() => setFormat('sectiondxf')} title="Una sezione del modello come disegno DXF, con linee, archi e cerchi">
                Sezione DXF (.dxf)
              </button>
            )}
            {onSaveProject && (
              <button className={`chip${format === 'project' ? ' on' : ''}`} onClick={() => setFormat('project')} title="Il file di lavoro di 3D Visor PRO">
                Progetto 3D Visor PRO (.3dvp)
              </button>
            )}
          </div>
          {format === 'sectiondxf' ? (
            <div className="hint">
              Taglia il modello con un piano (XY, XZ, YZ o quello di una faccia) e salva il contorno come DXF: linee, archi e cerchi veri, fori su un layer a parte, anche più sezioni in un file ZIP.
            </div>
          ) : format === 'project' ? (
            <div className="hint">
              Salva in un unico file il modello originale con le quote prese nel visualizzatore, materiali, colori, parti nascoste o spostate
              {hasDrawing ? ' e la messa in tavola (viste, quote, note, scala e formato)' : ' (la messa in tavola, se la elabori, viene salvata anche lei)'}. Si riapre con 3D Visor PRO
              esattamente com’era.
            </div>
          ) : (
            <>
          <h3>Cosa esportare</h3>
          <div className="row">
            <button className={`chip${what === 'all' ? ' on' : ''}`} onClick={() => setWhat('all')}>
              Tutto il modello
            </button>
            <button className={`chip${what === 'sel' ? ' on' : ''}`} disabled={!selected} onClick={() => setWhat('sel')} title={selected ? undefined : 'Seleziona prima una parte'}>
              Solo la selezione{selected ? ` (${selected.name || 'senza nome'})` : ''}
            </button>
          </div>
          <label className="check">
            <input type="checkbox" checked={onlyVisible} onChange={(e) => setOnlyVisible(e.target.checked)} disabled={useExact || useClean} />
            Solo le parti visibili
          </label>
          {canExact && (
            <label className="check">
              <input type="checkbox" checked={exact} onChange={(e) => setExact(e.target.checked)} />
              Geometria esatta (STEP originale, facce curve vere)
            </label>
          )}
          {canClean && (
            <div className="clean-box">
              <label className="check">
                <input type="checkbox" checked={fromOriginal} onChange={(e) => setFromOriginal(e.target.checked)} />
                <span>
                  <b>Parti dal 3MF originale e puliscilo</b> (geometria, oggetti e posizioni restano identici)
                </span>
              </label>
              {fromOriginal && (
                <div className="clean-opts">
                  <label className="check">
                    <input type="checkbox" checked={clean.metadata} onChange={(e) => setClean({ ...clean, metadata: e.target.checked })} />
                    Dati personali e descrittivi (autore, titolo, descrizione, date, licenza, programma)
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={clean.slicer} onChange={(e) => setClean({ ...clean, slicer: e.target.checked })} />
                    Impostazioni dello slicer (profili, piatti, G-code, percorsi dei file)
                  </label>
                  <label className="check">
                    <input type="checkbox" checked={clean.thumbnails} onChange={(e) => setClean({ ...clean, thumbnails: e.target.checked })} />
                    Miniature e immagini di anteprima
                  </label>
                  {preview && (
                    <p className="hint">
                      Verranno tolti {preview.report.removedFiles.length} file e {preview.report.removedMetadata.length} metadati
                      {preview.report.removedMetadata.length ? ` (${[...new Set(preview.report.removedMetadata)].slice(0, 8).join(', ')}${new Set(preview.report.removedMetadata).size > 8 ? '…' : ''})` : ''}. Dimensione: {nf.format(Math.round(source3mf!.length / 1024))} KB → {nf.format(Math.round(preview.bytes.length / 1024))} KB.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          {oriented && (
            <div className={`hint${useExact || useClean ? ' warn-text' : ''}`}>
              Il modello è stato riorientato: si esporta nella nuova posizione.
              {useExact || useClean ? ' Il file originale (STEP esatto o 3MF da pulire) resta nella posizione di partenza: togli la spunta per esportare l’orientamento nuovo.' : ''}
            </div>
          )}
          <div className="hint">
            {useClean
              ? 'Le parti spostate nella vista non vengono applicate: il file pulito mantiene la disposizione originale.'
              : format === '3mf'
                ? `Nuovo 3MF in millimetri: ${nf.format(bodies.length)} oggetti, ${nf.format(tris)} triangoli, nessun dato aggiuntivo.`
                : useExact
              ? 'Il file STEP conserva superfici e spigoli esatti del modello originale.'
              : format === 'step'
                ? `STEP a faccette: ${nf.format(bodies.length)} corpi solidi fatti da ${nf.format(tris)} triangoli piani. Si apre in tutti i CAD; le superfici curve restano sfaccettate come nella vista.`
                : `STL binario in millimetri: ${nf.format(tris)} triangoli. Le parti spostate vengono salvate nella posizione attuale.`}
          </div>
            </>
          )}
          {!isDesktop && <p className="hint">Nell’anteprima web il file va nella cartella Download.</p>}
          {err && <div className="msg err">{err}</div>}
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            Annulla
          </button>
          <button className="btn primary" onClick={run} disabled={busy || (format !== 'project' && format !== 'sectiondxf' && !useExact && !useClean && tris === 0)}>
            {busy ? 'Salvo…' : format === 'sectiondxf' ? 'Apri Sezione DXF…' : 'Esporta e salva…'}
          </button>
        </div>
      </div>
    </div>
  );
}
