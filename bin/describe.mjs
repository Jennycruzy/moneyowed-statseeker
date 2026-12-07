#!/usr/bin/env node
// Before the first run against a real Statseeker server: ask it to describe the two resources this tool reads, and
// check that every field the tool uses is there.
//
//   STATSEEKER_URL=https://ss.example.com STATSEEKER_USER=... STATSEEKER_PASSWORD=... node bin/describe.mjs
//   (no STATSEEKER_URL: runs against the simulated server)
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Statseeker } from '../src/statseeker.js';
import { createSim } from '../src/statseeker-sim.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let sim = null, url = process.env.STATSEEKER_URL, user = process.env.STATSEEKER_USER, password = process.env.STATSEEKER_PASSWORD;
if (!url) { sim = createSim({ estateDir: path.join(root, 'estate') }).server; await new Promise((ok) => sim.listen(0, '127.0.0.1', ok)); url = `http://127.0.0.1:${sim.address().port}`; user = 'api'; password = 'statseeker'; }
const ss = new Statseeker({ url, user, password });
await ss.login();
const NEED = { cdt_device: ['id', 'name', 'ping_state'], event_record: ['time', 'device', 'event', 'state'] };
let bad = 0;
for (const [res, fields] of Object.entries(NEED)) {
  const r = await fetch(`${url}/api/v2.1/${res}/describe?links=none`, { headers: { authorization: `Bearer ${ss.token}`, accept: 'application/json' } });
  const text = await r.text();
  for (const f of fields) { const ok = new RegExp(`"${f}"`).test(text); if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'MISSING'} ${res}.${f}`); }
}
if (sim) sim.close();
console.log(bad ? `\n${bad} field(s) missing: tell us which, and the field names your server uses.` : '\nEvery field this tool reads is described by the server.');
process.exit(bad ? 1 : 0);
