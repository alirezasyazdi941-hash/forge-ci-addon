// Static integrity checks for a plain-ES-module PWA: every local reference must resolve.
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { join, dirname, resolve, relative } from 'node:path';

const SKIP_DIRS = new Set(['node_modules', '.git', '.github', 'scripts', 'test', 'dist']);
export const DEFAULT_VENDOR = ['codemirror.js', 'fflate.js']; // produced by `npm run build:vendor`

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"](\.{1,2}\/[^'"]+)['"]|import\s*\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)|import\s*['"](\.{1,2}\/[^'"]+)['"]/g;

export function findProblems(root, { vendor = DEFAULT_VENDOR } = {}) {
  const base = resolve(root);
  const missing = [];
  const vendorMissing = [];
  const add = (from, ref, kind) => {
    const target = resolve(dirname(join(base, from)), ref.split(/[?#]/)[0]);
    if (existsSync(target)) return;
    const rel = relative(base, target).replaceAll('\\', '/');
    (vendor.includes(rel) ? vendorMissing : missing).push({ from, ref, kind });
  };

  const files = walk(base).map((f) => relative(base, f).replaceAll('\\', '/'));
  for (const file of files.filter((f) => /\.m?js$/.test(f) && f !== 'sw.js')) {
    const text = readFileSync(join(base, file), 'utf8');
    for (const m of text.matchAll(IMPORT_RE)) add(file, m[1] ?? m[2] ?? m[3], 'import');
  }

  if (files.includes('sw.js')) {
    const sw = readFileSync(join(base, 'sw.js'), 'utf8');
    const shell = /APP_SHELL\s*=\s*\[([\s\S]*?)\]/.exec(sw);
    for (const m of (shell ? shell[1] : '').matchAll(/['"](\.\/[^'"]*)['"]/g)) {
      if (m[1] !== './') add('sw.js', m[1], 'precache');
    }
  }
  if (files.includes('manifest.webmanifest')) {
    const manifest = JSON.parse(readFileSync(join(base, 'manifest.webmanifest'), 'utf8'));
    for (const icon of manifest.icons ?? []) add('manifest.webmanifest', icon.src, 'icon');
  }
  if (files.includes('index.html')) {
    const html = readFileSync(join(base, 'index.html'), 'utf8');
    for (const m of html.matchAll(/\s(?:src|href)="(\.\/[^"]+)"/g)) add('index.html', m[1], 'html');
  }
  return { missing, vendorMissing };
}
