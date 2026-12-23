// Every keyboard shortcut of the viewer, shown in Settings.
export interface Shortcut {
  keys: string[];
  action: string;
}

export const SHORTCUT_GROUPS: { title: string; items: Shortcut[] }[] = [
  {
    title: 'File',
    items: [
      { keys: ['Ctrl+O'], action: 'Apri un file' },
      { keys: ['Ctrl+S'], action: 'Salva un’immagine della vista (con le misure)' },
      { keys: ['Ctrl+Maiusc+S'], action: 'Salva immagine su sfondo bianco, senza griglia (per la stampa)' },
      { keys: ['Ctrl+E'], action: 'Esporta in STEP, STL, 3MF (con pulizia dei dati 3MF) o come progetto 3D Visor PRO con quote e tavola' },
      { keys: ['Ctrl+W'], action: 'Chiudi il modello e torna alla schermata iniziale' },
      { keys: ['Ctrl+,'], action: 'Apri le impostazioni' },
    ],
  },
  {
    title: 'Modifica',
    items: [
      { keys: ['Ctrl+Z'], action: 'Annulla' },
      { keys: ['Ctrl+Y', 'Ctrl+Maiusc+Z'], action: 'Ripeti' },
    ],
  },
  {
    title: 'Vista',
    items: [
      { keys: ['F'], action: 'Adatta alla finestra (o alla parte selezionata)' },
      { keys: ['0'], action: 'Vista isometrica' },
      { keys: ['1'], action: 'Vista di fronte' },
      { keys: ['2'], action: 'Vista da dietro' },
      { keys: ['3'], action: 'Vista da destra' },
      { keys: ['4'], action: 'Vista da sinistra' },
      { keys: ['5'], action: 'Vista dall’alto' },
      { keys: ['6'], action: 'Vista dal basso' },
      { keys: ['P'], action: 'Prospettiva / ortogonale' },
      { keys: ['V'], action: 'Cambia visualizzazione (ombreggiato, spigoli, fil di ferro, trasparente)' },
      { keys: ['G'], action: 'Mostra / nascondi la griglia' },
      { keys: ['Q'], action: 'Squadra graduata 1:1 (verifica della scala)' },
    ],
  },
  {
    title: 'Strumenti',
    items: [
      { keys: ['M'], action: 'Misura' },
      { keys: ['A'], action: 'Assi dei fori e centri' },
      { keys: ['S'], action: 'Sezione' },
      { keys: ['E'], action: 'Vista esplosa' },
      { keys: ['T'], action: 'Sposta parti (chiede il consenso la prima volta)' },
      { keys: ['R'], action: 'Mentre sposti: passa da Sposta a Ruota e viceversa' },
      { keys: ['L'], action: 'Orienta il solido: appoggia una o più facce piane ai piani XY, XZ, YZ' },
      { keys: ['Canc'], action: 'Elimina la quota selezionata (altrimenti l’ultima)' },
    ],
  },
  {
    title: 'Selezione',
    items: [
      { keys: ['H'], action: 'Nascondi la parte selezionata' },
      { keys: ['Maiusc+H'], action: 'Mostra tutto' },
      { keys: ['I'], action: 'Mostra solo la parte selezionata' },
      { keys: ['Freccia su', 'Freccia giù'], action: 'Scorri le righe dell’albero (la selezione è evidenziata in verde)' },
      { keys: ['Freccia destra'], action: 'Apri il ramo dell’albero, poi entra nel primo elemento' },
      { keys: ['Freccia sinistra'], action: 'Chiudi il ramo dell’albero, poi torna all’elemento sopra' },
      { keys: ['Esc'], action: 'Deseleziona e chiudi lo strumento attivo' },
    ],
  },
  {
    title: 'Mouse',
    items: [
      { keys: ['Tasto sinistro', 'Tasto centrale'], action: 'Ruota la vista · clic: seleziona' },
      { keys: ['Tasto destro'], action: 'Sposta la vista' },
      { keys: ['Rotella'], action: 'Zoom verso il puntatore' },
      { keys: ['Doppio clic'], action: 'Centra la vista sul punto' },
      { keys: ['Trascina una targhetta'], action: 'Sposta la targhetta di una quota' },
      { keys: ['Doppio clic sulla targhetta'], action: 'Rimetti la targhetta al suo posto' },
      { keys: ['Clic sulla targhetta'], action: 'Seleziona la quota (diventa rossa)' },
    ],
  },
];
