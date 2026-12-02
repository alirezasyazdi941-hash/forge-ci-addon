#!/usr/bin/env node
// Safe ZIP extraction CLI. Dependency-free; all policy lives in lib/zip-policy.mjs.
import { readFileSync, writeFileSync, mkdirSync, existsSync, lstatSync } from 'node:fs';
import { resolve, dirname, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { parseCentralDirectory, readEntry, validateEntries, DEFAULT_LIMITS } from './lib/zip-policy.mjs';

export function extractZip({ zipPath, destDir, limits = {}, stripRoot = true, allowGithub = false }) {
  const buf = readFileSync(zipPath);
  const lim = { ...DEFAULT_LIMITS, ...limits };
  const plan = validateEntries(parseCentralDirectory(buf), lim, { stripRoot, allowGithub });

  // Phase 1: decode everything in memory. Nothing touches disk if any entry is bad.
  const decoded = plan.accepted.map((file) => ({ file, data: readEntry(buf, file, lim.maxFileBytes) }));

  // Phase 2: write, with a second containment check as defense in depth.
  const base = resolve(destDir);
  const stats = { created: 0, updated: 0, unchanged: 0 };
  for (const { file, data } of decoded) {
    const target = resolve(base, file.rel);
    if (target !== base && !target.startsWith(base + sep)) throw new Error(`Escapes destination: ${file.rel}`);
    if (existsSync(target)) {
      if (lstatSync(target).isSymbolicLink()) throw new Error(`Refusing to write through symlink: ${file.rel}`);
      if (readFileSync(target).equals(data)) { stats.unchanged++; continue; }
      stats.updated++;
    } else stats.created++;
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  return { root: plan.root, files: plan.accepted.length, bytes: plan.totalBytes, skipped: plan.skipped, ...stats };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { values } = parseArgs({
    options: {
      zip: { type: 'string' },
      dest: { type: 'string', default: '.' },
      'keep-root': { type: 'boolean', default: false },
      'allow-github': { type: 'boolean', default: false },
      'max-total-mb': { type: 'string' }
    }
  });
  if (!values.zip) { console.error('Usage: unzip-safe.mjs --zip <file> [--dest <dir>] [--keep-root] [--allow-github]'); process.exit(2); }
  try {
    const limits = values['max-total-mb'] ? { maxTotalBytes: Number(values['max-total-mb']) * 1024 * 1024 } : {};
    const result = extractZip({
      zipPath: values.zip, destDir: values.dest, limits,
      stripRoot: !values['keep-root'], allowGithub: values['allow-github']
    });
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`unzip-safe: ${error.code ? `[${error.code}] ` : ''}${error.message}`);
    process.exit(1);
  }
}
