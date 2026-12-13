import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { isDesktop, revealInFolder, type AppInfo } from '../platform';
import { pickAsset, type ReleaseInfo } from '../update';
import { APP_VERSION } from '../version';
import { IconClose, IconExport } from './Icons';

interface Props {
  info: ReleaseInfo;
  app: AppInfo | null;
  onClose: () => void;
}

const mb = (b: number) => `${new Intl.NumberFormat('it-IT', { maximumFractionDigits: 1 }).format(b / 1024 / 1024)} MB`;

export function UpdateDialog({ info, app, onClose }: Props) {
  const portable = app?.mode === 'portable';
  const asset = pickAsset(info, portable);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const isSetup = !!asset && /setup|install/i.test(asset.name);

  useEffect(() => {
    if (!isDesktop) return;
    let un = () => {};
    import('@tauri-apps/api/event').then(({ listen }) =>
      listen<[number, number]>('update-progress', (e) => setProgress({ done: e.payload[0], total: e.payload[1] })).then((u) => (un = u)),
    );
    return () => un();
  }, []);

  const download = async () => {
    if (!asset) return;
    setErr(null);
    setProgress({ done: 0, total: asset.size });
    try {
      const path = await invoke<string>('download_update', { url: asset.url, fileName: asset.name });
      setSaved(path);
    } catch (e) {
      setErr(String(e));
      setProgress(null);
    }
  };

  const pct = progress && progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  const date = info.published ? new Date(info.published).toLocaleDateString('it-IT', { dateStyle: 'long' }) : '';

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && !progress && onClose()}>
      <div className="modal small" role="dialog" aria-label="Aggiornamento disponibile">
        <div className="modal-head">
          <IconExport />
          <h2>Aggiornamento disponibile</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        <div className="modal-body update">
          <div className="upd-versions">
            <span>
              Installata: <b>{APP_VERSION}</b>
            </span>
            <span className="arrow">→</span>
            <span className="new">
              Nuova: <b>{info.version}</b>
            </span>
          </div>
          <p className="muted small">
            «{info.title}»{date ? ` · pubblicata il ${date}` : ''}
          </p>
          {info.notes && <div className="upd-notes">{info.notes}</div>}
          {asset ? (
            <p className="small">
              File: {asset.name} ({mb(asset.size)}){portable && isSetup ? ' — è un programma di installazione: la versione portatile non è nella release.' : ''}
            </p>
          ) : (
            <p className="small">Questa release non contiene un file .exe da scaricare: apri la pagina su GitHub.</p>
          )}
          {progress && !saved && (
            <div className="upd-progress">
              <div className="bar">
                <div style={{ width: `${pct}%` }} />
              </div>
              <span className="small">
                {mb(progress.done)}
                {progress.total ? ` di ${mb(progress.total)}` : ''}
              </span>
            </div>
          )}
          {saved && (
            <div className="msg ok">
              Scaricato in: {saved}
              {isSetup ? ' — premi «Installa ora»: il programma si chiude e parte l’installazione.' : ' — puoi chiudere questo programma e avviare il nuovo file.'}
            </div>
          )}
          {err && <div className="msg err">Download non riuscito: {err}</div>}
        </div>
        <div className="modal-foot">
          <a className="btn ghost" href={info.page} target="_blank" rel="noreferrer" onClick={(e) => isDesktop && (e.preventDefault(), invoke('open_folder', { path: info.page }))}>
            Pagina su GitHub
          </a>
          {isDesktop && asset && !saved && (
            <button className="btn danger" onClick={download} disabled={!!progress}>
              {progress ? `Scarico… ${pct}%` : isSetup ? 'Scarica e installa' : 'Scarica la nuova versione'}
            </button>
          )}
          {saved && isSetup && (
            <button className="btn danger" onClick={() => invoke('run_installer', { path: saved }).catch((e) => setErr(String(e)))}>
              Installa ora
            </button>
          )}
          {saved && !isSetup && (
            <button className="btn primary" onClick={() => revealInFolder(saved)}>
              Mostra nella cartella
            </button>
          )}
          {!isDesktop && asset && (
            <a className="btn danger" href={asset.url}>
              Scarica
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
