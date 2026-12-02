#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { findProblems } from './lib/integrity.mjs';

const { values } = parseArgs({ options: { root: { type: 'string', default: '.' }, strict: { type: 'boolean', default: false } } });
const { missing, vendorMissing } = findProblems(values.root);
const gh = process.env.GITHUB_ACTIONS === 'true';

for (const p of vendorMissing) console.log(`${gh ? '::notice::' : ''}vendor file not built yet: ${p.ref} (from ${p.from}) - run npm run build:vendor`);
for (const p of missing) console.log(`${gh ? (values.strict ? '::error::' : '::warning::') : ''}missing ${p.kind}: ${p.ref} (from ${p.from})`);
console.log(`integrity: ${missing.length} missing, ${vendorMissing.length} vendor pending`);
process.exit(values.strict && missing.length ? 1 : 0);
