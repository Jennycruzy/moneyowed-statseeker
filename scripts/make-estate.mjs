// Makes the SIMULATED store estate: 2,000 US stores (retail and pharmacy), their WAN circuits, what went down from
// 1 September to 7 December 2026, the trouble tickets the stores' network team opened, and the carriers' maintenance
// notices. Nobody outside a chain has its real circuit telemetry, so this estate is made up, on a fixed seed, so every
// number in the results can be rechecked. The carriers' credit terms are NOT made up: they are in carriers/.
//
//   node scripts/make-estate.mjs            writes estate/
//
// estate/outages.json is the simulation's ground truth (what really went down, and why). Only the simulated Statseeker
// server reads it, to serve telemetry; the claim engine never reads it.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'estate');
fs.mkdirSync(out, { recursive: true });

// mulberry32: the same seed always makes the same estate
let seed = 20261207;
const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const normal = () => Math.sqrt(-2 * Math.log(rnd() || 1e-9)) * Math.cos(2 * Math.PI * rnd());
const T = (iso) => Date.parse(iso) / 1000;

const START = T('2026-09-01T00:00:00Z');
const NOW = T('2026-12-07T12:00:00Z');
const METROS = ['Dallas', 'Atlanta', 'Phoenix', 'Chicago', 'Tampa', 'Denver', 'Charlotte', 'Columbus', 'Houston', 'Nashville', 'St. Louis', 'Sacramento'];
const MRC = { verizon_single_single: 950, verizon_dual_dual: 1800, lumen: 880, att: 165 };

// ---------- stores and circuits
const stores = [], circuits = [], devices = [];
for (let i = 1; i <= 2000; i++) {
  const id = `S${String(i).padStart(4, '0')}`;
  const segment = rnd() < 0.35 ? 'Pharmacy' : 'Retail';
  const metro = pick(METROS);
  const primary = rnd() < 0.55 ? 'verizon' : 'lumen';
  const design = primary === 'verizon' ? (rnd() < 0.15 ? 'dual_dual' : 'single_single') : null;
  stores.push({ store: id, segment, metro, primary, verizon_design: design || '' });
  devices.push({ name: `${id}-RTR`, store: id, role: 'router', ip: `10.${Math.floor(i / 250)}.${i % 250}.1` });
  const add = (carrier, n, product, mrc) => {
    const name = `${id}-${carrier === 'verizon' ? 'VZ' : carrier === 'lumen' ? 'LUM' : 'ATT'}${n}`;
    const cid = carrier === 'verizon' ? `VZ/IDM/${String(700000 + i * 3 + n)}` : carrier === 'lumen' ? `LUM-DIA-${String(4410000 + i)}` : `ATT-BI-${String(9100000 + i)}`;
    circuits.push({ circuit_id: cid, device: name, store: id, carrier, product, role: carrier === 'att' ? 'backup' : 'primary', mrc_usd: mrc });
    devices.push({ name, store: id, role: carrier === 'att' ? 'backup' : 'primary', ip: `10.${100 + Math.floor(i / 250)}.${i % 250}.${n + (carrier === 'att' ? 10 : 0)}` });
  };
  if (primary === 'verizon') {
    add('verizon', 1, `Internet Dedicated - Managed (${design.replace('_', ' circuit, ').replace(/$/, ' router')})`, design === 'dual_dual' ? MRC.verizon_dual_dual : MRC.verizon_single_single);
    if (design === 'dual_dual') add('verizon', 2, 'Internet Dedicated - Managed (dual circuit, dual router)', 0); // the site's MRC is on circuit 1
  } else add('lumen', 1, 'Lumen Internet (On-Net, Gold)', MRC.lumen);
  add('att', 1, 'AT&T Business Internet (backup)', MRC.att);
}

// ---------- what went down
const outages = []; // { device, start, end|null, cause }
const tickets = []; const maintenance = [];
let tk = 0;
const ticketFor = (c, start, end, cause, p, delayMin) => {
  if (rnd() >= p) return;
  const opened = start + Math.round(delayMin * 60);
  if (end != null && opened >= end) return; // restored before anyone called
  const code = { network: 'NETWORK', access: 'ACCESS_FACILITY', power: 'CUSTOMER_POWER' }[cause] || 'NETWORK';
  tickets.push({ ticket: `${c.carrier.toUpperCase()}-${String(++tk).padStart(6, '0')}`, carrier: c.carrier, circuit_id: c.circuit_id, opened_at: new Date(opened * 1000).toISOString(), restored_at: end == null ? '' : new Date(end * 1000).toISOString(), carrier_cause: code });
};
const delay = (mean) => Math.max(3, -mean * Math.log(rnd() || 1e-9));
const duration = (medianMin, spread) => Math.min(2400, Math.max(3, Math.exp(Math.log(medianMin) + spread * normal()))) * 60;
const storeOf = new Map(stores.map((s) => [s.store, s]));
const circuitsOf = new Map(); for (const c of circuits) circuitsOf.set(c.store, [...(circuitsOf.get(c.store) || []), c]);

const months = [['2026-09-01', '2026-10-01'], ['2026-10-01', '2026-11-01'], ['2026-11-01', '2026-12-01'], ['2026-12-01', '2026-12-07T12:00:00']];
for (const [a, b] of months) {
  const from = T(`${a}T00:00:00Z`), to = T(b.includes('T') ? `${b}Z` : `${b}T00:00:00Z`);
  const span = to - from, frac = span / (30 * 86400);
  for (const c of circuits) {
    const s = storeOf.get(c.store);
    const pOut = (c.role === 'backup' ? 0.05 : 0.035) * frac;
    if (rnd() < pOut) {
      const start = from + Math.floor(rnd() * span);
      let end = start + Math.round(duration(c.role === 'backup' ? 150 : 70, 1.25));
      if (end > NOW) end = rnd() < 0.5 ? null : NOW - 60;
      const cause = rnd() < (c.carrier === 'att' ? 0.5 : 0.75) ? 'network' : 'access';
      outages.push({ device: c.device, start, end, cause });
      // who notices: a single-circuit store that drops offline calls; a backup or one of two circuits often goes unseen
      const storeDark = c.role === 'primary' && !(s.verizon_design === 'dual_dual');
      ticketFor(c, start, end, cause, c.role === 'backup' ? 0.3 : storeDark ? 0.8 : 0.45, delay(storeDark ? 35 : 90));
    }
    // planned maintenance, notified by the carrier ahead of time
    if (c.carrier !== 'att' && rnd() < 0.02 * frac) {
      const day = from + Math.floor(rnd() * Math.max(1, Math.floor(span / 86400))) * 86400;
      const start = day + 2 * 3600 + Math.floor(rnd() * 4) * 900, end = start + (60 + Math.floor(rnd() * 4) * 45) * 60;
      if (end < NOW) {
        outages.push({ device: c.device, start, end, cause: 'maintenance' });
        maintenance.push({ carrier: c.carrier, circuit_id: c.circuit_id, window_start: new Date(start * 1000).toISOString(), window_end: new Date(end * 1000).toISOString(), notice_sent: new Date((start - 7 * 86400) * 1000).toISOString() });
      }
    }
  }
  // site power loss: router and every circuit down together (the store's own power, so no carrier credit)
  for (const s of stores) {
    if (rnd() < 0.01 * frac) {
      const start = from + Math.floor(rnd() * span), end = Math.min(NOW - 60, start + Math.round(duration(120, 0.9)));
      outages.push({ device: `${s.store}-RTR`, start, end, cause: 'power' });
      for (const c of circuitsOf.get(s.store)) { outages.push({ device: c.device, start, end, cause: 'power' }); if (c.role === 'primary') ticketFor(c, start, end, 'power', 0.3, delay(40)); }
    }
  }
}

// regional carrier events (made up, like the rest of the estate)
const regional = [
  { carrier: 'lumen', metro: 'Dallas', start: '2026-10-14T13:20:00Z', minutes: 460, why: 'fiber cut on a Lumen metro ring' },
  { carrier: 'verizon', metro: 'Atlanta', start: '2026-11-03T15:05:00Z', minutes: 232, why: 'Verizon aggregation router failure' },
  { carrier: 'att', metro: 'Phoenix', start: '2026-11-18T22:40:00Z', minutes: 1890, why: 'AT&T broadband core outage' },
  { carrier: 'lumen', metro: 'Tampa', start: '2026-11-21T09:10:00Z', minutes: 1510, why: 'Lumen long-haul outage' },
  { carrier: 'verizon', metro: 'Chicago', start: '2026-09-22T18:30:00Z', minutes: 95, why: 'Verizon BGP misconfiguration' },
];
for (const e of regional) {
  const start = T(e.start), end = start + e.minutes * 60;
  for (const c of circuits.filter((x) => x.carrier === e.carrier && storeOf.get(x.store).metro === e.metro)) {
    outages.push({ device: c.device, start, end, cause: 'network', event: e.why });
    const s = storeOf.get(c.store);
    ticketFor(c, start, end, 'network', c.role === 'backup' ? 0.35 : s.verizon_design === 'dual_dual' ? 0.6 : 0.85, delay(c.role === 'backup' ? 180 : 45));
  }
}

// circuits down right now (7 Dec 12:00 UTC), for the live watch: some with a trouble ticket open, some without
for (const c of circuits.filter((x) => x.role === 'primary' && x.mrc_usd > 0).filter((_, k) => k % 311 === 7)) {
  const start = NOW - Math.round((20 + rnd() * 280) * 60);
  outages.push({ device: c.device, start, end: null, cause: 'network' });
  ticketFor(c, start, null, 'network', 0.5, delay(30));
}

// merge overlapping intervals per device (a device is either down or up)
const byDev = new Map();
for (const o of outages) byDev.set(o.device, [...(byDev.get(o.device) || []), o]);
const merged = [];
for (const [device, list] of byDev) {
  list.sort((x, y) => x.start - y.start);
  let cur = null;
  for (const o of list) {
    const e = o.end ?? Infinity;
    if (cur && o.start <= (cur.end ?? Infinity)) { if (e > (cur.end ?? Infinity) || o.end == null) cur.end = o.end == null ? null : Math.max(cur.end ?? 0, o.end); cur.causes.push(o.cause); }
    else { cur = { device, start: o.start, end: o.end, causes: [o.cause], ...(o.event ? { event: o.event } : {}) }; merged.push(cur); }
  }
}
merged.sort((x, y) => x.start - y.start || x.device.localeCompare(y.device));
tickets.sort((x, y) => x.opened_at.localeCompare(y.opened_at));

const csv = (rows) => [Object.keys(rows[0]).join(','), ...rows.map((r) => Object.values(r).map((v) => (/[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(','))].join('\n') + '\n';
fs.writeFileSync(path.join(out, 'stores.csv'), csv(stores));
fs.writeFileSync(path.join(out, 'circuits.csv'), csv(circuits));
fs.writeFileSync(path.join(out, 'tickets.csv'), csv(tickets));
fs.writeFileSync(path.join(out, 'maintenance.csv'), csv(maintenance));
fs.writeFileSync(path.join(out, 'outages.json'), JSON.stringify({ note: 'SIMULATED ground truth: what went down and why. Read only by the simulated Statseeker server.', now: new Date(NOW * 1000).toISOString(), devices, regional_events: regional, outages: merged }, null, 0));
console.log(`${stores.length} stores (${stores.filter((s) => s.segment === 'Pharmacy').length} pharmacies), ${circuits.length} circuits, ${devices.length} monitored devices`);
console.log(`${merged.length} device outages, ${tickets.length} trouble tickets, ${maintenance.length} maintenance windows`);
