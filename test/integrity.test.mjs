import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { findProblems } from '../scripts/lib/integrity.mjs';

function project(files) {
  const dir = mkdtempSync(join(tmpdir(), 'forge-int-'));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test('clean project has no problems', () => {
  const p = project({ 'app.js': "import { a } from './a.js';\nawait import('./b.js');", 'a.js': 'export const a=1', 'b.js': '' });
  try { assert.deepEqual(findProblems(p.dir), { missing: [], vendorMissing: [] }); } finally { p.done(); }
});

test('reports missing static and dynamic imports; vendor files are classified separately', () => {
  const p = project({ 'app.js': "import { x } from './router.js';\nimport * as f from './fflate.js';\nimport('./nope.js');" });
  try {
    const r = findProblems(p.dir);
    assert.deepEqual(r.missing.map((m) => m.ref).sort(), ['./nope.js', './router.js']);
    assert.deepEqual(r.vendorMissing.map((m) => m.ref), ['./fflate.js']);
  } finally { p.done(); }
});

test('checks service-worker precache, manifest icons and index.html references', () => {
  const p = project({
    'sw.js': "const APP_SHELL = [\n './',\n './index.html',\n './gone.js'\n];",
    'manifest.webmanifest': JSON.stringify({ icons: [{ src: './icon.svg' }] }),
    'index.html': '<link rel="stylesheet" href="./app.css"><script src="https://cdn.example/x.js"></script>'
  });
  try {
    const kinds = findProblems(p.dir).missing.map((m) => `${m.kind}:${m.ref}`).sort();
    assert.deepEqual(kinds, ['html:./app.css', 'icon:./icon.svg', 'precache:./gone.js']);
  } finally { p.done(); }
});
