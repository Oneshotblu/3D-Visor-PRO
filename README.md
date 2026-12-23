<p align="center">
  <img src="src-tauri/icons-pro/128x128@2x.png" width="128" alt="3D Visor PRO">
</p>

<h1 align="center">3D Visor PRO</h1>

<p align="center">Visualizzatore 3D per Windows di parti e assiemi CAD e mesh, con misure, sezioni, tavola 2D e distinta in Excel.</p>

<p align="center">
  <a href="https://github.com/Oneshotblu/3D-Visor-PRO/releases/latest"><img src="https://img.shields.io/github/v/release/Oneshotblu/3D-Visor-PRO" alt="Ultima release"></a>
  <img src="https://img.shields.io/github/downloads/Oneshotblu/3D-Visor-PRO/total" alt="Download totali">
  <a href="LICENSE"><img src="https://img.shields.io/badge/licenza-MIT-green" alt="Licenza MIT"></a>
  <img src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6?logo=windows" alt="Windows 10 | 11">
  <img src="https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri" alt="Tauri 2">
  <img src="https://img.shields.io/badge/three.js-r187-black?logo=three.js" alt="three.js r187">
</p>

## Download

Scarica l'ultima versione dalla pagina [Releases](https://github.com/Oneshotblu/3D-Visor-PRO/releases/latest).

- `…Setup.exe`: installazione, per il solo utente o per tutti gli utenti.
- L'altro `.exe`: versione portatile, senza installazione.

Il programma controlla da solo gli aggiornamenti su GitHub all'avvio; puoi anche usare Impostazioni → "Cerca aggiornamenti".

**App Android** (versione semplificata per telefono, solo visualizzatore): scarica l'[APK dell'ultima versione](https://github.com/Oneshotblu/3D-Visor-PRO/releases/latest/download/3D-Visor-PRO-Android.apk) oppure inquadra il codice con il telefono. Sul telefono consenti l'installazione da origini sconosciute.

<p align="center"><img src="assets/android-qr.png" width="180" alt="Codice QR per scaricare l'app Android"></p>

Il programma per Windows mostra lo stesso codice da Impostazioni → "App Android".

## Screenshot

| Schermata iniziale | Vista 3D di un assieme | Tavola 2D generata |
| --- | --- | --- |
| ![Schermata iniziale](docs/screenshots/home.png) | ![Vista 3D di un assieme](docs/screenshots/viewer.png) | ![Tavola 2D generata](docs/screenshots/drawing.png) |

## Formati supportati

| Formato | Estensioni |
| --- | --- |
| CAD neutro | STEP/STP, IGES/IGS, BREP |
| SolidWorks | SLDPRT, SLDASM, SLDDRW (anteprima e mesh di visualizzazione contenute nel file) |
| eDrawings | EPRT, EASM, EDRW |
| Mesh | STL, 3MF, OBJ, PLY, glTF/GLB |
| Blender | `.blend` (se Blender è installato) |
| SolidCraft | `.sc` (conversione con SolidCraft installato; nel browser solo STEP importati o anteprima) |
| Altro | EPUB con modelli 3D, progetto 3D Visor PRO `.3dvp` |

## Funzioni

**Vista**
- Albero della struttura ridimensionabile e navigabile con le frecce
- "Nascondi altri", "Altri trasparenti"
- Sezione con campitura
- Esploso
- Sposta/ruota parti
- Orienta: porta una, due o tre facce piane del solido sui piani XY, XZ, YZ (tasto L); Ctrl+Z e "Orientamento originale" tornano indietro, l'orientamento resta nel progetto e nelle esportazioni
- Assi dei fori
- Squadra graduata 1:1
- Viste standard, prospettiva/ortogonale
- 4 livelli di illuminazione (fino a ombre)
- Screenshot anche su sfondo bianco
- Invio a NinjaSight PRO

**Misure**
- Vertici, spigoli, facce, centri e assi
- Distanze e angoli
- Quote continue progressive o in serie lungo X/Y/Z

**Materiali**
- Libreria di materiali con densità, peso e volume
- Aspetto realistico

**Elabora proiezione (tavola 2D)**
- Viste europee/americane, sezione, isometrica con scala propria
- Linee nascoste e tangenti
- Quote automatiche e manuali, note
- Rotazione del pezzo
- Formati A4/A3 orizzontali e verticali e foglio libero 1:1
- Scale da 1:100 a 1000:1
- Cartiglio con materiale e peso
- Esportazione PDF e DXF 1:1 (archi e cerchi veri, non spezzate)

**Distinta**
- Esportazione in Excel (`.xlsx`) con riepilogo
- Una pagina per sottoassieme
- Elenco per sottoassieme e albero completo con quantità

**Esporta**
- STEP, STL, 3MF (con pulizia dei metadati)
- Progetto `.3dvp` con quote, materiali e tavola
- Sezione DXF: taglio su XY/XZ/YZ o sul piano di una faccia, uscita adattata (linee, archi, cerchi) o come tagliata, unità mm/cm/pollici, più sezioni equidistanti in uno ZIP; si apre da "Esporta sezione DXF…" nel pannello Sezione o da Esporta

**Windows**
- Associazione dei tipi di file (solo per l'utente o per tutti)
- Miniature dei modelli in Esplora file
- Versione portatile
- Analisi del sistema e scelta della scheda grafica
- Misuratori di CPU/GPU/memoria

## Compilare dal sorgente

**Requisiti**
- Windows 10/11
- Node.js 20 o più recente
- Rust stabile con toolchain MSVC (Visual Studio Build Tools)
- WebView2 (già presente in Windows 11)

**Comandi** (in questa cartella)
```bash
npm install
npm run build      # solo l'interfaccia, in dist/
npm run desktop    # DLL delle miniature, versione portatile, installatore NSIS in release/
```

Nota: `npm run desktop` aumenta da solo l'ultimo numero di versione quando i sorgenti cambiano; con la variabile `VISOR_NO_BUMP=1` lo mantiene.

**Prove**
```bash
node --experimental-strip-types --no-warnings scripts/_measuretest.mts
node --experimental-strip-types --no-warnings scripts/_exporttest.mts
node --experimental-strip-types --no-warnings scripts/_bomtest.mts
node --experimental-strip-types --no-warnings scripts/_updatetest.mts
node --experimental-strip-types --no-warnings scripts/_demotest.ts
```

**Pubblicazione di una release**: `Pubblica su GitHub.cmd` (chiede un token GitHub, non lo salva).

## Versione Android

Una versione semplificata per telefono: solo il visualizzatore, in verticale, da usare con le dita (un dito ruota, due dita avvicinano e spostano, doppio tocco adatta alla vista). Ha i pulsanti Apri, Adatta, Vista (iso, fronte, alto, destra), Aspetto (ombreggiato, con spigoli, fil di ferro, trasparente) e Info (dimensioni, parti, triangoli). Si apre anche da altre app (Apri con, Condividi).

**Compilare** (servono l’SDK Android e il JDK di Android Studio; la prima volta Gradle scarica quel che manca)
```bash
npm run android
```
L’APK esce in `release/3D Visor PRO <versione>.apk`, firmato con la chiave di debug. `Pubblica su GitHub.cmd` lo carica nella release come `3D-Visor-PRO-Android.apk`, quindi il link fisso della sezione Download porta sempre all’ultima versione. Va installato a mano sul telefono (Android 8 o più recente), consentendo le origini sconosciute. Il progetto Android è in `android/`, l’interfaccia in `src/mobile/`.

**Cosa non c’è**: misure, sezioni, tavole, esportazione, modifica dei materiali e dell’assieme. I formati `.blend` ed eDrawings si aprono solo con il programma per Windows.

## Struttura del progetto

```
src/         interfaccia React e visualizzatore three.js (viewer/, drawing/, loaders/, ui/)
src-tauri/   programma Windows in Rust (src/, thumbs/ DLL delle miniature, icons-pro/)
public/occt/ lettore STEP/IGES
scripts/     compilazione e prove
```

## Sostieni il progetto

3D Visor PRO è gratuito. Se ti fa risparmiare tempo, puoi sostenerne lo sviluppo:

| PayPal | Satispay |
|---|---|
| <img src="assets/paypal-qr.png" width="180" alt="PayPal"> | <img src="assets/satispay-qr.png" width="180" alt="Satispay"> |

## Licenza

Il codice del programma è distribuito con licenza MIT (vedi [LICENSE](LICENSE)). I componenti di terze parti mantengono le proprie licenze:

| Componente | Licenza |
| --- | --- |
| OpenCascade e occt-import-js | LGPL 2.1 (testi in `public/occt/`) |
| edrawings-kit / hsf-core | Apache 2.0 |
| three.js | MIT |
| three-mesh-bvh | MIT |
| React | MIT |
| Tauri | MIT o Apache 2.0 |
| fflate e fzstd | MIT |
| cfb | Apache 2.0 |

## Marchi

SOLIDWORKS ed eDrawings sono marchi di Dassault Systèmes; Blender è un marchio della Blender Foundation. Progetto indipendente, non affiliato; i file vengono letti solo per interoperabilità e non vengono mai modificati. Misure e pesi sono indicativi: verificarli nel CAD d'origine.
