import type * as THREE from 'three';
import { zipSync, strToU8 } from 'fflate';

export interface BomRow { name: string; qty?: number; bold?: boolean; cells?: string[] }
export interface BomSheet { title: string; rows: BomRow[]; headers?: string[] }
export interface Bom { summary: BomRow[]; sheets: BomSheet[]; hidden: number; total: number }

// shortcut: un nome reale che finisce con "-numero" (es. "M8-10") viene accorciato; se c'è userData.file si usa il nome del file
const INSTANCE_SUFFIX = /\s*(<\d+>|[-–—:#]\s*\d+|\(\d+\))$/;

function isComponent(o: THREE.Object3D): boolean {
  const kind = o.userData?.kind;
  return kind === 'part' || kind === 'missing';
}

function partName(o: THREE.Object3D): string {
  const file = o.userData?.file;
  if (typeof file === 'string' && file) {
    return file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').trim() || 'Senza nome';
  }
  return o.name.trim().replace(INSTANCE_SUFFIX, '').trim() || 'Senza nome';
}

function cmp(a: BomRow, b: BomRow): number {
  return a.name.localeCompare(b.name, 'it', { sensitivity: 'base', numeric: true });
}

function groupRows(nodes: THREE.Object3D[]): BomRow[] {
  const qty = new Map<string, number>();
  for (const n of nodes) {
    const name = partName(n);
    qty.set(name, (qty.get(name) ?? 0) + 1);
  }
  return [...qty].map(([name, q]) => ({ name, qty: q })).sort(cmp);
}

/** Raccoglie i componenti visibili fermandosi al componente più esterno; restituisce quanti sono nascosti. */
function walk(node: THREE.Object3D, parentVisible: boolean, visible: THREE.Object3D[]): number {
  const shown = parentVisible && node.visible === true;
  if (isComponent(node)) {
    if (shown) visible.push(node);
    return shown ? 0 : 1;
  }
  let hidden = 0;
  for (const child of node.children) hidden += walk(child, shown, visible);
  return hidden;
}

export function collectBom(root: THREE.Object3D, rootName: string): Bom {
  if (isComponent(root)) {
    const shown = root.visible === true;
    return {
      summary: shown ? groupRows([root]) : [],
      sheets: [],
      hidden: shown ? 0 : 1,
      total: shown ? 1 : 0,
    };
  }

  const rootVisible = root.visible === true;
  const all: THREE.Object3D[] = [];
  const direct: THREE.Object3D[] = [];
  const sheets: BomSheet[] = [];
  let hidden = 0;

  for (const child of root.children) {
    const found: THREE.Object3D[] = [];
    hidden += walk(child, rootVisible, found);
    all.push(...found);
    if (isComponent(child)) {
      direct.push(...found);
    } else if ((child.userData?.kind === 'assembly' || child.userData?.kind === 'group') && found.length) {
      sheets.push({ title: child.name.trim(), rows: groupRows(found) });
    }
  }

  if (direct.length) sheets.unshift({ title: 'Parti dirette', rows: groupRows(direct) });
  return { summary: groupRows(all), sheets, hidden, total: all.length };
}

/** Albero per gruppi di fratelli uguali (stesso tipo e nome normalizzato), in ordine di prima comparsa; rientro di 4 spazi per livello. */
export function treeRows(root: THREE.Object3D, kids: (o: THREE.Object3D) => THREE.Object3D[], label: (o: THREE.Object3D) => string): BomRow[] {
  const rows: BomRow[] = [];
  // i figli si raccolgono da tutte le istanze del gruppo padre; qty è per singolo padre
  const visit = (nodes: { node: THREE.Object3D; shown: boolean }[], depth: number, parents: number) => {
    const groups = new Map<string, { first: THREE.Object3D; nodes: { node: THREE.Object3D; shown: boolean }[] }>();
    for (const item of nodes) {
      const key = `${item.node.userData?.kind ?? ''}|${partName(item.node)}`;
      const g = groups.get(key) ?? { first: item.node, nodes: [] };
      g.nodes.push(item);
      groups.set(key, g);
    }
    for (const { first, nodes: members } of groups.values()) {
      const total = members.length;
      const visible = members.filter((m) => m.shown).length;
      rows.push({
        name: '    '.repeat(depth) + partName(first),
        qty: Math.round(total / parents),
        cells: [label(first), visible === total ? 'Sì' : visible === 0 ? 'No' : `${visible} su ${total}`],
      });
      visit(
        members.flatMap((m) => kids(m.node).map((c) => ({ node: c, shown: m.shown && c.visible === true }))),
        depth + 1,
        total,
      );
    }
  };
  visit([{ node: root, shown: root.visible === true }], 0, 1);
  return rows;
}

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const esc = (s: string) => s
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

function uniqueSheetName(title: string, used: Set<string>): string {
  const base = title.replace(/[\[\]:*?\/\\]/g, '').trim() || 'Foglio';
  let name = base.slice(0, 31);
  for (let i = 2; used.has(name.toLowerCase()); i++) {
    const suffix = ` (${i})`;
    name = base.slice(0, 31 - suffix.length) + suffix;
  }
  used.add(name.toLowerCase());
  return name;
}

const COL = (i: number) => String.fromCharCode(65 + i);

function sheetXml(sheet: BomSheet): string {
  const headers = sheet.headers ?? ['Componente', 'Quantità'];
  const rows = [`<row r="1">${headers.map((h, i) => `<c r="${COL(i)}1" s="1" t="inlineStr"><is><t>${esc(h)}</t></is></c>`).join('')}</row>`];
  sheet.rows.forEach((r, i) => {
    const n = i + 2;
    if (!r.name && r.qty === undefined && !r.cells) {
      rows.push(`<row r="${n}"/>`);
      return;
    }
    const bold = r.bold ? ' s="1"' : '';
    const qty = r.qty === undefined ? '' : `<c r="B${n}"><v>${r.qty}</v></c>`;
    // con quantità e cells insieme: B = numero, da C le celle di testo
    const rest = r.cells
      ? (r.qty === undefined
        ? r.cells.map((v, j) => `<c r="${COL(j + 1)}${n}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join('')
        : qty + r.cells.map((v, j) => `<c r="${COL(j + 2)}${n}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join(''))
      : qty;
    rows.push(`<row r="${n}"><c r="A${n}"${bold} t="inlineStr"><is><t>${esc(r.name)}</t></is></c>${rest}</row>`);
  });
  const cols = headers.map((_, i) => `<col min="${i + 1}" max="${i + 1}" width="${i ? 14 : 48}" customWidth="1"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cols>${cols}</cols><sheetData>${rows.join('')}</sheetData></worksheet>`;
}

function workbookXml(names: string[]): string {
  const sheets = names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets>${sheets}</sheets></workbook>`;
}

function workbookRels(count: number): string {
  let out = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">';
  for (let i = 1; i <= count; i++) out += `<Relationship Id="rId${i}" Type="${REL}/worksheet" Target="worksheets/sheet${i}.xml"/>`;
  out += `<Relationship Id="rId${count + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`;
  return out;
}

function contentTypes(count: number): string {
  let out = '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>';
  for (let i = 1; i <= count; i++) out += `<Override PartName="/xl/worksheets/sheet${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`;
  return out + '</Types>';
}

export function writeXlsx(sheets: BomSheet[]): Uint8Array {
  const list = sheets.length ? sheets : [{ title: 'Foglio1', rows: [] }];
  const used = new Set<string>();
  const names = list.map((s) => uniqueSheetName(s.title, used));
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(contentTypes(list.length)),
    '_rels/.rels': strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    'xl/workbook.xml': strToU8(workbookXml(names)),
    'xl/_rels/workbook.xml.rels': strToU8(workbookRels(list.length)),
    'xl/styles.xml': strToU8(STYLES),
  };
  list.forEach((sheet, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(sheet));
  });
  return zipSync(files);
}
