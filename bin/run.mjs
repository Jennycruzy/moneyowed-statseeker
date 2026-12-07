#!/usr/bin/env node
// Reads Statseeker, applies each carrier's SLA, and writes the claims, the totals and a proof file.
//
//   node bin/run.mjs                         against the simulated Statseeker server (started here, on the simulated estate)
//   STATSEEKER_URL=https://ss.example.com STATSEEKER_USER=... STATSEEKER_PASSWORD=... node bin/run.mjs --inventory <dir>
//
// Options: --asof 2026-12-07T12:00:00Z  --months 2026-09,2026-10,2026-11  --out evidence/run  --inventory estate
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Statseeker } from '../src/statseeker.js';
import { createSim } from '../src/statseeker-sim.js';
import { readInventory, runAnalysis, writeOutputs } from '../src/pipeline.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const asof = flag('asof', '2026-12-07T12:00:00Z');
const months = flag('months', '2026-09,2026-10,2026-11').split(',');
const inv = path.resolve(root, flag('inventory', 'estate'));
const out = path.resolve(root, flag('out', 'evidence/run'));

let ss, sim = null;
if (process.env.STATSEEKER_URL) ss = new Statseeker({ url: process.env.STATSEEKER_URL, user: process.env.STATSEEKER_USER, password: process.env.STATSEEKER_PASSWORD });
else {
  sim = createSim({ estateDir: inv, now: asof }).server;
  await new Promise((ok) => sim.listen(0, '127.0.0.1', ok));
  ss = new Statseeker({ url: `http://127.0.0.1:${sim.address().port}`, user: 'api', password: 'statseeker' });
  console.log(`Simulated Statseeker on port ${sim.address().port} (simulated estate in ${path.relative(root, inv)}/)`);
}
const t0 = Date.now();
const inventory = readInventory(inv);
const { result, totals, consistency, watch } = await runAnalysis({ ss, inventory, months, asof });
const files = writeOutputs({ out, result, totals, consistency, watch, inventory, responses: ss.responses, months, asof, source: process.env.STATSEEKER_URL ? 'statseeker' : 'simulated statseeker' });
if (sim) sim.close();

const $ = (n) => `$${Math.round(n).toLocaleString('en-US')}`;
const a = totals.all;
console.log(`\nRead ${ss.responses.length} Statseeker responses in ${((Date.now() - t0) / 1000).toFixed(1)} s; Statseeker's own availability agrees with its event records on ${consistency.agree} of ${consistency.checked} device-months.`);
console.log(`\n${months[0]} to ${months[months.length - 1]}, ${inventory.stores.length} stores, ${inventory.circuits.length} circuits, as of ${asof}:`);
console.log(`  credit owed under the carriers' terms      ${$(a.owed_usd)} (${a.services_owed} circuit-months)`);
console.log(`  still claimable today                      ${$(a.claimable_now_usd)}`);
console.log(`  already lost to claim deadlines            ${$(a.lost_to_deadlines_usd)}`);
console.log(`  lost because no trouble ticket was opened  ${$(a.lost_without_ticket_usd)}`);
console.log(`  an uptime-report claim would ask for       ${$(a.uptime_report_claim_usd)}, of which ${$(a.uptime_report_refused_usd)} the terms do not pay`);
console.log(`  contract exit rights (chronic outages)     ${result.chronic.length}`);
console.log(`  down right now with no ticket open         ${watch.filter((w) => !w.ticket).length} of ${watch.length}`);
console.log(`\nWrote ${files.length} files to ${path.relative(root, out)}/; proof sha256 ${files.proofSha.slice(0, 16)}...`);
