import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { verizonAvailabilityCredit, verizonTtrCredit, lumenCredit, attMissedRestoration, afterMonthEnd, isoDay } from '../src/carriers.js';
import { analyze, intersect, subtract, union, downIntervals } from '../src/claims.js';
import { Statseeker } from '../src/statseeker.js';
import { createSim } from '../src/statseeker-sim.js';
import { readInventory } from '../src/pipeline.js';
import { answerCreditCase } from 'moneyowed/src/slacredit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Verizon availability tables, row by row as printed', () => {
  // single circuit, single router: "< 100% 99.90% 0%", "99.89% 99.50% 5%", ... "Less than 90.00% 100%"
  assert.equal(verizonAvailabilityCredit('single_single', 99.95), 0);
  assert.equal(verizonAvailabilityCredit('single_single', 99.90), 0);
  assert.equal(verizonAvailabilityCredit('single_single', 99.89), 5);
  assert.equal(verizonAvailabilityCredit('single_single', 99.50), 5);
  assert.equal(verizonAvailabilityCredit('single_single', 99.49), 10);
  assert.equal(verizonAvailabilityCredit('single_single', 96.99), 25);
  assert.equal(verizonAvailabilityCredit('single_single', 94.99), 35);
  assert.equal(verizonAvailabilityCredit('single_single', 89.99), 100);
  // dual circuit, dual router: any minute down earns 10%
  assert.equal(verizonAvailabilityCredit('dual_dual', 100), 0);
  assert.equal(verizonAvailabilityCredit('dual_dual', 99.999), 10);
  assert.equal(verizonAvailabilityCredit('dual_dual', 99.89), 15);
  assert.equal(verizonAvailabilityCredit('dual_dual', 96.5), 100);
  // dual circuit, single router: "99.949% 99.90% 5%"
  assert.equal(verizonAvailabilityCredit('dual_single', 99.95), 0);
  assert.equal(verizonAvailabilityCredit('dual_single', 99.949), 5);
  assert.equal(verizonAvailabilityCredit('dual_single', 99.89), 10);
});

test('Verizon time to repair: 3:30:00 5%, 4:00:00 10%, 6 hours plus 15%', () => {
  assert.equal(verizonTtrCredit(3 * 3600 + 29 * 60 + 59), 0);
  assert.equal(verizonTtrCredit(3.5 * 3600), 5);
  assert.equal(verizonTtrCredit(4 * 3600), 10);
  assert.equal(verizonTtrCredit(6 * 3600 - 1), 10);
  assert.equal(verizonTtrCredit(6 * 3600), 15);
});

test('Lumen Gold: 00:04:33 10%, 00:43:01 20%, 04:00:01 30%, 08:00:01 40%, 12:00:01 50%, 20:00:01 100%', () => {
  assert.equal(lumenCredit(272), 0);
  assert.equal(lumenCredit(273), 10);
  assert.equal(lumenCredit(43 * 60), 10);
  assert.equal(lumenCredit(43 * 60 + 1), 20);
  assert.equal(lumenCredit(4 * 3600), 20);
  assert.equal(lumenCredit(4 * 3600 + 1), 30);
  assert.equal(lumenCredit(12 * 3600 + 1), 50);
  assert.equal(lumenCredit(20 * 3600), 50);
  assert.equal(lumenCredit(20 * 3600 + 1), 100);
});

test('AT&T: restored in 24 hours or less owes nothing; deadlines', () => {
  assert.equal(attMissedRestoration(86400), false);
  assert.equal(attMissedRestoration(86401), true);
  assert.equal(isoDay(afterMonthEnd('2026-11', 60)), '2027-01-29'); // Lumen: 60 days after 30 November
  assert.equal(isoDay(afterMonthEnd('2026-09', 60)), '2026-11-29');
});

test('intervals', () => {
  assert.deepEqual(union([[0, 10]], [[5, 20]], [[30, 40]]), [[0, 20], [30, 40]]);
  assert.deepEqual(intersect([[0, 10], [20, 30]], [[5, 25]]), [[5, 10], [20, 25]]);
  assert.deepEqual(subtract([[0, 100]], [[10, 20], [50, 60]]), [[0, 10], [20, 50], [60, 100]]);
});

// a small estate worked by hand
const T = (s) => Date.parse(s) / 1000;
const ev = (device, state, iso) => ({ device, event: 'ping_state', state, time: T(iso) });
const stores = [{ store: 'A', segment: 'Retail', metro: 'X', primary: 'verizon', verizon_design: 'single_single' }, { store: 'B', segment: 'Pharmacy', metro: 'X', primary: 'lumen', verizon_design: '' }];
const circuits = [
  { circuit_id: 'VZ1', device: 'A-VZ1', store: 'A', carrier: 'verizon', role: 'primary', mrc_usd: '1000' },
  { circuit_id: 'ATTA', device: 'A-ATT1', store: 'A', carrier: 'att', role: 'backup', mrc_usd: '150' },
  { circuit_id: 'LUM1', device: 'B-LUM1', store: 'B', carrier: 'lumen', role: 'primary', mrc_usd: '800' },
];

test('hand-worked month: tickets, store power, maintenance, deadlines', () => {
  const events = [
    // Verizon: 50 min down, ticketed after 5 min -> 50/43,200 min -> 99.884% -> 5%; a second 30 min outage, never ticketed, does not count
    ev('A-VZ1', 'down', '2026-11-10T10:00:00Z'), ev('A-VZ1', 'up', '2026-11-10T10:50:00Z'),
    ev('A-VZ1', 'down', '2026-11-12T10:00:00Z'), ev('A-VZ1', 'up', '2026-11-12T10:30:00Z'),
    // AT&T backup: 25 h down, ticket at the start, carrier says NETWORK -> one day's credit, $5
    ev('A-ATT1', 'down', '2026-11-20T00:00:00Z'), ev('A-ATT1', 'up', '2026-11-21T01:00:00Z'),
    // Lumen: down 10:00-12:00, ticket 10:30; the store's router was down 11:00-11:30 (store power) -> 10:30-11:00 + 11:30-12:00 = 1 h -> 20%
    ev('B-LUM1', 'down', '2026-11-05T10:00:00Z'), ev('B-RTR', 'down', '2026-11-05T11:00:00Z'), ev('B-RTR', 'up', '2026-11-05T11:30:00Z'), ev('B-LUM1', 'up', '2026-11-05T12:00:00Z'),
    // Lumen maintenance window, notified: not counted
    ev('B-LUM1', 'down', '2026-11-08T02:00:00Z'), ev('B-LUM1', 'up', '2026-11-08T03:00:00Z'),
  ];
  const tickets = [
    { ticket: 'V-1', carrier: 'verizon', circuit_id: 'VZ1', opened_at: '2026-11-10T10:05:00.000Z', restored_at: '2026-11-10T10:50:00.000Z', carrier_cause: 'NETWORK' },
    { ticket: 'A-1', carrier: 'att', circuit_id: 'ATTA', opened_at: '2026-11-20T00:00:00.000Z', restored_at: '2026-11-21T01:00:00.000Z', carrier_cause: 'NETWORK' },
    { ticket: 'L-1', carrier: 'lumen', circuit_id: 'LUM1', opened_at: '2026-11-05T10:30:00.000Z', restored_at: '2026-11-05T12:00:00.000Z', carrier_cause: 'NETWORK' },
  ];
  const maintenance = [{ carrier: 'lumen', circuit_id: 'LUM1', window_start: '2026-11-08T02:00:00Z', window_end: '2026-11-08T03:00:00Z', notice_sent: '2026-11-01T00:00:00Z' }];
  const r = analyze({ events, circuits, stores, tickets, maintenance, months: ['2026-11'], asof: '2026-12-07T12:00:00Z' });
  const vz = r.rows.find((x) => x.carrier === 'verizon');
  assert.equal(vz.actual.counted_seconds, 50 * 60);
  assert.equal(vz.actual.availability_pct, 99.8843);
  assert.equal(vz.actual.credit_usd, 50);
  assert.equal(vz.last_day_to_claim, '2026-12-10'); // 30 days after the ticket of 10 November
  assert.equal(vz.claimable.credit_usd, 50);
  assert.equal(vz.ticketed.counted_seconds, 80 * 60); // a ticket on the second outage too
  assert.equal(vz.uptime.counted_seconds, 80 * 60);
  const lum = r.rows.find((x) => x.carrier === 'lumen');
  assert.equal(lum.actual.counted_seconds, 3600);
  assert.equal(lum.actual.credit_pct, 20);
  assert.equal(lum.actual.credit_usd, 160);
  assert.equal(lum.last_day_to_claim, '2027-01-29');
  assert.equal(lum.ticketed.counted_seconds, 90 * 60); // from 10:00 instead of 10:30
  assert.equal(lum.uptime.counted_seconds, 3 * 3600); // every down minute, maintenance and power included -> 30%
  assert.equal(lum.uptime.credit_pct, 20);
  const att = r.rows.find((x) => x.carrier === 'att');
  assert.equal(att.actual.credit_usd, 5);
  assert.equal(att.last_day_to_claim, '2026-12-21');
  // a month later, the Verizon claim window has closed
  const late = analyze({ events, circuits, stores, tickets, maintenance, months: ['2026-11'], asof: '2026-12-11T00:00:00Z' });
  assert.equal(late.rows.find((x) => x.carrier === 'verizon').claimable.credit_usd, 0);
});

test('the simulated Statseeker serves exactly the outages the simulation made', async () => {
  const estate = path.join(root, 'estate');
  const truth = JSON.parse(fs.readFileSync(path.join(estate, 'outages.json'), 'utf8'));
  const { server, now } = createSim({ estateDir: estate });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  try {
    const ss = new Statseeker({ url: `http://127.0.0.1:${server.address().port}`, user: 'api', password: 'statseeker' });
    const got = downIntervals(await ss.pingEvents(T('2026-08-01T00:00:00Z'), now + 1), now);
    let n = 0;
    for (const o of truth.outages) { const m = (got.get(o.device) || []).find((x) => x.start === o.start); assert.ok(m, `${o.device} ${o.start}`); assert.equal(m.end, o.end ?? now); n++; }
    assert.equal(n, [...got.values()].reduce((t, l) => t + l.length, 0));
    await assert.rejects(new Statseeker({ url: `http://127.0.0.1:${server.address().port}`, user: 'api', password: 'wrong' }).login());
  } finally { server.close(); }
});

test("MONEY OWED's circuit SLA solver agrees on every Verizon single-circuit availability credit", () => {
  const run = path.join(root, 'evidence', 'run', 'circuit-months.csv');
  if (!fs.existsSync(run)) return;
  const inventory = readInventory(path.join(root, 'estate'));
  const events = JSON.parse(fs.readFileSync(path.join(root, 'evidence', 'run', 'statseeker-responses.json'), 'utf8')).filter((x) => x.path.includes('event_record')).flatMap((x) => x.body.data.objects[0].data);
  const r = analyze({ events, ...inventory, months: ['2026-09', '2026-10', '2026-11'], asof: '2026-12-07T12:00:00Z' });
  const rows = r.rows.filter((x) => x.carrier === 'verizon' && x.design === 'single_single' && x.actual.counted_seconds > 0);
  assert.ok(rows.length > 50);
  const MON = { '09': 'Sep', '10': 'Oct', '11': 'Nov' };
  for (const x of rows) {
    const c = answerCreditCase(`SLA 99.9%/mo; credit of MRC 5%<99.9,10%<99.5,15%<99,25%<97,35%<95,50%<93,100%<90. ${MON[x.month.slice(5)]}26: circuit down ${(x.actual.counted_seconds / 60).toFixed(4)} min.`);
    assert.equal(c.credit_pct_owed, x.actual.availability_credit_pct, `${x.circuit_id} ${x.month}`);
  }
});
