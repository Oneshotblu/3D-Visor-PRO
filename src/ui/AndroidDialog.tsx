import { useState } from 'react';
import { openUrl } from '../platform';
import { REPO_URL } from '../update';
import { IconClose, IconLink } from './Icons';

/** fixed link: always the apk of the latest release */
export const ANDROID_APK_URL = `${REPO_URL}/releases/latest/download/3D-Visor-PRO-Android.apk`;

export function AndroidDialog({ onClose }: { onClose: () => void }) {
  const [copied, setCopied] = useState<'ok' | 'err' | null>(null);
  const copy = () =>
    navigator.clipboard.writeText(ANDROID_APK_URL).then(
      () => setCopied('ok'),
      () => setCopied('err'),
    );

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal small" role="dialog" aria-label="App Android">
        <div className="modal-head">
          <IconLink />
          <h2>App Android</h2>
          <button className="icon-btn" onClick={onClose} title="Chiudi">
            <IconClose />
          </button>
        </div>
        <div className="modal-body android-dl">
          <p className="lead">Inquadra il codice con il telefono per scaricare l’app, oppure apri il link.</p>
          <img className="android-qr" src="./android-qr.png" width={220} height={220} alt="Codice QR per scaricare l’app Android" />
          <div className="row">
            <button className="btn primary small" onClick={() => openUrl(ANDROID_APK_URL)}>
              Apri il link di download
            </button>
            <button className="btn small" onClick={copy}>
              {copied === 'ok' ? 'Link copiato' : 'Copia link'}
            </button>
          </div>
          {copied === 'err' && <p className="hint">Copia non riuscita: {ANDROID_APK_URL}</p>}
          <p className="hint">Sul telefono consenti l’installazione da origini sconosciute.</p>
        </div>
        <div className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
}
