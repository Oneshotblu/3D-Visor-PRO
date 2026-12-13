import assert from 'node:assert/strict';
import * as THREE from 'three';
import { unzipSync } from 'fflate';
import { collectBom, treeRows, writeXlsx } from '../src/bom.ts';

const root = new THREE.Group();
root.name = 'Modello';
root.userData.kind = 'assembly';

function group(name: string, kind: string, parent: THREE.Object3D) {
  const g = new THREE.Group();
  g.name = name;
  g.userData.kind = kind;
  parent.add(g);
  return g;
}

function part(name: string, parent: THREE.Object3D, visible = true) {
  const o = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial());
  o.name = name;
  o.userData.kind = 'part';
  o.visible = visible;
  parent.add(o);
  return o;
}

const subA = group('Gruppo A', 'assembly', root);
const subB = group('Gruppo B', 'assembly', root);
const subB2 = group('Sotto B', 'group', subB);

part('Vite-2', subA);
part('Vite-1', subA);
part('Dado<1>', subB2);
const fromFile = part('ignorato', subB2);
fromFile.userData.file = 'C:\\modelli\\Perno & Dado.step';
part('Bullone M8 – 4', root);
part('Staffa (2)', root);
part('Vite-9', root, false);

const bom = collectBom(root, 'Modello');

assert.equal(bom.total, 6);
assert.equal(bom.hidden, 1);
assert.deepEqual(bom.sheets.map((s) => s.title), ['Parti dirette', 'Gruppo A', 'Gruppo B']);
assert.deepEqual(bom.sheets[0].rows, [{ name: 'Bullone M8', qty: 1 }, { name: 'Staffa', qty: 1 }]);
assert.deepEqual(bom.sheets[1].rows, [{ name: 'Vite', qty: 2 }]);
assert.deepEqual(bom.sheets[2].rows, [{ name: 'Dado', qty: 1 }, { name: 'Perno & Dado', qty: 1 }]);
assert.deepEqual(bom.summary, [
  { name: 'Bullone M8', qty: 1 },
  { name: 'Dado', qty: 1 },
  { name: 'Perno & Dado', qty: 1 },
  { name: 'Staffa', qty: 1 },
  { name: 'Vite', qty: 2 },
]);
assert.ok(!JSON.stringify(bom).includes('Vite-9'), 'la parte nascosta non deve comparire');

const rootPart = part('Vite<2>', new THREE.Group());
const single = collectBom(rootPart, 'Solo');
assert.equal(single.total, 1);
assert.deepEqual(single.summary, [{ name: 'Vite', qty: 1 }]);
assert.equal(single.sheets.length, 0);

// Albero completo: una riga per gruppo di fratelli uguali, rientro per livello, visibilità contata
const kids = (o: THREE.Object3D) => o.children.filter((c) => c.userData.kind && !c.userData.isEdges);
subA.visible = false;
const tree = treeRows(root, kids, (o) => o.userData.kind);
subA.visible = true;
assert.equal(tree.length, 10);
assert.deepEqual(tree.map((r) => r.name), [
  'Modello',
  '    Gruppo A',
  '        Vite',
  '    Gruppo B',
  '        Sotto B',
  '            Dado',
  '            Perno & Dado',
  '    Bullone M8',
  '    Staffa',
  '    Vite',
]);
assert.deepEqual(tree.map((r) => r.qty), [1, 1, 2, 1, 1, 1, 1, 1, 1, 1]);
assert.deepEqual(tree[1].cells, ['assembly', 'No']);
assert.deepEqual(tree[2].cells, ['part', 'No']);
assert.deepEqual(tree[3].cells, ['assembly', 'Sì']);
assert.deepEqual(tree[4].cells, ['group', 'Sì']);
assert.deepEqual(tree[9].cells, ['part', 'No']);
const tiny = new THREE.Group();
tiny.userData.kind = 'group';
group('', 'body', tiny);
assert.deepEqual(treeRows(tiny, kids, (o) => o.userData.kind).map((r) => r.name), ['Senza nome', '    Senza nome']);

// 4 viti uguali sotto lo stesso padre, la prima nascosta: una riga con quantità 4 e "3 su 4"
const nested = new THREE.Group();
nested.name = 'Modello2';
nested.userData.kind = 'assembly';
const viti = group('Viti', 'assembly', nested);
for (const n of [1, 2, 3, 4]) {
  const v = part(`Vite-${n}`, viti, n !== 1);
  group('Testa', 'body', v);
  group('Gambo', 'body', v);
}
part('Dado', viti);
const gtree = treeRows(nested, kids, (o) => o.userData.kind);
assert.deepEqual(gtree.map((r) => r.name), [
  'Modello2',
  '    Viti',
  '        Vite',
  '            Testa',
  '            Gambo',
  '        Dado',
]);
assert.deepEqual(gtree[2], { name: '        Vite', qty: 4, cells: ['part', '3 su 4'] });
assert.deepEqual(gtree[3], { name: '            Testa', qty: 1, cells: ['body', '3 su 4'] });
assert.deepEqual(gtree[4], { name: '            Gambo', qty: 1, cells: ['body', '3 su 4'] });
assert.deepEqual(gtree[5], { name: '        Dado', qty: 1, cells: ['part', 'Sì'] });

const treeSheet = {
  title: 'Albero completo',
  headers: ['Componente', 'Quantità', 'Tipo', 'Visibile'],
  rows: treeRows(root, kids, (o) => o.userData.kind),
};

const out = writeXlsx([
  { title: 'Riepilogo', rows: bom.summary },
  ...bom.sheets,
  {
    title: 'Elenco per sottoassieme',
    rows: bom.sheets.flatMap((s, i) => [
      { name: s.title, bold: true },
      ...s.rows,
      ...(i < bom.sheets.length - 1 ? [{ name: '' }] : []),
    ]),
  },
  treeSheet,
]);
const zip = unzipSync(out);
assert.ok(zip['xl/workbook.xml']);
const sheetFiles = Object.keys(zip).filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/.test(p));
assert.equal(sheetFiles.length, 6);
const text = (p: string) => new TextDecoder().decode(zip[p]);
const summaryXml = text('xl/worksheets/sheet1.xml');
assert.match(summaryXml, /<t>Vite<\/t>[\s\S]*?<v>2<\/v>/);
assert.ok(summaryXml.includes('Perno &amp; Dado'));
assert.ok(summaryXml.includes('Quantità'));

assert.match(text('xl/workbook.xml'), /<sheet name="Elenco per sottoassieme" sheetId="5" r:id="rId5"\/>/);
const listXml = text('xl/worksheets/sheet5.xml');
for (const name of ['Parti dirette', 'Gruppo A', 'Gruppo B', 'Bullone M8', 'Staffa', 'Vite', 'Dado', 'Perno &amp; Dado']) {
  assert.ok(listXml.includes(`<t>${name}</t>`), `manca ${name}`);
}
assert.match(listXml, /<c r="A2" s="1" t="inlineStr"><is><t>Parti dirette<\/t><\/is><\/c><\/row>/);
assert.equal((listXml.match(/<row /g) ?? []).length, 11); // 1 intestazione + 3 blocchi + 2 separatori

assert.match(text('xl/workbook.xml'), /<sheet name="Albero completo" sheetId="6" r:id="rId6"\/>/);
const treeXml = text('xl/worksheets/sheet6.xml');
for (const h of ['Componente', 'Quantità', 'Tipo', 'Visibile']) assert.ok(treeXml.includes(`<t>${h}</t>`), `manca ${h}`);
assert.match(treeXml, /<c r="A2" t="inlineStr"><is><t>Modello<\/t><\/is><\/c><c r="B2"><v>1<\/v><\/c><c r="C2" t="inlineStr"><is><t>assembly<\/t><\/is><\/c><c r="D2" t="inlineStr"><is><t>Sì<\/t><\/is><\/c>/);
assert.equal((treeXml.match(/<row /g) ?? []).length, 11); // intestazione + 10 gruppi

// quantità numerica e celle di testo da C: la Vite raggruppata scrive B=4, C=part, D="3 su 4"
const viteXml = new TextDecoder().decode(unzipSync(writeXlsx([{ title: 'Albero', headers: treeSheet.headers, rows: gtree }]))['xl/worksheets/sheet1.xml']);
assert.match(viteXml, /<c r="B4"><v>4<\/v><\/c><c r="C4" t="inlineStr"><is><t>part<\/t><\/is><\/c><c r="D4" t="inlineStr"><is><t>3 su 4<\/t><\/is><\/c>/);

console.log('ok');
