import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { makeZip } from './helpers/make-zip.mjs';
import { extractZip } from '../scripts/unzip-safe.mjs';

const sandbox = () => {
  const dir = mkdtempSync(join(tmpdir(), 'forge-unzip-'));
  return { dir, dest: join(dir, 'dest'), zip: (name, entries) => { const p = join(dir, name); writeFileSync(p, makeZip(entries)); return p; }, done: () => rmSync(dir, { recursive: true, force: true }) };
};

test('extracts, strips root, supports Persian names, is idempotent', () => {
  const s = sandbox();
  try {
    const zipPath = s.zip('a.zip', [
      { name: 'forge-main/app.js', data: 'console.log(1)', method: 'deflate' },
      { name: 'forge-main/css/فایل.css', data: 'a{}' }
    ]);
    const first = extractZip({ zipPath, destDir: s.dest });
    assert.deepEqual([first.created, first.updated, first.unchanged], [2, 0, 0]);
    assert.equal(readFileSync(join(s.dest, 'css/فایل.css'), 'utf8'), 'a{}');
    const second = extractZip({ zipPath, destDir: s.dest });
    assert.deepEqual([second.created, second.updated, second.unchanged], [0, 0, 2]);
    writeFileSync(join(s.dest, 'app.js'), 'changed');
    assert.equal(extractZip({ zipPath, destDir: s.dest }).updated, 1);
  } finally { s.done(); }
});

test('a malicious archive writes nothing at all (all-or-nothing)', () => {
  const s = sandbox();
  try {
    const zipPath = s.zip('evil.zip', [{ name: 'ok.txt', data: 'fine' }, { name: '../escape.txt', data: 'bad' }]);
    assert.throws(() => extractZip({ zipPath, destDir: s.dest }), /traversal/i);
    assert.equal(existsSync(s.dest), false);
    assert.equal(existsSync(join(s.dir, 'escape.txt')), false);
  } finally { s.done(); }
});

test('corrupt entry later in the archive prevents any write', () => {
  const s = sandbox();
  try {
    const zipPath = s.zip('c.zip', [{ name: 'a.txt', data: 'a' }, { name: 'b.txt', data: 'b', badCrc: true }]);
    assert.throws(() => extractZip({ zipPath, destDir: s.dest }), /CRC/);
    assert.equal(existsSync(s.dest), false);
  } finally { s.done(); }
});

test('zip bomb is stopped by the per-file limit', () => {
  const s = sandbox();
  try {
    const zipPath = s.zip('b.zip', [{ name: 'z.bin', data: Buffer.alloc(3_000_000), method: 'deflate' }]);
    assert.throws(() => extractZip({ zipPath, destDir: s.dest, limits: { maxFileBytes: 1_000_000 } }), /too large/i);
  } finally { s.done(); }
});

test('CLI prints JSON on success and exits 1 with a coded message on failure', () => {
  const s = sandbox();
  try {
    const cli = new URL('../scripts/unzip-safe.mjs', import.meta.url).pathname;
    const ok = s.zip('ok.zip', [{ name: 'r/a.txt', data: 'a' }]);
    const out = JSON.parse(execFileSync(process.execPath, [cli, '--zip', ok, '--dest', s.dest]).toString());
    assert.equal(out.files, 1);
    const bad = s.zip('bad.zip', [{ name: 'x/l', data: 'y', symlink: true }]);
    const r = spawnSync(process.execPath, [cli, '--zip', bad, '--dest', s.dest]);
    assert.equal(r.status, 1);
    assert.match(r.stderr.toString(), /\[SYMLINK\]/);
    assert.deepEqual(readdirSync(s.dest), ['a.txt']);
  } finally { s.done(); }
});
