// Generic materials with typical densities (g/cm³), for an approximate weight.
export interface MaterialDef {
  id: string;
  name: string;
  density: number; // g/cm³
  group: string;
}

const G = (group: string, list: [string, string, number][]) => list.map(([id, name, density]) => ({ id, name, density, group }));

export const MATERIALS: MaterialDef[] = [
  ...G('Acciai e ghise', [
    ['steel', 'Acciaio al carbonio (S235, C40…)', 7.85],
    ['steel-alloy', 'Acciaio legato (42CrMo4…)', 7.85],
    ['steel-tool', 'Acciaio per utensili', 7.8],
    ['steel-c45', 'Acciaio da bonifica C45', 7.85],
    ['steel-bearing', 'Acciaio per cuscinetti 100Cr6', 7.81],
    ['inox304', 'Acciaio inox AISI 304', 7.93],
    ['inox316', 'Acciaio inox AISI 316', 8.0],
    ['inox430', 'Acciaio inox AISI 430', 7.7],
    ['cast-grey', 'Ghisa grigia', 7.2],
    ['cast-ductile', 'Ghisa sferoidale', 7.1],
  ]),
  ...G('Alluminio', [
    ['al', 'Alluminio puro', 2.7],
    ['al6060', 'Lega 6060', 2.7],
    ['al6061', 'Lega 6061', 2.7],
    ['al6082', 'Lega 6082', 2.71],
    ['al7075', 'Lega 7075 (Ergal)', 2.81],
    ['al5083', 'Lega 5083', 2.66],
    ['al-cast', 'Alluminio pressofuso (AlSi9Cu3)', 2.75],
  ]),
  ...G('Rame e leghe', [
    ['cu', 'Rame', 8.96],
    ['brass', 'Ottone', 8.5],
    ['bronze', 'Bronzo', 8.8],
  ]),
  ...G('Altri metalli', [
    ['ti', 'Titanio Ti6Al4V', 4.43],
    ['mg', 'Magnesio (AZ91)', 1.81],
    ['zn', 'Zama (lega di zinco)', 6.6],
    ['pb', 'Piombo', 11.34],
    ['ni', 'Nichel', 8.9],
    ['ag', 'Argento', 10.49],
    ['au', 'Oro', 19.32],
  ]),
  ...G('Plastiche tecniche', [
    ['abs', 'ABS', 1.05],
    ['pa6', 'Nylon PA6', 1.14],
    ['pa66gf', 'Nylon PA66 + 30% vetro', 1.36],
    ['pom', 'POM (Delrin)', 1.41],
    ['pc', 'Policarbonato (PC)', 1.2],
    ['pmma', 'Plexiglas (PMMA)', 1.18],
    ['pp', 'Polipropilene (PP)', 0.9],
    ['pehd', 'Polietilene (PE-HD)', 0.95],
    ['pvc', 'PVC rigido', 1.4],
    ['ptfe', 'Teflon (PTFE)', 2.2],
    ['peek', 'PEEK', 1.32],
    ['pet', 'PET', 1.38],
  ]),
  ...G('Stampa 3D', [
    ['pla', 'PLA', 1.24],
    ['petg', 'PETG', 1.27],
    ['abs-print', 'ABS / ASA', 1.06],
    ['tpu', 'TPU (flessibile)', 1.21],
    ['pa-cf', 'Nylon caricato carbonio', 1.15],
    ['resin', 'Resina SLA / DLP', 1.15],
  ]),
  ...G('Gomme', [
    ['nr', 'Gomma naturale', 0.93],
    ['epdm', 'EPDM', 0.86],
    ['nbr', 'NBR', 1.0],
    ['silicone', 'Silicone', 1.15],
  ]),
  ...G('Compositi e resine', [
    ['cfrp', 'Fibra di carbonio (composito)', 1.6],
    ['gfrp', 'Vetroresina', 1.85],
    ['epoxy', 'Resina epossidica', 1.2],
  ]),
  ...G('Legno', [
    ['fir', 'Abete', 0.45],
    ['beech', 'Faggio', 0.72],
    ['oak', 'Rovere', 0.75],
    ['mdf', 'MDF', 0.75],
    ['plywood', 'Multistrato', 0.6],
  ]),
  ...G('Minerali e altro', [
    ['glass', 'Vetro', 2.5],
    ['alumina', 'Ceramica (allumina)', 3.9],
    ['concrete', 'Calcestruzzo', 2.4],
    ['granite', 'Granito', 2.7],
    ['marble', 'Marmo', 2.7],
  ]),
];

export const MATERIAL_GROUPS = [...new Set(MATERIALS.map((m) => m.group))];

/** what is stored on a part */
export interface AssignedMaterial {
  id: string; // a MATERIALS id or 'custom'
  name: string;
  density: number; // g/cm³
}

export function fmtWeight(grams: number) {
  const f = (v: number, d: number) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: d }).format(v);
  if (grams >= 1_000_000) return `${f(grams / 1_000_000, 3)} t`;
  if (grams >= 1000) return `${f(grams / 1000, 3)} kg`;
  if (grams >= 10) return `${f(grams, 1)} g`;
  return `${f(grams, 3)} g`;
}

/** how a material looks in the view: colour, metalness (0–1), roughness (0–1), opacity (0–1) */
export interface MaterialLook {
  color: string;
  metalness: number;
  roughness: number;
  opacity?: number;
}

const L = (color: string, metalness: number, roughness: number, opacity?: number): MaterialLook => ({ color, metalness, roughness, opacity });

const LOOKS: Record<string, MaterialLook> = {
  // steels and irons
  steel: L('#8d949c', 0.85, 0.42),
  'steel-alloy': L('#80878f', 0.85, 0.4),
  'steel-tool': L('#6f767e', 0.85, 0.35),
  'steel-c45': L('#878e96', 0.85, 0.4),
  'steel-bearing': L('#b8bec4', 0.95, 0.18),
  inox304: L('#c4c9ce', 0.95, 0.22),
  inox316: L('#c8cdd2', 0.95, 0.2),
  inox430: L('#b9bec3', 0.95, 0.28),
  'cast-grey': L('#55595d', 0.6, 0.75),
  'cast-ductile': L('#5f6367', 0.65, 0.7),
  // aluminium
  al: L('#d4d7db', 0.9, 0.3),
  al6060: L('#cfd3d7', 0.9, 0.33),
  al6061: L('#cdd1d5', 0.9, 0.33),
  al6082: L('#cbcfd3', 0.9, 0.33),
  al7075: L('#c4c8cd', 0.9, 0.3),
  al5083: L('#d0d4d8', 0.9, 0.35),
  'al-cast': L('#b7bbbf', 0.75, 0.6),
  // copper and alloys
  cu: L('#c8754a', 0.95, 0.3),
  brass: L('#d1a94e', 0.95, 0.28),
  bronze: L('#a8783f', 0.9, 0.38),
  // other metals
  ti: L('#9a9a94', 0.85, 0.38),
  mg: L('#bfc2c4', 0.8, 0.45),
  zn: L('#a9adb1', 0.8, 0.4),
  pb: L('#6e7276', 0.7, 0.6),
  ni: L('#c6c3b8', 0.95, 0.25),
  ag: L('#e3e4e6', 1, 0.15),
  au: L('#e3b64c', 1, 0.18),
  // engineering plastics
  abs: L('#e9e6df', 0, 0.55),
  pa6: L('#ece6d4', 0, 0.6),
  pa66gf: L('#3a3a3a', 0, 0.7),
  pom: L('#f2f2ef', 0, 0.45),
  pc: L('#d8e8f2', 0, 0.08, 0.45),
  pmma: L('#e4f2f7', 0, 0.05, 0.35),
  pp: L('#ecece6', 0, 0.6),
  pehd: L('#efefea', 0, 0.55),
  pvc: L('#8b9096', 0, 0.5),
  ptfe: L('#f7f7f3', 0, 0.7),
  peek: L('#c9b28a', 0, 0.5),
  pet: L('#dde9ec', 0, 0.12, 0.55),
  // 3D printing
  pla: L('#f0f0ee', 0, 0.45),
  petg: L('#e0ecf2', 0, 0.25, 0.8),
  'abs-print': L('#ece9e2', 0, 0.6),
  tpu: L('#2c2c2e', 0, 0.8),
  'pa-cf': L('#2a2b2d', 0.05, 0.75),
  resin: L('#c9c4b8', 0, 0.35),
  // rubbers
  nr: L('#2a2826', 0, 0.9),
  epdm: L('#1f1f20', 0, 0.92),
  nbr: L('#232323', 0, 0.88),
  silicone: L('#d84f3f', 0, 0.7),
  // composites
  cfrp: L('#1c1d1f', 0.25, 0.35),
  gfrp: L('#d9dccb', 0, 0.45),
  epoxy: L('#e2cf9b', 0, 0.25, 0.85),
  // wood
  fir: L('#d9b98a', 0, 0.85),
  beech: L('#c79a6a', 0, 0.8),
  oak: L('#a87b4f', 0, 0.8),
  mdf: L('#b58e62', 0, 0.9),
  plywood: L('#cfa874', 0, 0.85),
  // mineral and others
  glass: L('#cfe6e8', 0, 0.03, 0.3),
  alumina: L('#f3f1ea', 0, 0.35),
  concrete: L('#a9a8a3', 0, 0.95),
  granite: L('#7c7672', 0, 0.55),
  marble: L('#ece9e4', 0, 0.25),
};

/** visual look of an assigned material (custom densities get a neutral grey) */
export function lookOf(id: string): MaterialLook {
  return LOOKS[id] ?? L('#b8bfc6', 0.1, 0.55);
}
