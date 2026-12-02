import test from 'node:test';
import assert from 'node:assert/strict';
import { makeZip } from './helpers/make-zip.mjs';
import {
  parseCentralDirectory, readEntry, normalizeEntryPath, detectRoot, validateEntries, ZipPolicyError
} from '../scripts/lib/zip-policy.mjs';

const plan = (entries, ...rest) => validateEntries(parseCentralDirectory(makeZip(entries)), ...rest);
const code = (c) => (e) => e instanceof ZipPolicyError && e.code === c;

test('normalizeEntryPath accepts normal paths and cleans ./ and //', () => {
  assert.equal(normalizeEntryPath('a/b.js'), 'a/b.js');
  assert.equal(normalizeEntryPath('./a//b.js'), 'a/b.js');
  assert.equal(normalizeEntryPath('پوشه/فایل.txt'), 'پوشه/فایل.txt');
});

test('normalizeEntryPath rejects traversal, absolute, backslash, NUL, empty', () => {
  for (const bad of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\b', 'a\0b', '', './']) {
    assert.throws(() => normalizeEntryPath(bad), code('BAD_PATH'), bad);
  }
});

test('detectRoot only strips a single shared top-level folder', () => {
  assert.equal(detectRoot(['r/a', 'r/b/c']), 'r/');
  assert.equal(detectRoot(['r/a', 's/b']), '');
  assert.equal(detectRoot(['top.txt', 'r/a']), '');
});

test('validateEntries strips root, skips junk and .github', () => {
  const r = plan([
    { name: 'proj-main/' }, { name: 'proj-main/app.js', data: 'x' },
    { name: 'proj-main/__MACOSX/a' }, { name: 'proj-main/.DS_Store' },
    { name: 'proj-main/.github/workflows/x.yml', data: 'y' }
  ]);
  assert.deepEqual(r.accepted.map((f) => f.rel), ['app.js']);
  assert.equal(r.root, 'proj-main/');
  assert.deepEqual(r.skipped.map((s) => s.reason).sort(), ['github-dir', 'junk', 'junk']);
});

test('allowGithub keeps .github content', () => {
  const r = plan([{ name: 'r/.github/a.yml', data: 'y' }, { name: 'r/a.js', data: 'x' }], {}, { allowGithub: true });
  assert.equal(r.accepted.length, 2);
});

test('rejects traversal, .git, symlink, encrypted, duplicates', () => {
  assert.throws(() => plan([{ name: '../evil', data: 'x' }]), code('BAD_PATH'));
  assert.throws(() => plan([{ name: 'a/.git/config', data: 'x' }]), code('FORBIDDEN'));
  assert.throws(() => plan([{ name: 'a/l', data: '/etc/passwd', symlink: true }]), code('SYMLINK'));
  assert.throws(() => plan([{ name: 'a/s', data: 'x', encrypted: true }]), code('ENCRYPTED'));
  assert.throws(() => plan([{ name: 'a/X.js', data: '1' }, { name: 'a/x.js', data: '2' }]), code('DUPLICATE'));
});

test('enforces entry-count, per-file and total limits; empty archive rejected', () => {
  const two = [{ name: 'a', data: '12345' }, { name: 'b', data: '12345' }];
  assert.throws(() => plan(two, { maxEntries: 1 }), code('TOO_MANY'));
  assert.throws(() => plan(two, { maxFileBytes: 4 }), code('TOO_LARGE'));
  assert.throws(() => plan(two, { maxTotalBytes: 9 }), code('TOO_LARGE'));
  assert.throws(() => plan([{ name: 'a/' }]), code('EMPTY'));
});

test('readEntry round-trips stored and deflated data', () => {
  const zip = makeZip([{ name: 'a', data: 'hello' }, { name: 'b', data: 'x'.repeat(1000), method: 'deflate' }]);
  const [a, b] = parseCentralDirectory(zip);
  assert.equal(readEntry(zip, a).toString(), 'hello');
  assert.equal(readEntry(zip, b).length, 1000);
});

test('readEntry detects CRC mismatch and inflate bombs', () => {
  const bad = makeZip([{ name: 'a', data: 'hello', badCrc: true }]);
  assert.throws(() => readEntry(bad, parseCentralDirectory(bad)[0]), code('CORRUPT'));
  const bomb = makeZip([{ name: 'z', data: Buffer.alloc(2_000_000), method: 'deflate' }]);
  assert.throws(() => readEntry(bomb, parseCentralDirectory(bomb)[0], 100_000), code('TOO_LARGE'));
});

test('parseCentralDirectory rejects non-zip and truncated input', () => {
  assert.throws(() => parseCentralDirectory(Buffer.from('not a zip at all, definitely not')), code('NOT_ZIP'));
  const zip = makeZip([{ name: 'a', data: 'hello' }]);
  assert.throws(() => parseCentralDirectory(zip.subarray(0, zip.length - 10)), ZipPolicyError);
});
