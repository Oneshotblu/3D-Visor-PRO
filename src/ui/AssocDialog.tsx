import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { FORMATS } from '../loaders';
import { assocApply, assocStatus, isDesktop, openDefaultAppsSettings, shotDir, setShotDir, pickFolder, openFolder, thumbsStatus, thumbsApply, THUMB_EXTS, THUMB_DRAWN, type AppInfo, type AssocEntry } from '../platform';
import { SHORTCUT_GROUPS } from '../shortcuts';
import type { UpdateState } from '../update';
import { APP_VERSION } from '../version';
import { AndroidDialog } from './AndroidDialog';
import { IconClose, IconGear, IconLink } from './Icons';

interface Props {
  info: AppInfo | null;
  firstRun: boolean;
  onClose: () => void;
  onApplied?: (message: string) => void;
  light: boolean;
  onLight: (v: boolean) => void;
  bg: { color: string | null; gradient: boolean };
  onBg: (v: { color: string | null; gradient: boolean }) => void;
  update: UpdateState;
  onCheckUpdate: () => void;
  onOpenUpdate: () => void;
  graphics?: ReactNode; // "Prestazioni e grafica"
}

const BG_PRESETS: { name: string; color: string }[] = [
  { name: 'Bianco', color: '#ffffff' },
  { name: 'Grigio chiaro', color: '#d8dde3' },
  { name: 'Grigio', color: '#7a8591' },
  { name: 'Antracite', color: '#2a3038' },
  { name: 'Nero', color: '#000000' },
  { name: 'Blu notte', color: '#12243d' },
  { name: 'Verde scuro', color: '#16302a' },
];

const GROUPS = ['CAD', 'SolidWorks', 'SolidCraft', 'Mesh', 'Documento'] as const;
const GROUP_LABEL: Record<string, string> = { CAD: 'CAD neutri', SolidWorks: 'SolidWorks ed eDrawings', SolidCraft: 'SolidCraft', Mesh: 'Mesh e stampa 3D', Documento: 'Documenti' };

export function AssocDialog({ info, firstRun, onClose, onApplied, light, onLight, bg, onBg, update, onCheckUpdate, onOpenUpdate, graphics }: Props) {
  const exts = useMemo(() => FORMATS.map((f) => f.ext), []);
  const [status, setStatus] = useState<Record<string, AssocEntry>>({});
  const [want, setWant] = useState<Record<string, boolean>>({});
  // installed for all users: start on that choice, so the ticks show what is registered
  const [scope, setScope] = useState<'user' | 'machine'>(info?.mode === 'machine' ? 'machine' : 'user');
  const [thumbHas, setThumbHas] = useState<Record<string, boolean>>({});
  const [thumbWant, setThumbWant] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<string[]>([]);
  const [showAndroid, setShowAndroid] = useState(false);
  const [dir, setDir] = useState(shotDir());
  const chooseDir = async () => {
    const d = await pickFolder('Cartella in cui salvare le immagini');
    if (d) {
      setShotDir(d);
      setDir(d);
    }
  };

  const refresh = async (keepWant = false, sc = scope) => {
    if (!isDesktop) return;
    const list = await assocStatus(exts);
    const map: Record<string, AssocEntry> = {};
    list.forEach((e) => (map[e.ext] = e));
    setStatus(map);
    const th = await thumbsStatus(THUMB_EXTS);
    const tm: Record<string, boolean> = {};
    THUMB_EXTS.forEach((e, i) => (tm[e] = th[i]));
    setThumbHas(tm);
    if (!keepWant) setThumbWant(tm);
    if (!keepWant) {
      const w: Record<string, boolean> = {};
      list.forEach((e) => (w[e.ext] = sc === 'machine' ? e.machine : e.user));
      // first run: suggest only the formats that no other program opens in Windows
      if (firstRun && list.every((e) => !e.user && !e.machine)) list.forEach((e) => (w[e.ext] = e.isDefault || !e.current));
      setWant(w);
    }
  };

  useEffect(() => {
    refresh().catch((e) => setMsg({ kind: 'err', text: String(e) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const changeScope = (s: 'user' | 'machine') => {
    setScope(s);
    const w: Record<string, boolean> = {};
    exts.forEach((e) => (w[e] = s === 'machine' ? !!status[e]?.machine : !!status[e]?.user));
    setWant(w);
  };

  const apply = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const has = (e: string) => (scope === 'machine' ? !!status[e]?.machine : !!status[e]?.user);
      const enable = exts.filter((e) => want[e]);
      const disable = exts.filter((e) => !want[e] && has(e));
      const r = await assocApply(enable, disable, scope);
      // Explorer thumbnails (current user)
      const tOn = THUMB_EXTS.filter((e) => thumbWant[e] && !thumbHas[e]);
      const tOff = THUMB_EXTS.filter((e) => !thumbWant[e] && thumbHas[e]);
      if (tOn.length || tOff.length) await thumbsApply(tOn, tOff);
      if (r.ok) {
        // done: back to the program; Windows' own page opens only when it must confirm something
        if (r.needsConfirm.length) {
          await openDefaultAppsSettings();
          onApplied?.(`Impostazioni applicate. Windows chiede una conferma per ${r.needsConfirm.map((e) => '.' + e).join(', ')}: scegli «3D Visor PRO» nella pagina che si è aperta.`);
        } else onApplied?.(r.message);
        onClose();
        return;
      }
      setConfirm(r.needsConfirm);
      setMsg({ kind: 'err', text: r.message });
      await refresh(true);
    } catch (e) {
      setMsg({ kind: 'err', text: String(e) });
    } finally {
      setBusy(false);
    }
  };

  const setAll = (v: boolean) => {
    const w: Record<string, boolean> = {};
    exts.forEach((e) => (w[e] = v));
    setWant(w);
  };

  const ver = info?.version ?? APP_VERSION;
  const when = update.checkedAt ? new Date(update.checkedAt).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) : null;
  const general = (
    <>
      <div className="product settings-row">
        <img src="./logo.png" alt="" />
        <div>
          <b>3D Visor PRO</b>
          <span>
            Versione {ver}
            {info ? ` · ${info.mode === 'portable' ? 'portatile' : info.mode === 'machine' ? 'installato per tutti gli utenti' : 'installato per l’utente corrente'}` : ' · anteprima web'}
          </span>
        </div>
      </div>
      <h3>Aggiornamenti</h3>
      <div className="settings-row">
        <p>
          {update.status === 'checking' && 'Verifica in corso…'}
          {update.status === 'idle' && 'Non ancora verificato.'}
          {update.status === 'latest' &&
            (update.latest && update.latest.version !== ver
              ? `Il programma è aggiornato (${ver}). L’ultima versione pubblicata su GitHub è la ${update.latest.version}.`
              : `Il programma è aggiornato: la ${ver} è l’ultima versione pubblicata.`)}
          {update.status === 'available' && update.latest && `È disponibile la versione ${update.latest.version}.`}
          {update.status === 'error' && `Impossibile verificare: ${update.error}. Controlla la connessione a Internet.`}
          {when && update.status !== 'checking' && <span className="muted"> Ultima verifica: {when}.</span>}
        </p>
        <div className="row">
          <button className="btn small" onClick={onCheckUpdate} disabled={update.status === 'checking'}>
            Cerca aggiornamenti
          </button>
          {update.status === 'available' && update.latest && (
            <button className="btn small primary" onClick={onOpenUpdate}>
              Scarica la versione {update.latest.version}
            </button>
          )}
        </div>
      </div>
      <h3>App Android</h3>
      <div className="settings-row">
        <p>Versione semplificata per telefono, solo visualizzatore.</p>
        <div className="row">
          <button className="btn small" onClick={() => setShowAndroid(true)}>
            Scarica l’app Android…
          </button>
        </div>
      </div>
      <h3>Aspetto</h3>
      <div className="row settings-row">
        <button className={`chip${!light ? ' on' : ''}`} onClick={() => onLight(false)}>
          Scuro
        </button>
        <button className={`chip${light ? ' on' : ''}`} onClick={() => onLight(true)}>
          Chiaro
        </button>
      </div>
      <h3>Colore di sfondo</h3>
      <div className="settings-row">
        <div className="row bg-swatches">
          <button className={`swatch auto${!bg.color ? ' on' : ''}`} onClick={() => onBg({ ...bg, color: null })} title="Segue il tema scuro o chiaro">
            Automatico
          </button>
          {BG_PRESETS.map((p) => (
            <button key={p.color} className={`swatch${bg.color === p.color ? ' on' : ''}`} style={{ background: p.color }} onClick={() => onBg({ ...bg, color: p.color })} title={p.name} aria-label={p.name} />
          ))}
          <label className={`swatch custom${bg.color && !BG_PRESETS.some((p) => p.color === bg.color) ? ' on' : ''}`} title="Scegli un colore qualsiasi">
            <input type="color" value={bg.color ?? '#2a3038'} onChange={(e) => onBg({ ...bg, color: e.target.value })} />
            Altro…
          </label>
        </div>
        {bg.color && (
          <label className="check">
            <input type="checkbox" checked={bg.gradient} onChange={(e) => onBg({ ...bg, gradient: e.target.checked })} />
            Leggera sfumatura
          </label>
        )}
        <p className="hint">Il colore resta memorizzato e viene usato anche nelle immagini salvate.</p>
      </div>
      {graphics}
      <h3>Immagini salvate</h3>
      {isDesktop ? (
        <div className="shot-dir settings-row">
          <label className="check">
            <input type="radio" checked={!dir} onChange={() => (setShotDir(''), setDir(''))} />
            Chiedi ogni volta dove salvare
          </label>
          <label className="check">
            <input type="radio" checked={!!dir} onChange={() => (dir ? null : chooseDir())} />
            Salva sempre in questa cartella:
          </label>
          <div className="row">
            <span className={`dir-path${dir ? '' : ' muted'}`} title={dir}>
              {dir || 'nessuna cartella scelta'}
            </span>
            <button className="btn small" onClick={chooseDir}>
              Scegli cartella…
            </button>
            {dir && (
              <button className="btn small" onClick={() => openFolder(dir)}>
                Apri
              </button>
            )}
          </div>
          <p className="hint">Il nome del file è quello del modello più data e ora, per esempio «Supporto_2026-11-24_10-30-05.png».</p>
        </div>
      ) : (
        <p className="hint settings-row">Nell’anteprima web le immagini vanno nella cartella Download del browser.</p>
      )}
    </>
  );

  const shortcuts = (
    <>
      <h3 className="mt">Scorciatoie da tastiera</h3>
      <div className="shortcuts">
        {SHORTCUT_GROUPS.map((g) => (
          <div className="sc-group" key={g.title}>
            <h4>{g.title}</h4>
            {g.items.map((it) => (
              <div className="sc-row" key={it.action}>
                <span className="sc-keys">
                  {it.keys.map((k, i) => (
                    <span key={k}>
                      {i > 0 && <span className="muted"> o </span>}
                      <kbd>{k}</kbd>
                    </span>
                  ))}
                </span>
                <span className="sc-action">{it.action}</span>
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  );

  return (
    <>
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="Associazioni file">
        <div className="modal-head">
          {firstRun ? <IconLink /> : <IconGear />}
          <h2>{firstRun ? 'Apri sempre con 3D Visor PRO' : 'Impostazioni'}</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        {!isDesktop ? (
          <div className="modal-body">
            {!firstRun && general}
            <h3>Tipi di file</h3>
            <p>Le associazioni dei file si impostano dal programma installato su Windows. In questa anteprima nel browser non sono disponibili.</p>
            {!firstRun && shortcuts}
          </div>
        ) : (
          <div className="modal-body">
            {!firstRun && general}
            {!firstRun && <h3>Tipi di file</h3>}
            {firstRun && <p className="lead">Benvenuto! Scegli quali tipi di file vuoi aprire sempre con questo visualizzatore con un doppio clic. Puoi cambiare idea quando vuoi da Impostazioni.</p>}
            {!firstRun && <p className="lead">Spunta i tipi di file da aprire sempre con questo visualizzatore. Ogni estensione è indipendente dalle altre.</p>}
            <div className="scope">
              <label className={scope === 'user' ? 'on' : ''}>
                <input type="radio" checked={scope === 'user'} onChange={() => changeScope('user')} />
                <b>Solo per me</b>
                <span>Non servono permessi di amministratore</span>
              </label>
              <label className={scope === 'machine' ? 'on' : ''}>
                <input type="radio" checked={scope === 'machine'} onChange={() => changeScope('machine')} />
                <b>Per tutti gli utenti del PC</b>
                <span>Windows chiederà il permesso di amministratore</span>
              </label>
            </div>
            {info?.mode === 'portable' && <p className="hint">Stai usando la versione portatile: le associazioni puntano a questo file .exe. Se lo sposti, riapri questa finestra e premi di nuovo «Applica».</p>}
            <div className="assoc-tools">
              <label className="check select-all">
                <input
                  type="checkbox"
                  checked={exts.every((e) => want[e])}
                  ref={(el) => {
                    if (el) el.indeterminate = exts.some((e) => want[e]) && !exts.every((e) => want[e]);
                  }}
                  onChange={(e) => setAll(e.target.checked)}
                />
                <b>Seleziona tutto</b>
              </label>
              <button className="link" onClick={() => setAll(false)}>Nessuno</button>
              <div className="grow" />
              <label className="check select-all" title="Mostra in Esplora file un’anteprima del modello al posto dell’icona (solo per il tuo utente)">
                <input
                  type="checkbox"
                  checked={THUMB_EXTS.every((e) => thumbWant[e])}
                  ref={(el) => {
                    if (el) el.indeterminate = THUMB_EXTS.some((e) => thumbWant[e]) && !THUMB_EXTS.every((e) => thumbWant[e]);
                  }}
                  onChange={(e) => {
                    const w: Record<string, boolean> = {};
                    THUMB_EXTS.forEach((x) => (w[x] = e.target.checked));
                    setThumbWant(w);
                  }}
                />
                <b>Miniature in Esplora file</b>
              </label>
            </div>
            <div className="assoc-grid">
              {GROUPS.map((g) => (
                <div className="assoc-group" key={g}>
                  <h3>{GROUP_LABEL[g]}</h3>
                  {FORMATS.filter((f) => f.group === g).map((f) => {
                    const st = status[f.ext];
                    return (
                      <label className="assoc-row" key={f.ext}>
                        <input type="checkbox" checked={!!want[f.ext]} onChange={(e) => setWant({ ...want, [f.ext]: e.target.checked })} />
                        <span className="ext">.{f.ext}</span>
                        <span className="desc">{f.label}</span>
                        <span
                          className={`state ${st?.isDefault ? 'ours' : st?.current ? 'other' : 'none'}`}
                          title={st && !st.isDefault && (st.user || st.machine) ? 'Registrato, ma un altro programma ha lasciato la sua scelta per il tuo utente: premi «Applica» per tornare a 3D Visor PRO' : undefined}
                        >
                          {st ? (st.isDefault ? 'Si apre con 3D Visor PRO' : st.current ? `${st.user || st.machine ? '⚠ ' : ''}Ora: ${st.current}` : 'Nessun programma') : '…'}
                        </span>
                        {THUMB_EXTS.includes(f.ext) ? (
                          <span
                            className={`thumb-tg${thumbWant[f.ext] ? ' on' : ''}`}
                            role="checkbox"
                            aria-checked={!!thumbWant[f.ext]}
                            title={
                              THUMB_DRAWN.includes(f.ext)
                                ? 'Miniatura in Esplora file, disegnata dal modello'
                                : 'Miniatura in Esplora file: compare dopo aver aperto il file almeno una volta con 3D Visor PRO'
                            }
                            onClick={(e) => {
                              e.preventDefault();
                              setThumbWant({ ...thumbWant, [f.ext]: !thumbWant[f.ext] });
                            }}
                          >
                            Miniatura
                          </span>
                        ) : (
                          <span className="thumb-tg off" title="Le miniature dei 3MF le mostra già Windows (o lo slicer installato)">
                            Windows
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              ))}
            </div>
            <p className="hint">
              Miniature: STL, OBJ, PLY, GLB e Blender vengono disegnati subito; STEP, IGES, SolidWorks, eDrawings ed EPUB mostrano l’immagine salvata l’ultima volta che li hai aperti con
              3D Visor PRO. Valgono per il tuo utente; se Esplora file mostra ancora le icone, chiudi e riapri la cartella.
            </p>
            {msg && <div className={`msg ${msg.kind}`}>{msg.text}</div>}
            {confirm.length > 0 && (
              <div className="msg warn">
                Windows protegge la scelta fatta in passato per {confirm.map((e) => '.' + e).join(', ')}. Apri le impostazioni di Windows, scegli «3D Visor PRO» per questi tipi e conferma: basta farlo una volta.
                <div>
                  <button className="btn small" onClick={() => openDefaultAppsSettings()}>
                    Apri «App predefinite» di Windows
                  </button>
                </div>
              </div>
            )}
            {!firstRun && shortcuts}
          </div>
        )}
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            {firstRun ? 'Più tardi' : 'Chiudi'}
          </button>
          {isDesktop && (
            <button className="btn primary" onClick={apply} disabled={busy}>
              {busy ? 'Applico…' : 'Applica'}
            </button>
          )}
        </div>
      </div>
    </div>
    {showAndroid && <AndroidDialog onClose={() => setShowAndroid(false)} />}
    </>
  );
}
