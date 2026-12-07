// The claim engine: Statseeker's ping records + the circuit inventory + the trouble tickets + the carriers' maintenance
// notices, under each carrier's written SLA, give the credit owed per circuit and month, what can still be claimed,
// and where the money is being lost.
import { CARDS, verizonAvailabilityCredit, verizonTtrCredit, lumenCredit, attMissedRestoration, monthStart, monthEnd, isoDay, afterMonthEnd, DAY } from './carriers.js';

// ---------- intervals: sorted, non-overlapping [start, end) lists in epoch seconds
const norm = (list) => {
  const s = list.filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]); const out = [];
  for (const [a, b] of s) { const l = out[out.length - 1]; if (l && a <= l[1]) l[1] = Math.max(l[1], b); else out.push([a, b]); }
  return out;
};
export const union = (...lists) => norm(lists.flat().map((x) => [...x]));
export function intersect(A, B) {
  const out = []; let i = 0, j = 0; A = norm(A); B = norm(B);
  while (i < A.length && j < B.length) { const a = Math.max(A[i][0], B[j][0]), b = Math.min(A[i][1], B[j][1]); if (b > a) out.push([a, b]); if (A[i][1] < B[j][1]) i++; else j++; }
  return out;
}
export function subtract(A, B) {
  let out = norm(A);
  for (const [x, y] of norm(B)) out = out.flatMap(([a, b]) => (y <= a || x >= b ? [[a, b]] : [...(x > a ? [[a, x]] : []), ...(y < b ? [[y, b]] : [])]));
  return out;
}
export const clip = (A, a, b) => intersect(A, [[a, b]]);
export const total = (A) => A.reduce((s, [a, b]) => s + (b - a), 0);
const T = (iso) => Math.floor(Date.parse(iso) / 1000);
const usd = (n) => Math.round(n * 100) / 100;

// ping event records -> down intervals per device; a device still down at `asof` is down until `asof`
export function downIntervals(events, asof) {
  const by = new Map();
  for (const e of [...events].sort((x, y) => x.time - y.time)) {
    if (e.event !== 'ping_state') continue;
    const cur = by.get(e.device) || { open: null, list: [] };
    if (e.state === 'down' && cur.open == null) cur.open = e.time;
    else if (e.state === 'up' && cur.open != null) { cur.list.push({ start: cur.open, end: e.time, ongoing: false }); cur.open = null; }
    by.set(e.device, cur);
  }
  const out = new Map();
  for (const [d, c] of by) out.set(d, [...c.list, ...(c.open != null ? [{ start: c.open, end: asof, ongoing: true }] : [])]);
  return out;
}

export function analyze({ events, circuits, stores, tickets, maintenance, months, asof: asofIso }) {
  const asof = T(asofIso), asofDay = asofIso.slice(0, 10);
  const down = downIntervals(events, asof);
  const storeBy = new Map(stores.map((s) => [s.store, s]));
  const ticketsBy = new Map(); for (const t of tickets) ticketsBy.set(t.circuit_id, [...(ticketsBy.get(t.circuit_id) || []), { ...t, opened: T(t.opened_at) }]);
  const maintBy = new Map(); for (const m of maintenance) maintBy.set(m.circuit_id, [...(maintBy.get(m.circuit_id) || []), [T(m.window_start), T(m.window_end)]]);

  // every circuit outage, with what the carrier's terms exclude and the ticket that reported it
  const outages = [];
  const outagesOf = new Map();
  for (const c of circuits) {
    const router = (down.get(`${c.store}-RTR`) || []).map((o) => [o.start, o.end]);
    const maint = maintBy.get(c.circuit_id) || [];
    const list = (down.get(c.device) || []).map((o) => {
      const raw = [[o.start, o.end]];
      const ticket = (ticketsBy.get(c.circuit_id) || []).find((t) => t.opened >= o.start && t.opened <= o.end) || null;
      const powerSec = total(intersect(raw, router)), maintSec = total(intersect(raw, maint));
      let carrierPieces = subtract(subtract(raw, router), maint);
      if (ticket?.carrier_cause === 'CUSTOMER_POWER') carrierPieces = [];
      const rec = { circuit_id: c.circuit_id, device: c.device, store: c.store, carrier: c.carrier, role: c.role, start: o.start, end: o.end, ongoing: o.ongoing, down_seconds: o.end - o.start,
        excused_power_seconds: powerSec, excused_maintenance_seconds: maintSec, carrier_seconds: total(carrierPieces), carrierPieces, raw, ticket };
      outages.push(rec); return rec;
    });
    outagesOf.set(c.circuit_id, list);
  }

  // which outage pieces count, per scenario:
  //   actual     the carrier's terms, with the tickets the stores really opened
  //   claimable  actual, keeping only what can still be claimed on `asof`
  //   ticketed   as if a ticket had been opened the moment Statseeker saw each outage (what alerting would recover)
  //   uptime     an uptime report: every down minute Statseeker saw, no exclusions, no ticket rules
  const SCEN = ['actual', 'claimable', 'ticketed', 'uptime'];
  const verizonDeadline = (o) => isoDay(o.ticket.opened + CARDS.verizon.claim_days_after_ticket * DAY);
  const pieces = (o, scen, { fromTicket = false } = {}) => {
    if (scen === 'uptime') return o.raw;
    if (scen === 'ticketed') return o.carrierPieces;
    if (!o.ticket) return [];
    return fromTicket ? clip(o.carrierPieces, o.ticket.opened, Infinity) : o.carrierPieces;
  };

  const rows = []; // one per carrier service and month
  const chronic = [];
  for (const ym of months) {
    const a = monthStart(ym), b = monthEnd(ym), monthSec = b - a;
    // ---------- Verizon: per site
    for (const s of stores.filter((x) => x.primary === 'verizon')) {
      const vz = circuits.filter((c) => c.store === s.store && c.carrier === 'verizon').sort((x, y) => x.device.localeCompare(y.device));
      const mrc = vz.reduce((t, c) => t + Number(c.mrc_usd), 0);
      const design = s.verizon_design;
      const res = {};
      for (const scen of SCEN) {
        const keep = (o) => scen !== 'claimable' || verizonDeadline(o) >= asofDay;
        const per = vz.map((c) => (outagesOf.get(c.circuit_id) || []).filter((o) => scen === 'uptime' || scen === 'ticketed' || (o.ticket && keep(o))));
        let site;
        if (design === 'dual_dual') {
          const all = vz.map((c) => union(...(outagesOf.get(c.circuit_id) || []).map((o) => (scen === 'uptime' ? o.raw : o.carrierPieces))));
          const both = intersect(all[0], all[1] || []);
          site = scen === 'uptime' || scen === 'ticketed' ? both : intersect(both, union(...per.flat().map((o) => o.raw)));
        } else site = union(...per[0].map((o) => pieces(o, scen === 'claimable' ? 'actual' : scen)));
        const sec = total(clip(site, a, b));
        const availability = 100 * (1 - sec / monthSec);
        const availCredit = verizonAvailabilityCredit(design, availability);
        // time to repair: single-circuit sites, per outage, from the ticket (or from the outage start when every outage is ticketed at once)
        let ttr = 0;
        if (design !== 'dual_dual') for (const o of per[0]) {
          if (scen !== 'uptime' && o.carrier_seconds === 0) continue;
          const opened = scen === 'uptime' || scen === 'ticketed' ? o.start : o.ticket.opened;
          if (opened < a || opened >= b) continue;
          ttr = Math.max(ttr, verizonTtrCredit(o.end - opened));
        }
        const pct = Math.min(CARDS.verizon.cap_pct, sec > 0 ? availCredit + ttr : 0);
        res[scen] = { counted_seconds: sec, availability_pct: Number(availability.toFixed(4)), availability_credit_pct: availCredit, ttr_credit_pct: sec > 0 ? ttr : 0, credit_pct: pct, credit_usd: usd(pct / 100 * mrc) };
      }
      const outs = vz.flatMap((c) => (outagesOf.get(c.circuit_id) || []).filter((o) => o.end > a && o.start < b));
      if (outs.length) rows.push({ carrier: 'verizon', month: ym, store: s.store, segment: s.segment, metro: s.metro, circuit_id: vz.map((c) => c.circuit_id).join(' + '), design, mrc_usd: mrc,
        target_pct: CARDS.verizon.availability_tables[design].target, outages: outs, ...res,
        last_day_to_claim: outs.filter((o) => o.ticket).map(verizonDeadline).sort().pop() || null });
    }
    // ---------- Lumen and AT&T: per circuit
    for (const c of circuits.filter((x) => x.carrier === 'lumen' || x.carrier === 'att')) {
      const s = storeBy.get(c.store);
      const outs = (outagesOf.get(c.circuit_id) || []).filter((o) => o.end > a && o.start < b);
      if (!outs.length) continue;
      const mrc = Number(c.mrc_usd);
      const res = {};
      if (c.carrier === 'lumen') {
        const deadline = isoDay(afterMonthEnd(ym, CARDS.lumen.claim_days_after_month_end));
        for (const scen of SCEN) {
          const counted = scen === 'claimable' && deadline < asofDay ? [] : union(...outs.map((o) => pieces(o, scen === 'claimable' ? 'actual' : scen, { fromTicket: true })));
          const sec = total(clip(counted, a, b));
          const pct = Math.min(CARDS.lumen.cap_pct, lumenCredit(sec));
          res[scen] = { counted_seconds: sec, credit_pct: pct, credit_usd: usd(pct / 100 * mrc) };
        }
        rows.push({ carrier: 'lumen', month: ym, store: c.store, segment: s.segment, metro: s.metro, circuit_id: c.circuit_id, mrc_usd: mrc, outages: outs, ...res, last_day_to_claim: deadline });
        // chronic outage: a right to leave the contract without termination liability
        const act = clip(union(...outs.map((o) => pieces(o, 'actual', { fromTicket: true }))), a, b);
        if (total(act) > CARDS.lumen.chronic_aggregate_seconds) {
          let acc = 0, at = null; for (const [x, y] of act) { if (acc + (y - x) > CARDS.lumen.chronic_aggregate_seconds) { at = x + (CARDS.lumen.chronic_aggregate_seconds - acc); break; } acc += y - x; }
          chronic.push({ carrier: 'lumen', circuit_id: c.circuit_id, store: c.store, month: ym, why: `more than 24 hours of ticketed Service Unavailability in ${ym} (${(total(act) / 3600).toFixed(1)} h)`, notice_by: isoDay(at + CARDS.lumen.chronic_notice_days * DAY) });
        }
      } else {
        for (const scen of SCEN) {
          let days = 0, lastDay = null;
          for (const o of outs) {
            if (scen !== 'uptime' && o.carrier_seconds === 0) continue;
            if ((scen === 'actual' || scen === 'claimable') && (!o.ticket || o.ticket.carrier_cause !== 'NETWORK')) continue;
            const opened = scen === 'uptime' || scen === 'ticketed' ? o.start : o.ticket.opened;
            const missedAt = opened + CARDS.att.restore_limit_seconds;
            if (missedAt < a || missedAt >= b || !attMissedRestoration(o.end - opened)) continue;
            const deadline = isoDay(missedAt + CARDS.att.claim_days_after_event * DAY);
            if (scen === 'claimable' && deadline < asofDay) continue;
            days += CARDS.att.credit_days; lastDay = deadline;
          }
          const credit = Math.min(mrc, days * mrc / 30);
          res[scen] = { restoration_misses: days, credit_pct: Number((100 * credit / mrc).toFixed(2)), credit_usd: usd(credit), ...(lastDay ? { deadline: lastDay } : {}) };
        }
        rows.push({ carrier: 'att', month: ym, store: c.store, segment: s.segment, metro: s.metro, circuit_id: c.circuit_id, mrc_usd: mrc, outages: outs, ...res, last_day_to_claim: res.actual.deadline || null });
      }
    }
  }
  // Lumen: more than one consecutive hour of ticketed unavailability in each of three consecutive months
  for (const c of circuits.filter((x) => x.carrier === 'lumen')) {
    const longest = months.map((ym) => Math.max(0, ...clip(union(...(outagesOf.get(c.circuit_id) || []).map((o) => pieces(o, 'actual', { fromTicket: true }))), monthStart(ym), monthEnd(ym)).map(([x, y]) => y - x)));
    for (let i = 2; i < months.length; i++) if (longest[i - 2] > 3600 && longest[i - 1] > 3600 && longest[i] > 3600) chronic.push({ carrier: 'lumen', circuit_id: c.circuit_id, store: c.store, month: months[i], why: 'more than one consecutive hour of ticketed Service Unavailability in each of three consecutive months', notice_by: isoDay(monthEnd(months[i]) - DAY + 30 * DAY) });
  }
  // Verizon: the availability SLA missed three months running
  for (const s of stores.filter((x) => x.primary === 'verizon')) {
    const missed = months.map((ym) => rows.find((r) => r.carrier === 'verizon' && r.store === s.store && r.month === ym)?.actual.availability_credit_pct > 0);
    for (let i = 2; i < months.length; i++) if (missed[i - 2] && missed[i - 1] && missed[i]) chronic.push({ carrier: 'verizon', store: s.store, circuit_id: circuits.find((c) => c.store === s.store && c.carrier === 'verizon').circuit_id, month: months[i], why: 'Availability SLA missed three consecutive months', notice_by: isoDay(monthEnd(months[i]) - DAY + 30 * DAY) });
  }

  // stores with no connectivity at all (every circuit down, the store's own power excluded)
  const offline = {};
  for (const s of stores) {
    const cs = circuits.filter((c) => c.store === s.store);
    let all = null;
    for (const c of cs) { const p = union(...(outagesOf.get(c.circuit_id) || []).map((o) => o.carrierPieces)); all = all == null ? p : intersect(all, p); }
    for (const ym of months) {
      const sec = total(clip(all || [], monthStart(ym), monthEnd(ym)));
      if (!sec) continue;
      const k = `${s.segment}`; offline[k] = offline[k] || { stores: new Set(), seconds: 0 }; offline[k].stores.add(s.store); offline[k].seconds += sec;
    }
  }

  return { asof: asofIso, months, outages, rows, chronic, offline: Object.fromEntries(Object.entries(offline).map(([k, v]) => [k, { stores: v.stores.size, hours: Number((v.seconds / 3600).toFixed(1)) }])) };
}

// Totals per carrier and month: the financial consequences.
export function totals(result) {
  const sum = (rows, scen) => usd(rows.reduce((t, r) => t + r[scen].credit_usd, 0));
  const block = (rows) => {
    const actual = sum(rows, 'actual'), claimable = sum(rows, 'claimable'), ticketed = sum(rows, 'ticketed'), uptime = sum(rows, 'uptime');
    return { owed_usd: actual, claimable_now_usd: claimable, lost_to_deadlines_usd: usd(actual - claimable), lost_without_ticket_usd: usd(ticketed - actual),
      would_be_owed_with_tickets_usd: ticketed, uptime_report_claim_usd: uptime, uptime_report_refused_usd: usd(uptime - ticketed),
      services_owed: rows.filter((r) => r.actual.credit_usd > 0).length, services_claimable: rows.filter((r) => r.claimable.credit_usd > 0).length };
  };
  const out = { all: block(result.rows), by_carrier: {}, by_month: {} };
  for (const c of ['verizon', 'lumen', 'att']) out.by_carrier[c] = block(result.rows.filter((r) => r.carrier === c));
  for (const m of result.months) out.by_month[m] = block(result.rows.filter((r) => r.month === m));
  return out;
}
