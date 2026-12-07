# MONEY OWED for Statseeker: carrier SLA credits across a store estate

A retail or pharmacy chain with thousands of stores buys a WAN circuit for every store from carriers such as Verizon, Lumen and AT&T. Each carrier's SLA pays a credit when a circuit misses its promise, but only under the carrier's own rules: a trouble ticket must exist, the clock often starts at the ticket rather than the outage, maintenance and the store's own power do not count, and the claim must reach the carrier within 30 or 60 days. Statseeker already sees every circuit go down. This tool reads Statseeker, applies each carrier's written terms, and gives the credit owed per circuit, what can still be claimed and by when, a claim letter per carrier, and the circuits that are down right now with no ticket open.

**Telegraph use cases:** #39–#44 (Statseeker, Walmart, CVS). This entry covers the SLA violations and what they cost in money, across 2,000 stores.

**Page:** https://moneyowed.vercel.app/statseeker

```bash
git clone https://github.com/Jennycruzy/moneyowed-statseeker && cd moneyowed-statseeker
npm install
npm run claims       # reads the (simulated) Statseeker server, writes evidence/run/
npm run recheck      # recomputes every number from the saved Statseeker responses, no server, no network
npm test
```

```
Read 26 Statseeker responses in 3.3 s; Statseeker's own availability agrees with its event records on 18495 of 18495 device-months.

2026-09 to 2026-11, 2000 stores, 4165 circuits, as of 2026-12-07T12:00:00Z:
  credit owed under the carriers' terms      $112,132 (441 circuit-months)
  still claimable today                      $86,650
  already lost to claim deadlines            $25,482
  lost because no trouble ticket was opened  $26,480
  an uptime-report claim would ask for       $161,427, of which $22,815 the terms do not pay
  contract exit rights (chronic outages)     57
  down right now with no ticket open         6 of 7
```

## What is real and what is simulated

| | |
|---|---|
| **Real** | The carriers' credit terms, quoted from their own documents with links and the document's sha256 ([carriers/](carriers)): Verizon Internet Dedicated - Managed SLA, the Lumen Service Level Agreement (version of 16 November 2026), and AT&T's Internet SLA. Statseeker's REST API v2.1: token login at `/ss-auth`, the `cdt_device` and `event_record` resources, the `ping_state` formats (`avl_outTime`, `avl_inPercent`), timefilters and the response envelope, as [Statseeker documents them](https://docs.statseeker.com/api/restful-api-latest/). The claim engine, the claim letters and the proof file. |
| **Simulated** | The store estate and its telemetry: 2,000 stores (757 pharmacies), 4,165 circuits, 1,538 outages and 593 trouble tickets from 1 September to 7 December 2026, made on a fixed seed by [scripts/make-estate.mjs](scripts/make-estate.mjs). No one outside a chain has that data. A small simulated Statseeker server ([src/statseeker-sim.js](src/statseeker-sim.js)) serves it through the same API calls, so the engine reads it exactly as it would read a real server. The circuit prices (MRC) are made up too. |

## The result: three months, 2,000 stores

| | Verizon | Lumen | AT&T (backup) | All |
|---|---|---|---|---|
| Credit owed under the carrier's terms | $24,605 | $87,208 | $319 | **$112,132** |
| Still claimable on 7 December | $1,235 | $85,096 | $319 | **$86,650** |
| Already lost to the claim deadline | $23,370 | $2,112 | $0 | **$25,482** |
| Lost because no trouble ticket was opened | $8,825 | $16,984 | $671 | **$26,480** |
| An uptime-report claim (every down minute) | $40,845 | $119,592 | $990 | $161,427 |
| ... of which the terms do not pay | $7,415 | $15,400 | $0 | $22,815 |

Pharmacies are $41,613 of the $112,132 owed (157 circuit-months) and retail stores $70,519 (284). Every circuit-month is in [circuit-months.csv](evidence/run/circuit-months.csv) and every outage in [outages.csv](evidence/run/outages.csv).

**Where the money goes:**

- **Deadlines.** Verizon takes claims "within 30 days of opening a Trouble Ticket". On 3 November a simulated 3 h 52 min Verizon outage in Atlanta hit 95 stores, and 79 of them were owed November credits worth $13,462. The last day to claim was 3 December, so on 7 December none of it can be claimed. A monthly review is too slow for a 30-day window; the claim has to go out as the tickets close.
- **No ticket, no credit.** Verizon does not count "interruptions not reported by Customer, or for which no trouble ticket was opened", and Lumen measures unavailability "from the time a trouble ticket is opened". Statseeker saw every one of these outages, but no ticket was opened, so $26,480 can never be claimed. Backup circuits are the worst case: while the primary is up nobody notices the backup is down. During the simulated 31-hour AT&T outage in Phoenix on 18 November, tickets were opened for only 61 of the 176 backup circuits.
- **Uptime reports overclaim.** Claiming from raw availability counts the store's own power cuts, the carrier's notified maintenance and the time before the ticket. That asks for $161,427, and $22,815 of it the carriers' terms do not pay. A refused claim costs credibility with the account team as well as time.
- **Contract exit rights.** Lumen lets a customer terminate "without termination liability" after "more than 24 aggregate hours" of unavailability in a month, with written notice "within 30 days after the event". The simulated 25-hour Lumen outage in Tampa on 21 November gives 54 stores there that right until 22 December ([chronic.csv](evidence/run/chronic.csv)). For a chain renegotiating its WAN, that is worth more than the credits.

## Claims ready to send

[evidence/run/letters/](evidence/run/letters) has one letter per carrier and month for everything still claimable, written to each carrier's own claim rule: Verizon's letter gives "the date the outage occurred, the time the outage began and ended, the site(s) and circuit ID(s)", and each AT&T line carries its trouble ticket. [claims/](evidence/run/claims) has the same lines as CSV.

| Letter | Circuits | Credit | Last day to claim |
|---|---|---|---|
| [Lumen, October](evidence/run/letters/lumen-2026-10.txt) | 99 | $24,992 | 30 December 2026 |
| [Lumen, November](evidence/run/letters/lumen-2026-11.txt) | 82 | $60,104 | 29 January 2027 |
| [Verizon, November](evidence/run/letters/verizon-2026-11.txt) | 12 | $1,235 | 7 to 30 December, per ticket |
| [AT&T, November](evidence/run/letters/att-2026-11.txt) | 58 | $319 | 19 to 26 December, per ticket |

## Down right now

The same read lists every circuit Statseeker shows down at this moment and whether a ticket is open for it ([watch.json](evidence/run/watch.json)). On 7 December at 12:00 UTC, 7 circuits were down and 6 had no ticket:

```
S0008-VZ1   Verizon  down 92 min   OPEN A TROUBLE TICKET NOW  Verizon does not count an interruption "for which no trouble ticket was opened"
S0319-LUM1  Lumen    down 100 min  OPEN A TROUBLE TICKET NOW  all 100 min so far do not count until a ticket is opened
```

Run on a schedule, this is what recovers the $26,480: the ticket is opened while the outage is still on.

## How each carrier's credit is worked out

Outage times come from Statseeker's ping `event_record`s (down, then up). For each outage, the minutes the store's own router was also down (store power) and the minutes inside a maintenance window the carrier notified are taken out. The tickets come from the chain's ticketing system (`tickets.csv`), and the carrier's closing cause is used where a term depends on it.

| Carrier | What counts | Credit | Last day to claim |
|---|---|---|---|
| Verizon Internet Dedicated - Managed | Hard Outage minutes of the site in the month, only for outages with a trouble ticket; a dual-circuit site is down only when both circuits are | Availability table for the site design (single circuit 99.9%: 5% below 99.9%, up to 100% below 90%; dual circuit 100%: 10% for any minute), plus time to repair from the ticket (5% at 3 h 30 min, 10% at 4 h, 15% at 6 h), up to 100% of MRC | 30 days after the ticket was opened |
| Lumen Internet, Gold (On-Net US) | Service Unavailability "measured from the time a trouble ticket is opened to the time the Service is restored", summed over the month | 10% from 4 min 33 s, 20% from 43 min 1 s, 30% from 4 h, 40% from 8 h, 50% from 12 h, 100% from 20 h | 60 days after the end of the month |
| AT&T Business Internet | Restoration more than 24 hours after AT&T was notified; outages involving access facilities (CO, RT, DSLAM), CPE and scheduled maintenance excluded | One day's credit (MRC / 30) each, up to one month's fee | 30 days after the event |

Two readings are ours and are stated in the rule cards: Lumen's Table 2.1 is applied to the month's total, since "Service Levels are measured over a calendar month"; and for Verizon's time to repair the highest credit of the month's outages is taken, not their sum. AT&T's 99.9% availability, 40 ms latency and 0.1% packet-loss promises are measured on AT&T's own backbone, so store telemetry cannot show them missed and they are not claimed.

## Use it on a real estate

```bash
STATSEEKER_URL=https://statseeker.example.com STATSEEKER_USER=api STATSEEKER_PASSWORD=... npm run describe   # checks the server has every field used
STATSEEKER_URL=... STATSEEKER_USER=... STATSEEKER_PASSWORD=... npm run claims -- --inventory /path/to/inventory --asof 2026-12-07T12:00:00Z
```

The inventory folder holds four CSV files in the formats of [estate/](estate): `stores.csv` (store, segment, metro, primary carrier, Verizon site design), `circuits.csv` (circuit ID, the Statseeker device that pings it, store, carrier, MRC), `tickets.csv` (an export from the ticketing system) and `maintenance.csv` (the carriers' maintenance notices). Circuits are matched to Statseeker by device name, and the store's router is `<store>-RTR`.

## Checks

- `npm test`: the carriers' tables row by row as printed, a month worked by hand (tickets, store power, maintenance, deadlines), the simulated server serving exactly the outages the simulation made, and **MONEY OWED's own circuit SLA solver agreeing on all 166 Verizon single-circuit availability credits**. That solver is the one MONEY OWED's Telegraph miner uses for SLA credit questions.
- `npm run recheck`: 13 checks. The proof file is unchanged, the saved Statseeker responses, inventory and rule cards match their hashes, and every credit, total, exit right and live alert recomputes to the same cent from the saved responses alone.
- On every run, Statseeker's own availability figure (`avl_outTime`) is compared with the outage time rebuilt from its event records: 18,495 of 18,495 device-months agree.

## MONEY OWED repos

Each partner's work has its own repo, with its own results and a way to rerun them. The partner repos install the MONEY OWED engine from the main repo.

| Repo | What it is |
|---|---|
| [moneyowed](https://github.com/Jennycruzy/moneyowed) | The app: website, Telegram bot, command line, MCP server and agent integrations ([live](https://moneyowed.vercel.app)) |
| [moneyowed-sla](https://github.com/Jennycruzy/moneyowed-sla) | Telegraph miner 6198: SLA compliance, uptime, API health and contract answers for any buyer, with a daily public accuracy check |
| [moneyowed-mainnet](https://github.com/Jennycruzy/moneyowed-mainnet) | Every mainnet transaction (real USDC on Solana and Base), rechecked with one command |
| [moneyowed-nvidia](https://github.com/Jennycruzy/moneyowed-nvidia) | NVIDIA (#22, #23): Nemotron in the NeMo Agent Toolkit with MONEY OWED's tools, cost per completed job and results in dollars |
| [moneyowed-tencent](https://github.com/Jennycruzy/moneyowed-tencent) | Tencent (#30, #02): support requests resolved with Hunyuan, against Hunyuan alone |
| **moneyowed-statseeker** | This repo. Statseeker, Walmart, CVS (#39-#44): carrier SLA credits across 2,000 stores from Statseeker telemetry |

## License

MIT
