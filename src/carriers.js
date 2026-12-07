// The three carriers' credit rules, read from the rule cards in carriers/ (each quotes the carrier's own document).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'carriers');
const load = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
export const CARDS = {
  verizon: load('verizon-internet-dedicated-managed.json'),
  lumen: load('lumen.json'),
  att: load('att-business-internet.json'),
};

const DAY = 86400;

// Verizon availability: [below, credit] rows, the lowest row the availability is under wins.
export function verizonAvailabilityCredit(design, availabilityPct, card = CARDS.verizon) {
  const t = card.availability_tables[design];
  if (!t) throw new Error(`unknown Verizon site design ${design}`);
  let credit = 0;
  for (const [below, pct] of t.tiers) if (availabilityPct < below) credit = pct;
  return credit;
}

// Verizon time to repair: from the trouble ticket to restoration, per outage.
export function verizonTtrCredit(repairSeconds, card = CARDS.verizon) {
  let credit = 0;
  for (const [min, pct] of card.ttr_tiers_minutes) if (repairSeconds >= min * 60) credit = pct;
  return credit;
}

// Lumen Gold: the month's ticketed Service Unavailability in seconds.
export function lumenCredit(unavailableSeconds, card = CARDS.lumen) {
  let credit = 0;
  for (const [atLeast, pct] of card.gold_tiers_seconds) if (unavailableSeconds >= atLeast) credit = pct;
  return credit;
}

// AT&T: one day's credit (a 30-day month) for each outage not restored within 24 hours of the ticket.
export function attMissedRestoration(ticketToRestoreSeconds, card = CARDS.att) {
  return ticketToRestoreSeconds > card.restore_limit_seconds;
}

export const monthStart = (ym) => Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1, 1) / 1000;
export const monthEnd = (ym) => Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 1) / 1000; // exclusive
export const daysIn = (ym) => (monthEnd(ym) - monthStart(ym)) / DAY;
export const isoDay = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);
// "within N days after the end of the month": the month's last day plus N days
export const afterMonthEnd = (ym, days) => monthEnd(ym) - DAY + days * DAY;
export { DAY };
