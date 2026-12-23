// Publishes the version in the "release" folder on GitHub (Oneshotblu/3D-Visor-PRO):
// creates the Release "vX.Y.Z" (or reuses it) and uploads the installer, the portable exe and (if built) the Android apk.
// The copies already installed then see the update at their next start.
//
// Needs a GitHub token with access to the repository ("Contents: read and write"):
// set it in GITHUB_TOKEN, or paste it when asked. The token is not saved anywhere.
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';

const REPO = 'Oneshotblu/3D-Visor-PRO';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const tag = `v${version}`;
const files = [
  { path: join(root, 'release', `3D Visor PRO ${version} Setup.exe`), name: `3D-Visor-PRO-${version}-Setup.exe` },
  { path: join(root, 'release', `3D Visor PRO ${version}.exe`), name: `3D-Visor-PRO-${version}-portatile.exe` },
];

function fail(msg) {
  console.error(`\nERRORE: ${msg}\n`);
  process.exit(1);
}

for (const f of files) if (!existsSync(f.path)) fail(`manca ${f.path}. Prima compila il programma (npm run desktop).`);

// Android apk: fixed asset name, so /releases/latest/download/3D-Visor-PRO-Android.apk always gives the newest one
const apk = { path: join(root, 'release', `3D Visor PRO ${version}.apk`), name: '3D-Visor-PRO-Android.apk' };
const hasApk = existsSync(apk.path);
if (hasApk) files.push(apk);
else console.warn(`AVVISO: manca ${apk.path} (npm run android): pubblico senza l’app Android.`);

let token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
if (!token) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  token = (await rl.question('Incolla il token GitHub e premi Invio: ')).trim();
  rl.close();
}
if (!token) fail('nessun token GitHub.');

const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': '3D-Visor-PRO-publisher' };
async function api(method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    method,
    headers: body && !(body instanceof Uint8Array) ? { ...headers, 'Content-Type': 'application/json' } : headers,
    body: body instanceof Uint8Array ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  return { ok: res.ok, status: res.status, data };
}

console.log(`Pubblico 3D Visor PRO ${version} su github.com/${REPO}…`);

// the repository must exist and have at least one commit for the tag
const repo = await api('GET', `/repos/${REPO}`);
if (repo.status === 401) fail('il token non è valido o è scaduto.');
if (!repo.ok) fail(`repository non raggiungibile (${repo.status}): controlla il nome e che il token possa accedervi.`);
const branch = repo.data.default_branch || 'main';
const head = await api('GET', `/repos/${REPO}/commits?per_page=1`);
if (!head.ok || !Array.isArray(head.data) || head.data.length === 0) {
  console.log('Il repository è vuoto: creo il primo file (README.md)…');
  const readme = `# 3D Visor PRO\n\nVisualizzatore di parti e assiemi 3D per Windows (STEP, IGES, SolidWorks, eDrawings, STL, 3MF, OBJ, PLY, glTF, Blender, EPUB).\n\nScarica l’ultima versione dalla pagina **Releases**.\n`;
  const r = await api('PUT', `/repos/${REPO}/contents/README.md`, { message: 'Primo commit', content: Buffer.from(readme).toString('base64'), branch });
  if (!r.ok) fail(`impossibile creare il primo file (${r.status}): ${r.data?.message ?? ''}`);
}

// the release: reuse it if it already exists
let rel = await api('GET', `/repos/${REPO}/releases/tags/${tag}`);
if (!rel.ok) {
  const notes = [
    `3D Visor PRO ${version} per Windows.`,
    '',
    `- **${files[0].name}**: installazione (per l’utente corrente o per tutti gli utenti).`,
    `- **${files[1].name}**: versione portatile, non serve installarla.`,
    ...(hasApk ? [`- **${apk.name}**: app Android semplificata, solo visualizzatore.`] : []),
    '',
    'Le copie già installate vedono l’aggiornamento al prossimo avvio (pulsante «Aggiorna» in alto).',
  ].join('\n');
  rel = await api('POST', `/repos/${REPO}/releases`, { tag_name: tag, target_commitish: branch, name: `3D Visor PRO ${version}`, body: notes, draft: false, prerelease: false });
  if (!rel.ok) fail(`impossibile creare la release (${rel.status}): ${rel.data?.message ?? ''}`);
  console.log(`Release ${tag} creata.`);
} else console.log(`La release ${tag} esiste già: aggiorno i file.`);

// upload (a file with the same name is replaced)
for (const f of files) {
  const old = (rel.data.assets || []).find((a) => a.name === f.name);
  if (old) await api('DELETE', `/repos/${REPO}/releases/assets/${old.id}`);
  const bytes = new Uint8Array(readFileSync(f.path));
  process.stdout.write(`Carico ${f.name} (${(bytes.length / 1048576).toFixed(1)} MB)… `);
  const up = await fetch(`https://uploads.github.com/repos/${REPO}/releases/${rel.data.id}/assets?name=${encodeURIComponent(f.name)}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': String(bytes.length) },
    body: bytes,
  });
  if (!up.ok) fail(`caricamento non riuscito (${up.status}): ${await up.text()}`);
  console.log('fatto');
}
console.log(`\nPubblicato: ${rel.data.html_url}\n`);
