// Performance: live CPU / GPU / memory meters, graphics settings and the system check.
import { useEffect, useRef, useState } from 'react';
import { sysUsage, gfxGet, gfxSet, appRestart, isDesktop, type SysAudit, type SysUsage, type GpuMode } from '../platform';
import type { LightLevel } from '../viewer/Viewer';
import { IconClose, IconGear } from './Icons';

export const LIGHT_LEVELS: { id: LightLevel; name: string; desc: string }[] = [
  { id: 0, name: 'Essenziale', desc: 'solo luce diffusa · leggerissima, per PC modesti o modelli enormi' },
  { id: 1, name: 'Standard', desc: 'luci da studio semplici · leggera' },
  { id: 2, name: 'Studio', desc: 'riflessi d’ambiente su tutti i materiali · media' },
  { id: 3, name: 'Studio con ombre', desc: 'riflessi e ombre proiettate · pesante per la scheda grafica' },
];

export const GPU_MODES: { id: GpuMode; name: string; desc: string }[] = [
  { id: 'high', name: 'Scheda più potente (consigliata)', desc: 'usa l’accelerazione della scheda grafica dedicata, se c’è' },
  { id: 'low', name: 'Scheda a basso consumo', desc: 'la grafica integrata: meno calore e batteria, meno prestazioni' },
  { id: 'soft', name: 'Disattivata (solo processore)', desc: 'nessuna accelerazione: molto più lenta, solo in caso di problemi con i driver' },
];

/** settings the program suggests for this PC */
export function recommend(a: SysAudit | null, gpuRenderer: string, software: boolean): { light: LightLevel; scale: number; gpu: GpuMode; why: string } {
  if (software) return { light: 0, scale: 0.75, gpu: 'high', why: 'La grafica non è accelerata: conviene la luce essenziale e una risoluzione ridotta.' };
  const name = `${gpuRenderer} ${a?.gpus.map((g) => g.name).join(' ') ?? ''}`;
  const discrete = /nvidia|geforce|quadro|rtx|radeon(?!.*graphics)|radeon rx|arc a|arc b/i.test(name);
  const vram = Math.max(0, ...(a?.gpus.map((g) => g.vramGb) ?? [0]));
  const ram = a?.ramGb ?? 8;
  const cores = a?.cores ?? 4;
  if (discrete && vram >= 4 && ram >= 15 && cores >= 8) return { light: 3, scale: 1, gpu: 'high', why: 'Scheda grafica dedicata e memoria abbondante: puoi usare la qualità massima.' };
  if ((discrete || vram >= 2) && ram >= 8) return { light: 2, scale: 1, gpu: 'high', why: 'Buona scheda grafica: riflessi da studio senza ombre.' };
  if (ram >= 8) return { light: 1, scale: 1, gpu: 'high', why: 'Grafica integrata: luci standard per restare fluido.' };
  return { light: 0, scale: 0.75, gpu: 'high', why: 'Poca memoria: luce essenziale e risoluzione ridotta per non bloccare il sistema.' };
}

/** small CPU / GPU / memory meters with a short history, for the status bar */
export function UsageMeters() {
  const [u, setU] = useState<SysUsage | null>(null);
  const hist = useRef<{ cpu: number[]; gpu: number[]; mem: number[] }>({ cpu: [], gpu: [], mem: [] });
  useEffect(() => {
    if (!isDesktop) return;
    let alive = true;
    const tick = async () => {
      const v = await sysUsage().catch(() => null);
      if (!alive || !v) return;
      const h = hist.current;
      const push = (a: number[], x: number) => {
        a.push(x);
        if (a.length > 40) a.shift();
      };
      push(h.cpu, v.cpu);
      push(h.gpu, v.gpu ?? 0);
      push(h.mem, v.mem);
      setU(v);
    };
    tick();
    const t = setInterval(tick, 1500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, []);
  if (!isDesktop || !u) return null;
  const meter = (label: string, value: number | null, data: number[], color: string, title: string) => {
    const w = 46, h = 14;
    const pts = data.map((d, i) => `${(i / 39) * w},${h - (d / 100) * h}`).join(' ');
    const hot = (value ?? 0) > 85;
    return (
      <span className={`meter${hot ? ' hot' : ''}`} title={title}>
        <b>{label}</b>
        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`}>
          <rect x={0} y={0} width={w} height={h} rx={2} className="meter-bg" />
          {data.length > 1 && <polyline points={`0,${h} ${pts} ${((data.length - 1) / 39) * w},${h}`} fill={color} fillOpacity={0.25} stroke="none" />}
          {data.length > 1 && <polyline points={pts} fill="none" stroke={color} strokeWidth={1.2} />}
        </svg>
        <span className="meter-val">{value === null ? '—' : `${Math.round(value)}%`}</span>
      </span>
    );
  };
  return (
    <span className="meters">
      {meter('CPU', u.cpu, hist.current.cpu, '#58a6ff', 'Uso del processore (tutto il sistema)')}
      {meter('GPU', u.gpu, hist.current.gpu, '#3fb950', u.gpu === null ? 'Windows non riporta l’uso della scheda grafica' : 'Uso della scheda grafica (motore 3D)')}
      {meter('RAM', u.mem, hist.current.mem, '#d29922', `Memoria: ${u.memUsedGb.toFixed(1)} di ${u.memTotalGb.toFixed(1)} GB`)}
    </span>
  );
}

interface GfxProps {
  light: LightLevel;
  onLight: (l: LightLevel) => void;
  scale: number;
  onScale: (s: number) => void;
  gpuInfo: { renderer: string; software: boolean } | null;
  audit: SysAudit | null;
  onAudit: () => void;
}

/** "Prestazioni e grafica" in the settings */
export function GraphicsSettings({ light, onLight, scale, onScale, gpuInfo, audit, onAudit }: GfxProps) {
  const [gpu, setGpu] = useState<GpuMode>('high');
  const [saved, setSaved] = useState<GpuMode>('high');
  useEffect(() => {
    gfxGet()
      .then((g) => (setGpu(g), setSaved(g)))
      .catch(() => {});
  }, []);
  return (
    <>
      <h3>Prestazioni e grafica</h3>
      <div className="settings-row gfx">
        <div className="muted small">Illuminazione, dalla più leggera alla più pesante per processore e scheda grafica:</div>
        <div className="light-levels">
          {LIGHT_LEVELS.map((l) => (
            <button key={l.id} className={`light-level${light === l.id ? ' on' : ''}`} onClick={() => onLight(l.id)}>
              <span className="lv-bars">
                {[0, 1, 2, 3].map((i) => (
                  <i key={i} className={i <= l.id ? 'on' : ''} />
                ))}
              </span>
              <b>{l.name}</b>
              <span>{l.desc}</span>
            </button>
          ))}
        </div>
        <label className="scale-row">
          <span>
            Risoluzione del disegno 3D: <b>{Math.round(scale * 100)}%</b>
          </span>
          <input type="range" min={0.5} max={1.5} step={0.05} value={scale} onChange={(e) => onScale(+e.target.value)} />
          <span className="muted small">sotto il 100% è più leggera (un po’ meno nitida); sopra è più nitida ma pesa di più. Se il programma rallenta o il PC si blocca, abbassala.</span>
        </label>
        {isDesktop && (
          <>
            <div className="muted small">Accelerazione grafica (scheda video):</div>
            {GPU_MODES.map((m) => (
              <label key={m.id} className="check">
                <input type="radio" checked={gpu === m.id} onChange={() => (setGpu(m.id), gfxSet(m.id))} />
                <span>
                  <b>{m.name}</b> <span className="muted small">— {m.desc}</span>
                </span>
              </label>
            ))}
            {gpu !== saved && (
              <div className="msg warn">
                La scheda scelta vale dal prossimo avvio.{' '}
                <button className="btn small" onClick={() => appRestart()}>
                  Riavvia ora
                </button>
              </div>
            )}
            {gpuInfo && (
              <p className={`hint${gpuInfo.software ? ' warn-text' : ''}`}>
                {gpuInfo.software ? 'Attenzione: ora la grafica NON è accelerata' : 'Ora disegna'}: {gpuInfo.renderer}
              </p>
            )}
            {audit && (
              <p className="hint">
                Questo PC: {audit.cpu} ({audit.cores} thread), {audit.ramGb.toFixed(0)} GB di memoria{audit.gpus.length ? `, ${audit.gpus.map((g) => g.name + (g.vramGb >= 0.5 ? ` ${g.vramGb.toFixed(0)} GB` : '')).join(' + ')}` : ''}.
              </p>
            )}
            <button className="btn small" onClick={onAudit}>
              Analizza il sistema e suggerisci le impostazioni
            </button>
          </>
        )}
      </div>
    </>
  );
}

/** the system check (first start after installing, or from the settings) */
export function AuditDialog({
  audit,
  gpuInfo,
  current,
  onApply,
  onClose,
}: {
  audit: SysAudit | null;
  gpuInfo: { renderer: string; software: boolean } | null;
  current: { light: LightLevel; scale: number };
  onApply: (r: { light: LightLevel; scale: number; gpu: GpuMode }) => void;
  onClose: () => void;
}) {
  const r = recommend(audit, gpuInfo?.renderer ?? '', gpuInfo?.software ?? false);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small" role="dialog" aria-label="Analisi del sistema">
        <div className="modal-head">
          <IconGear />
          <h2>Analisi del sistema</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        <div className="modal-body">
          <p className="lead">Ho controllato il computer per proporti le impostazioni grafiche più alte che può reggere senza bloccarsi.</p>
          <dl className="about">
            <dt>Sistema</dt>
            <dd>{audit?.os ?? '—'}</dd>
            <dt>Processore</dt>
            <dd>
              {audit?.cpu ?? '—'} {audit ? `(${audit.cores} thread)` : ''}
            </dd>
            <dt>Memoria</dt>
            <dd>{audit ? `${audit.ramGb.toFixed(1)} GB` : '—'}</dd>
            <dt>Schede grafiche</dt>
            <dd>{audit?.gpus.length ? audit.gpus.map((g) => `${g.name}${g.vramGb >= 0.5 ? ` (${g.vramGb.toFixed(0)} GB)` : ''}`).join(', ') : '—'}</dd>
            <dt>In uso ora</dt>
            <dd className={gpuInfo?.software ? 'warn-text' : ''}>{gpuInfo ? `${gpuInfo.renderer}${gpuInfo.software ? ' — senza accelerazione' : ''}` : '—'}</dd>
          </dl>
          <h3>Consigliato</h3>
          <ul className="consent-list">
            <li>
              Illuminazione: <b>{LIGHT_LEVELS[r.light].name}</b> (ora: {LIGHT_LEVELS[current.light].name})
            </li>
            <li>
              Risoluzione del disegno 3D: <b>{Math.round(r.scale * 100)}%</b> (ora: {Math.round(current.scale * 100)}%)
            </li>
            <li>
              Accelerazione grafica: <b>{GPU_MODES.find((m) => m.id === r.gpu)!.name}</b>
            </li>
          </ul>
          <p className="hint">{r.why} Puoi cambiare tutto quando vuoi da Impostazioni → Prestazioni e grafica.</p>
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            Tieni le attuali
          </button>
          <button className="btn primary" onClick={() => onApply(r)}>
            Usa le impostazioni consigliate
          </button>
        </div>
      </div>
    </div>
  );
}
