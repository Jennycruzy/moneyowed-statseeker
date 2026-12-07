#!/usr/bin/env node
// Recheck a run with no Statseeker server and no network: recompute everything from the saved Statseeker responses,
// the inventory files and the carrier rule cards, and compare with what the run stated.
//
//   node bin/recheck.mjs [evidence/run]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { SavedStatseeker } from '../src/statseeker.js';
import { readInventory, runAnalysis, stated } from '../src/pipeline.js';
import { CARDS } from '../src/carriers.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.resolve(root, process.argv[2] || 'evidence/run');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const proof = JSON.parse(fs.readFileSync(path.join(dir, 'proof.json'), 'utf8'));
const responses = JSON.parse(fs.readFileSync(path.join(dir, proof.statseeker_responses.file), 'utf8'));
const inventory = readInventory(path.join(root, 'estate'));
const checks = [];
const add = (name, ok, detail = '') => { checks.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? `: ${detail}` : ''}`); };

const { proof_sha256, ...body } = proof;
add('proof file unchanged since the run', sha(JSON.stringify(body)) === proof_sha256, proof_sha256.slice(0, 16));
add(`${responses.length} saved Statseeker responses match the proof`, sha(JSON.stringify(responses)) === proof.statseeker_responses.sha256);
for (const [f, h] of Object.entries(proof.inventory_sha256)) add(`inventory ${f} unchanged`, sha(inventory.raw[f]) === h);
for (const [k, v] of Object.entries(proof.carriers)) add(`${k} rule card unchanged`, sha(JSON.stringify(CARDS[k])) === v.card_sha256, v.url);
const again = await runAnalysis({ ss: new SavedStatseeker(responses), inventory, months: proof.months, asof: proof.asof });
const now = stated(again);
add('every credit recomputed to the same cent', JSON.stringify(now.rows) === JSON.stringify(proof.stated.rows), `${now.rows.length} circuit-months`);
add('totals recomputed the same', JSON.stringify(now.totals) === JSON.stringify(proof.stated.totals), `$${now.totals.all.owed_usd.toLocaleString('en-US')} owed`);
add('contract exit rights recomputed the same', JSON.stringify(now.chronic) === JSON.stringify(proof.stated.chronic), `${now.chronic.length}`);
add('live watch recomputed the same', JSON.stringify(now.watch) === JSON.stringify(proof.stated.watch));
const bad = checks.filter((x) => !x).length;
console.log(bad ? `\n${bad} check(s) failed` : `\nAll ${checks.length} checks passed.`);
process.exit(bad ? 1 : 0);
