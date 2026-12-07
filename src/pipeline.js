// Inventory in, Statseeker read, claims out. Shared by the run, the watch and the offline recheck.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { analyze, totals as sumUp, downIntervals, clip, total } from './claims.js';
import { CARDS, monthStart, monthEnd, DAY } from './carriers.js';

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

export function parseCsv(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { f += '"'; i++; } else if (ch === '"') q = false; else f += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(f); f = ''; } else if (ch === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (ch !== '\r') f += ch;
  }
  if (f || row.length) { row.push(f); rows.push(row); }
  const [head, ...rest] = rows;
  return rest.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
}

export const INVENTORY_FILES = ['stores.csv', 'circuits.csv', 'tickets.csv', 'maintenance.csv'];
export function readInventory(dir) {
  const raw = Object.fromEntries(INVENTORY_FILES.map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]));
  return { dir, raw, stores: parseCsv(raw['stores.csv']), circuits: parseCsv(raw['circuits.csv']), tickets: parseCsv(raw['tickets.csv']), maintenance: parseCsv(raw['maintenance.csv']) };
}

export async function runAnalysis({ ss, inventory, months, asof }) {
  const now = Math.floor(Date.parse(asof) / 1000);
  const from = monthStart(months[0]) - 30 * DAY; // an outage that began before the first month still has its "down" record
  const events = await ss.pingEvents(from, now + 1);
  const result = analyze({ events, circuits: inventory.circuits, stores: inventory.stores, tickets: inventory.tickets, maintenance: inventory.maintenance, months, asof });
  const totals = sumUp(result);

  // Statseeker's own availability figure, per device and month, against the event records
  const down = downIntervals(events, now);
  let checked = 0, agree = 0; const disagree = [];
  for (const ym of months) {
    const a = monthStart(ym), b = Math.min(monthEnd(ym), now);
    for (const d of await ss.availability(a, b)) {
      const mine = total(clip((down.get(d.name) || []).map((o) => [o.start, o.end]), a, b));
      checked++; if (Math.abs((d.ping_state?.avl_outTime ?? -1) - mine) <= 1) agree++; else if (disagree.length < 20) disagree.push({ device: d.name, month: ym, statseeker_seconds: d.ping_state?.avl_outTime, from_events: mine });
    }
  }

  // live: circuits down right now, and whether a trouble ticket is open for each
  const circuitByDevice = new Map(inventory.circuits.map((c) => [c.device, c]));
  const watch = [];
  for (const d of await ss.downNow()) {
    const c = circuitByDevice.get(d.name); if (!c) continue;
    const since = (down.get(d.name) || []).find((o) => o.ongoing)?.start ?? null;
    const ticket = inventory.tickets.find((t) => t.circuit_id === c.circuit_id && !t.restored_at && (since == null || Date.parse(t.opened_at) / 1000 >= since)) || null;
    const mins = since == null ? null : Math.round((now - since) / 60);
    const routerDown = (down.get(`${c.store}-RTR`) || []).some((o) => o.ongoing);
    let why;
    if (routerDown) why = 'the store router is down too: likely the store\'s own power, which no carrier credits';
    else if (c.carrier === 'verizon') why = ticket ? `ticket ${ticket.ticket} open: the outage counts toward Availability and the repair clock runs from ${ticket.opened_at.slice(11, 16)} UTC` : `no ticket: Verizon does not count an interruption "for which no trouble ticket was opened"; down ${mins} min so far`;
    else if (c.carrier === 'lumen') { const lost = ticket ? Math.round((Date.parse(ticket.opened_at) / 1000 - since) / 60) : mins; why = ticket ? `ticket ${ticket.ticket} open; the ${lost} min before it do not count ("measured from the time a trouble ticket is opened")` : `no ticket: all ${mins} min so far do not count until a ticket is opened`; }
    else why = ticket ? `ticket ${ticket.ticket} open: AT&T must restore within 24 h of it` : 'no ticket: the 24-hour restoration clock has not started';
    watch.push({ device: d.name, circuit_id: c.circuit_id, store: c.store, carrier: c.carrier, role: c.role, down_since: since == null ? null : new Date(since * 1000).toISOString(), minutes_down: mins, ticket: ticket?.ticket || null, router_down: routerDown, action: !ticket && !routerDown ? 'OPEN A TROUBLE TICKET NOW' : 'none', why });
  }
  return { result, totals, consistency: { checked, agree, disagree }, watch };
}

const iso = (s) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const min = (s) => Math.round(s / 60);
const $ = (n) => `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const csv = (rows) => (rows.length ? [Object.keys(rows[0]).join(','), ...rows.map((r) => Object.values(r).map((v) => (/[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : v ?? '')).join(','))].join('\n') + '\n' : '');

const HOW = {
  verizon: `How to claim (Verizon SLA 5.2.2.1): "Requests for credit must be submitted in writing to the account team within 30 days of opening a Trouble Ticket." Each line gives the date, the time the outage began and ended, the site and the circuit ID, as the SLA asks.`,
  lumen: `How to claim (Lumen SLA section 8): "Customer must notify Lumen of requests for service credits within 60 days after the end of the month in which the event occurred", through Customer Service or "a written request with sufficient detail to identify the Affected Service".`,
  att: `How to claim (AT&T Internet SLA): "Customer may request a Service credit within 30 days after the event giving rise to the credit by contacting AT&T Internet Customer Care support." Quote the Verifiable Trouble Ticket number on each line.`,
};

// the stable part of a run: what a recheck must reproduce exactly
export function stated({ result, totals, consistency, watch }) {
  return {
    totals, chronic: result.chronic, offline: result.offline, consistency: { checked: consistency.checked, agree: consistency.agree },
    watch: watch.map((w) => ({ circuit_id: w.circuit_id, minutes_down: w.minutes_down, ticket: w.ticket, action: w.action })),
    rows: result.rows.map((r) => ({ carrier: r.carrier, month: r.month, circuit_id: r.circuit_id, actual: r.actual.credit_usd, claimable: r.claimable.credit_usd, ticketed: r.ticketed.credit_usd, uptime: r.uptime.credit_usd })),
  };
}

export function writeOutputs({ out, result, totals, consistency, watch, inventory, responses, months, asof, source }) {
  fs.rmSync(out, { recursive: true, force: true });
  for (const d of ['claims', 'letters']) fs.mkdirSync(path.join(out, d), { recursive: true });
  const files = [];
  const put = (rel, text) => { fs.writeFileSync(path.join(out, rel), text); files.push(rel); };

  // every circuit-month with an outage, all four ways
  put('circuit-months.csv', csv(result.rows.map((r) => ({ carrier: r.carrier, month: r.month, store: r.store, segment: r.segment, metro: r.metro, circuit_id: r.circuit_id, mrc_usd: r.mrc_usd,
    outages: r.outages.length, tickets: r.outages.filter((o) => o.ticket).length, statseeker_down_min: min(r.outages.reduce((t, o) => t + total(clip(o.raw, monthStart(r.month), monthEnd(r.month))), 0)),
    owed_usd: r.actual.credit_usd, claimable_now_usd: r.claimable.credit_usd, with_tickets_usd: r.ticketed.credit_usd, uptime_report_usd: r.uptime.credit_usd, last_day_to_claim: r.last_day_to_claim || '' }))));
  put('outages.csv', csv(result.outages.map((o) => ({ circuit_id: o.circuit_id, store: o.store, carrier: o.carrier, role: o.role, start: iso(o.start), end: o.ongoing ? '' : iso(o.end), down_min: min(o.down_seconds),
    store_power_min: min(o.excused_power_seconds), carrier_maintenance_min: min(o.excused_maintenance_seconds), ticket: o.ticket?.ticket || '', ticket_opened: o.ticket?.opened_at || '', carrier_cause: o.ticket?.carrier_cause || '' }))));
  put('chronic.csv', csv(result.chronic));
  put('watch.json', JSON.stringify({ asof, down_now: watch }, null, 1));

  // claims and letters: what can still be claimed today, one file per carrier and month
  for (const c of ['verizon', 'lumen', 'att']) for (const m of months) {
    const rows = result.rows.filter((r) => r.carrier === c && r.month === m && r.claimable.credit_usd > 0);
    if (!rows.length) continue;
    const lines = rows.map((r) => {
      const outs = r.outages.filter((o) => o.ticket).map((o) => `${iso(o.start)} to ${o.ongoing ? 'ongoing' : iso(o.end)} (ticket ${o.ticket.ticket} opened ${o.ticket.opened_at.replace('.000Z', 'Z')})`);
      const basis = c === 'verizon' ? `availability ${r.claimable.availability_pct}% against ${r.target_pct}% -> ${r.claimable.availability_credit_pct}%${r.claimable.ttr_credit_pct ? ` + time to repair ${r.claimable.ttr_credit_pct}%` : ''}`
        : c === 'lumen' ? `${(r.claimable.counted_seconds / 3600).toFixed(2)} h of Service Unavailability from ticket to restoration (Gold)` : `${r.claimable.restoration_misses} restoration(s) over 24 h from the ticket -> one day's credit each`;
      return { r, outs, basis };
    });
    put(`claims/${c}-${m}.csv`, csv(lines.map(({ r, outs, basis }) => ({ store: r.store, circuit_id: r.circuit_id, outages: outs.join(' ; '), basis, credit_pct: r.claimable.credit_pct, mrc_usd: r.mrc_usd, credit_usd: r.claimable.credit_usd, last_day_to_claim: r.last_day_to_claim }))));
    const sum = lines.reduce((t, l) => t + l.r.claimable.credit_usd, 0);
    put(`letters/${c}-${m}.txt`, [
      `To: ${CARDS[c].name} account team`,
      `Re: SLA credit request for ${m} (${lines.length} circuit${lines.length > 1 ? 's' : ''}, ${$(sum)})`, '',
      `Under the ${CARDS[c].document} (${CARDS[c].url}), we request the following service credits for ${m}.`,
      HOW[c], '',
      ...lines.flatMap(({ r, outs, basis }) => [`- Store ${r.store}, circuit ${r.circuit_id}: ${basis}; credit ${r.claimable.credit_pct}% of the ${$(r.mrc_usd)} MRC = ${$(r.claimable.credit_usd)}. Last day to claim: ${r.last_day_to_claim}.`, ...outs.map((o) => `    outage ${o}`)]), '',
      `Total requested: ${$(sum)}.`,
      `Outage times are from our Statseeker ping records; the calculation and its inputs are in proof.json (sha256 ${'{PROOF}'}).`, '',
    ].join('\n'));
  }

  const body = {
    kind: 'moneyowed-statseeker-proof', version: 1, asof, months, source,
    carriers: Object.fromEntries(Object.entries(CARDS).map(([k, v]) => [k, { url: v.url, document_sha256: v.document_sha256, card_sha256: sha(JSON.stringify(v)) }])),
    inventory_sha256: Object.fromEntries(Object.entries(inventory.raw).map(([f, t]) => [f, sha(t)])),
    statseeker_responses: { file: 'statseeker-responses.json', count: responses.length, sha256: sha(JSON.stringify(responses)) },
    stated: stated({ result, totals, consistency, watch }),
  };
  const proofSha = sha(JSON.stringify(body));
  put('statseeker-responses.json', JSON.stringify(responses));
  put('proof.json', JSON.stringify({ ...body, proof_sha256: proofSha }, null, 1));
  for (const f of files.filter((x) => x.startsWith('letters/'))) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), 'utf8').replace('{PROOF}', proofSha.slice(0, 16)));
  put('summary.json', JSON.stringify({ asof, months, source, totals, chronic_rights: result.chronic.length, offline_hours: result.offline, statseeker_consistency: consistency, down_now: watch.length, down_now_without_ticket: watch.filter((w) => w.action !== 'none').length, proof_sha256: proofSha }, null, 1));
  files.proofSha = proofSha;
  return files;
}
