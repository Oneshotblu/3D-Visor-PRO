// Builds the Windows program: the interface, the portable .exe and the installer,
// then copies both into the "release" folder.
//
// Version number: package.json holds it and every other place is synced from it
// (tauri.conf.json, Cargo.toml, the window title, the fallbacks in the interface, LEGGIMI.txt).
// When the program's sources changed since the last build, the last number goes up by one
// (1.3.0 -> 1.3.1), so every new .exe carries a new version and the update check can see it.
// Set VISOR_NO_BUMP=1 to rebuild without changing the number.
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, existsSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, env = {}) => execSync(cmd, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
const read = (p) => readFileSync(join(root, p), 'utf8');
const write = (p, s) => writeFileSync(join(root, p), s);

// ---- fingerprint of the program's sources (files that hold the version are left out) ----
const VERSION_FILES = new Set(['src/version.ts']);
function walk(dir, out) {
  for (const name of readdirSync(join(root, dir))) {
    const rel = join(dir, name);
    const st = statSync(join(root, rel));
    if (st.isDirectory()) walk(rel, out);
    else out.push(rel.replace(/\\/g, '/'));
  }
  return out;
}
function fingerprint() {
  const files = [...walk('src', []), ...walk('src-tauri/src', []), ...walk('public', []), 'index.html', 'src-tauri/installer-hooks.nsh', 'src-tauri/thumbs/lib.rs', 'src-tauri/thumbs/mesh.rs', 'src-tauri/thumbs/render.rs']
    .filter((f) => !VERSION_FILES.has(f))
    .sort();
  const h = createHash('sha256');
  for (const f of files) {
    h.update(f);
    h.update(readFileSync(join(root, f)));
  }
  // dependencies count too, but not the version line itself
  h.update(read('package.json').replace(/"version":\s*"[^"]*"/, ''));
  h.update(read('src-tauri/Cargo.toml').replace(/^version = "[^"]*"/m, ''));
  return h.digest('hex');
}

const STATE = join(root, 'scripts', '.last-build.json');
const pkg = JSON.parse(read('package.json'));
let version = pkg.version;
const hash = fingerprint();
const last = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : null;
if (last && last.hash !== hash && last.version === version && !process.env.VISOR_NO_BUMP) {
  const [a, b, c] = version.split('.').map(Number);
  version = `${a}.${b}.${c + 1}`;
  console.log(`Sources changed since ${last.version}: new version ${version}`);
}

// ---- sync the version everywhere ----
function sync(v) {
  write('package.json', read('package.json').replace(/"version":\s*"[^"]*"/, `"version": "${v}"`));
  const conf = read('src-tauri/tauri.conf.json')
    .replace(/"version":\s*"[^"]*"/, `"version": "${v}"`)
    .replace(/"title":\s*"3D Visor PRO[^"]*"/, `"title": "3D Visor PRO ${v}"`);
  write('src-tauri/tauri.conf.json', conf);
  write('src-tauri/Cargo.toml', read('src-tauri/Cargo.toml').replace(/^version = "[^"]*"/m, `version = "${v}"`));
  write('src/version.ts', read('src/version.ts').replace(/: '\d+\.\d+\.\d+';/, `: '${v}';`));
  write('vite.config.ts', read('vite.config.ts').replace(/\|\| '\d+\.\d+\.\d+'\)/, `|| '${v}')`));
  const readme = join(root, 'release', 'LEGGIMI.txt');
  if (existsSync(readme)) {
    const old = readFileSync(readme, 'utf8');
    writeFileSync(readme, old.replace(/(3D VISOR PRO |3D Visor PRO )\d+\.\d+\.\d+/g, `$1${v}`));
  }
}
sync(version);

run('npm run build', { npm_package_version: version });
// the Explorer thumbnail provider (a small DLL) travels inside the program
run('cargo build --release --manifest-path src-tauri/thumbs/Cargo.toml');
run('npx tauri build --bundles nsis');

const conf = JSON.parse(read('src-tauri/tauri.conf.json'));
const out = join(root, 'release');
mkdirSync(out, { recursive: true });

const exe = join(root, 'src-tauri', 'target', 'release', `${conf.mainBinaryName}.exe`);
const exeFallback = join(root, 'src-tauri', 'target', 'release', 'visore3d.exe');
for (const f of readdirSync(out)) if (f.endsWith('.exe')) rmSync(join(out, f));
copyFileSync(existsSync(exe) ? exe : exeFallback, join(out, `${conf.productName} ${version}.exe`));

const nsisDir = join(root, 'src-tauri', 'target', 'release', 'bundle', 'nsis');
const setup = readdirSync(nsisDir).find((f) => f.endsWith('-setup.exe') && f.includes(version));
if (!setup) throw new Error('Installer not found in ' + nsisDir);
copyFileSync(join(nsisDir, setup), join(out, `${conf.productName} ${version} Setup.exe`));

writeFileSync(STATE, JSON.stringify({ version, hash: fingerprint(), builtAt: new Date().toISOString() }, null, 2));
console.log(`\nVersion ${version}. Release files:`);
for (const f of readdirSync(out)) console.log('  release/' + relative(out, join(out, f)));
