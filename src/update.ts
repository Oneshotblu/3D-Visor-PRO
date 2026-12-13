// Checks GitHub releases for a newer version of the program.
import { APP_VERSION } from './version.ts';

export const REPO = 'Oneshotblu/3D-Visor-PRO';
export const REPO_URL = `https://github.com/${REPO}`;

export interface ReleaseAsset {
  name: string;
  url: string;
  size: number;
}

export interface ReleaseInfo {
  version: string;
  tag: string;
  title: string;
  notes: string;
  page: string;
  published: string;
  assets: ReleaseAsset[];
}

export interface UpdateState {
  status: 'idle' | 'checking' | 'latest' | 'available' | 'error';
  latest?: ReleaseInfo;
  checkedAt?: number;
  error?: string;
}

const VER_RE = /(\d+)\.(\d+)(?:\.(\d+))?/;

export function parseVersion(s: string | undefined | null): number[] | null {
  if (!s) return null;
  const m = VER_RE.exec(s);
  return m ? [+m[1], +m[2], +(m[3] ?? 0)] : null;
}

export function compareVersions(a: number[], b: number[]) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

interface GhAsset {
  name: string;
  browser_download_url: string;
  size: number;
}
interface GhRelease {
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string;
  assets: GhAsset[];
}

/** version of a release: from its tag, else its title, else the highest version in its file names */
function releaseVersion(r: GhRelease): number[] | null {
  const fromTag = parseVersion(r.tag_name) ?? parseVersion(r.name);
  if (fromTag) return fromTag;
  let best: number[] | null = null;
  for (const a of r.assets) {
    const v = parseVersion(a.name.replace(/^3D[ ._-]?/i, ''));
    if (v && (!best || compareVersions(v, best) > 0)) best = v;
  }
  return best;
}

export async function checkForUpdate(): Promise<UpdateState> {
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=20`, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (!res.ok) throw new Error(`GitHub ha risposto ${res.status}`);
    const list = (await res.json()) as GhRelease[];
    const current = parseVersion(APP_VERSION) ?? [0, 0, 0];
    let best: { v: number[]; r: GhRelease } | null = null;
    for (const r of list) {
      if (r.draft || r.prerelease) continue;
      const v = releaseVersion(r);
      if (v && (!best || compareVersions(v, best.v) > 0)) best = { v, r };
    }
    const checkedAt = Date.now();
    localStorage.setItem('visore3d.updateChecked', String(checkedAt));
    if (!best) return { status: 'latest', checkedAt };
    const latest: ReleaseInfo = {
      version: best.v.join('.'),
      tag: best.r.tag_name,
      title: best.r.name || best.r.tag_name,
      notes: (best.r.body || '').trim(),
      page: best.r.html_url,
      published: best.r.published_at,
      assets: best.r.assets.map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
    };
    return { status: compareVersions(best.v, current) > 0 ? 'available' : 'latest', latest, checkedAt };
  } catch (e) {
    return { status: 'error', error: String((e as Error).message || e), checkedAt: Date.now() };
  }
}

/** the file to download: the installer for installed copies, the single exe for the portable one */
export function pickAsset(info: ReleaseInfo, portable: boolean): ReleaseAsset | null {
  const exes = info.assets.filter((a) => /\.exe$/i.test(a.name));
  const setup = exes.find((a) => /setup|install/i.test(a.name));
  const plain = exes.find((a) => !/setup|install/i.test(a.name));
  return (portable ? plain ?? setup : setup ?? plain) ?? exes[0] ?? null;
}
