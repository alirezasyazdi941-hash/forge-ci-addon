// Pure ZIP reading + security policy. No filesystem access: easy to test, easy to reuse.
import { inflateRawSync, crc32 } from 'node:zlib';

const MB = 1024 * 1024;
export const DEFAULT_LIMITS = Object.freeze({
  maxEntries: 5000,
  maxFileBytes: 100 * MB,
  maxTotalBytes: 500 * MB
});

const IGNORED = [/(^|\/)__MACOSX(\/|$)/, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/];

export class ZipPolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ZipPolicyError';
    this.code = code;
  }
}

/** Reads the central directory. Zip64 and multi-disk archives are rejected explicitly. */
export function parseCentralDirectory(buf) {
  const minEocd = 22;
  let eocd = -1;
  for (let i = buf.length - minEocd; i >= Math.max(0, buf.length - minEocd - 0xffff); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new ZipPolicyError('NOT_ZIP', 'End-of-central-directory record not found.');

  const total = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipPolicyError('ZIP64', 'Zip64 archives are not supported.');
  }
  if (cdOffset + cdSize > buf.length) throw new ZipPolicyError('CORRUPT', 'Central directory is out of range.');

  const entries = [];
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) {
      throw new ZipPolicyError('CORRUPT', 'Invalid central directory entry.');
    }
    const madeBy = buf.readUInt16LE(p + 4);
    const flags = buf.readUInt16LE(p + 8);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const externalAttrs = buf.readUInt32LE(p + 38);
    const rawName = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const unixMode = (madeBy >> 8) === 3 ? externalAttrs >>> 16 : 0;
    entries.push({
      rawName,
      method: buf.readUInt16LE(p + 10),
      crc: buf.readUInt32LE(p + 16),
      compressedSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      localOffset: buf.readUInt32LE(p + 42),
      encrypted: (flags & 1) === 1,
      isDir: rawName.endsWith('/'),
      isSymlink: (unixMode & 0o170000) === 0o120000
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/** Returns the decompressed bytes of one entry, verifying size and CRC-32. */
export function readEntry(buf, entry, maxBytes = DEFAULT_LIMITS.maxFileBytes) {
  const o = entry.localOffset;
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) {
    throw new ZipPolicyError('CORRUPT', `Bad local header for ${entry.rawName}`);
  }
  const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
  const end = start + entry.compressedSize;
  if (end > buf.length) throw new ZipPolicyError('CORRUPT', `Truncated data for ${entry.rawName}`);
  const raw = buf.subarray(start, end);

  let data;
  if (entry.method === 0) data = raw;
  else if (entry.method === 8) {
    try {
      data = inflateRawSync(raw, { maxOutputLength: maxBytes });
    } catch (error) {
      const tooBig = error && error.code === 'ERR_BUFFER_TOO_LARGE';
      throw new ZipPolicyError(tooBig ? 'TOO_LARGE' : 'CORRUPT', `Cannot inflate ${entry.rawName}: ${error.message}`);
    }
  } else throw new ZipPolicyError('METHOD', `Unsupported compression method ${entry.method}`);

  if (data.length !== entry.size) throw new ZipPolicyError('CORRUPT', `Size mismatch for ${entry.rawName}`);
  if (crc32(data) >>> 0 !== entry.crc) throw new ZipPolicyError('CORRUPT', `CRC mismatch for ${entry.rawName}`);
  return data;
}

export function normalizeEntryPath(raw) {
  if (typeof raw !== 'string' || !raw) throw new ZipPolicyError('BAD_PATH', 'Empty path.');
  if (raw.includes('\0')) throw new ZipPolicyError('BAD_PATH', `NUL byte in path: ${JSON.stringify(raw)}`);
  if (raw.includes('\\')) throw new ZipPolicyError('BAD_PATH', `Backslash in path: ${raw}`);
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw)) throw new ZipPolicyError('BAD_PATH', `Absolute path: ${raw}`);
  const parts = raw.split('/').filter((part) => part && part !== '.');
  if (parts.includes('..')) throw new ZipPolicyError('BAD_PATH', `Path traversal: ${raw}`);
  if (!parts.length) throw new ZipPolicyError('BAD_PATH', `Empty path: ${raw}`);
  return parts.join('/');
}

/** If every path shares one top-level folder (GitHub "-main.zip" style), returns "name/". */
export function detectRoot(paths) {
  if (!paths.length) return '';
  const first = paths[0].split('/')[0];
  const shared = paths.every((p) => p.includes('/') && p.split('/')[0] === first);
  return shared ? `${first}/` : '';
}

export function validateEntries(entries, limits = {}, { allowGithub = false, stripRoot = true } = {}) {
  const lim = { ...DEFAULT_LIMITS, ...limits };
  if (entries.length > lim.maxEntries) throw new ZipPolicyError('TOO_MANY', `More than ${lim.maxEntries} entries.`);

  const files = [];
  const skipped = [];
  const seen = new Set();
  let totalBytes = 0;

  for (const entry of entries) {
    const path = normalizeEntryPath(entry.rawName);
    if (IGNORED.some((re) => re.test(path))) { skipped.push({ path, reason: 'junk' }); continue; }
    if (path.split('/').includes('.git')) throw new ZipPolicyError('FORBIDDEN', `.git content is not allowed: ${path}`);
    if (entry.encrypted) throw new ZipPolicyError('ENCRYPTED', `Encrypted entry: ${path}`);
    if (entry.isSymlink) throw new ZipPolicyError('SYMLINK', `Symlink entries are not allowed: ${path}`);
    if (entry.isDir) continue;

    const key = path.toLowerCase();
    if (seen.has(key)) throw new ZipPolicyError('DUPLICATE', `Duplicate path (case-insensitive): ${path}`);
    seen.add(key);

    if (entry.size > lim.maxFileBytes) throw new ZipPolicyError('TOO_LARGE', `File too large: ${path}`);
    totalBytes += entry.size;
    if (totalBytes > lim.maxTotalBytes) throw new ZipPolicyError('TOO_LARGE', 'Total uncompressed size exceeds limit.');
    files.push({ ...entry, path });
  }

  const root = stripRoot ? detectRoot(files.map((f) => f.path)) : '';
  const accepted = [];
  for (const file of files) {
    const rel = root ? file.path.slice(root.length) : file.path;
    if (!allowGithub && (rel === '.github' || rel.startsWith('.github/'))) {
      skipped.push({ path: rel, reason: 'github-dir' });
      continue;
    }
    accepted.push({ ...file, rel });
  }
  if (!accepted.length) throw new ZipPolicyError('EMPTY', 'Archive contains no usable files.');
  return { accepted, skipped, root, totalBytes };
}
