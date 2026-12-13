// Checks checkForUpdate against fake GitHub releases (real ones only with --online).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const RELEASES = [
  {
    tag_name: 'Gwent',
    name: '',
    body: '',
    html_url: 'https://github.com/x/r/1',
    draft: false,
    prerelease: false,
    published_at: '2026-12-09T00:00:00Z',
    assets: [{ name: '3D.Visor.PRO.1.3.23.Setup.exe', browser_download_url: 'https://github.com/x/r/releases/download/Gwent/3D.Visor.PRO.1.3.23.Setup.exe', size: 6000000 }],
  },
  {
    tag_name: 'Flirt',
    name: '',
    body: '',
    html_url: 'https://github.com/x/r/2',
    draft: false,
    prerelease: false,
    published_at: '2026-12-01T00:00:00Z',
    assets: [{ name: '3D.Visor.PRO.1.3.18.Setup.exe', browser_download_url: 'https://github.com/x/r/releases/download/Flirt/3D.Visor.PRO.1.3.18.Setup.exe', size: 6000000 }],
  },
];

const argv = process.argv.slice(2);
const realFetch = globalThis.fetch;
const store: Record<string, string> = {};
(globalThis as any).localStorage = {
  setItem: (k: string, v: string) => void (store[k] = v),
  getItem: (k: string) => store[k] ?? null,
  removeItem: (k: string) => void delete store[k],
};
(globalThis as any).fetch = async () => ({ ok: true, status: 200, json: async () => RELEASES });

// version.ts is evaluated once per process, so a different current version runs in a child process
if (argv.includes('--case=latest')) {
  (globalThis as any).__APP_VERSION__ = '1.3.23';
  const b: any = await import('../src/update.ts?b');
  assert.equal((await b.checkForUpdate()).status, 'latest');
} else {
  // case 1: an older copy finds 1.3.23
  (globalThis as any).__APP_VERSION__ = '1.3.22';
  const a: any = await import('../src/update.ts?a');
  const s1 = await a.checkForUpdate();
  assert.equal(s1.status, 'available');
  assert.equal(s1.latest.version, '1.3.23');
  const asset = a.pickAsset(s1.latest, false);
  assert.ok(asset && /setup/i.test(asset.name), `installer atteso, trovato ${asset?.name}`);
  assert.ok(asset.url.startsWith('https://github.com/'), asset.url);

  // case 2: current copy already at the latest version
  const child = spawnSync(process.execPath, [...process.execArgv, import.meta.filename, '--case=latest'], { stdio: 'inherit' });
  assert.equal(child.status, 0, 'caso 2 (versione aggiornata) fallito');

  // case 3: GitHub refuses the request
  (globalThis as any).fetch = async () => ({ ok: false, status: 403, json: async () => ({}) });
  assert.equal((await a.checkForUpdate()).status, 'error');

  // optional: the real network
  if (argv.includes('--online')) {
    (globalThis as any).__APP_VERSION__ = '1.3.22';
    (globalThis as any).fetch = realFetch;
    const c: any = await import('../src/update.ts?online');
    const s4 = await c.checkForUpdate();
    console.log('online:', s4.status, s4.latest?.version ?? s4.error);
    assert.equal(s4.status, 'available');
    assert.equal(s4.latest.version, '1.3.23');
  }

  console.log('ok');
}
