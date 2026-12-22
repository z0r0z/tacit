// The Starfish bucket: a pocket of TAC for Starfish depositors, outside the daily pot, shared each UTC day by the Starfish points that unlock that day.
//
// Starfish deposit points are a ledger of their own (lib/points-starfish.js, -service.js): a deposit's points unlock evenly over `unlockDays` UTC days,
// from the day after it lands, and `dayRows` says what each address unlocks on a day, with the exclusions already applied. This campaign pays from
// those rows and from nothing else. It does not know the bonus, the rounds or the caps: a change to them reaches it only as different rows.
//
// The rules, for each UTC day D that POINTS_SFBUCKET_SCHEDULE pays ("<day>:daily=<TAC>,cap=<TAC per point>;<day>:off"), once D is over and the settle
// grace has passed:
//   - an address's share is its points that day over everyone's, counted in millionths of a point (the ledger keeps six places);
//   - it is paid the lower of `daily` x its share and `cap` x its points, in wei and rounded down;
//   - what is not paid stays in the pocket. It is not shared again and not carried to another day, and the payouts add up to at most `daily`;
//   - a day before the program's first day (cfg.minDay) is never paid, whatever the schedule says.
// A payout is a pure function of the day's rows and the schedule. It is a ledger adjustment, `sf:day:<day>:<address>`, so it adds to what an address is
// owed and touches no day's split (the daily pot and the other pockets are unchanged), and a day that is looked at again, or a service that restarts,
// credits nothing twice. Each paid day keeps the terms and the rows it was paid from, with a hash (/sfbucket/day/<n>).
//
// A day waits, whole and never in part, while the Starfish ledger has not read the chain up to the day, while the pocket would be overdrawn and while the
// distributor's funding would stop covering the regular pot (lib/points-lp.js holdReason); what waits is paid later, never dropped. A paid day is final: a
// Box deposit that is credited to an address after the day was paid does not change it.
//
// deps: store, cfg { schedule (lib/points-lp.js parseLpSchedule: daily, and cap as the most TAC one point earns), pocketWei, endSec, minDay?, reserveDays? },
// ledger (the Starfish service, createStarfish), or in its place rows(day) -> [{ address, points, ethWei }] (the ledger's dayRows) and ready(day) -> null,
// or why the ledger cannot answer for the day yet; fundingInputs() -> { heldWei, claimedWei, nextDay } | null, budgetFor(day), graceSecs, nowSec, log.
// With neither a ledger nor rows it is off.
import { DAY, dayRows } from './points-starfish.js';
import { fundingStatus } from './points-funding.js';
import { lpTermsForDay, nextLpTerms, holdReason, reserveFor, dayOf, dayIsDone } from './points-lp.js';
import { RECORD_VERSION, hashRecord } from './points-lp-record.js';

export const SF_PREFIX = 'sf:';
export const sfDayId = (day, address) => `${SF_PREFIX}day:${day}:${String(address).toLowerCase()}`;
// A point is kept to six places by the ledger (dayRows rounds to them), so the share-out counts in millionths and is exact.
export const MICRO = 1_000_000n;
// A guard against a ledger gone wrong, not policy: an address with more points than this in a day stops the day (the largest real day is a few thousand).
export const MAX_ADDRESS_DAY_POINTS = 1_000_000;
const ADDR = /^0x[0-9a-f]{40}$/;
const short = (err) => String(err?.message || err).slice(0, 200);
class Hold extends Error { constructor(why) { super(why); this.why = why; } }

// The ledger's rows for a day, checked: each address once, an address, a number of points between zero and the guard. Rows with nothing are left out.
export function readRows(rows) {
  if (!Array.isArray(rows)) throw new Error('the ledger gave no list of rows');
  const seen = new Set(), out = [];
  for (const r of rows) {
    const address = String(r?.address ?? '').toLowerCase(), points = Number(r?.points);
    if (!ADDR.test(address) || seen.has(address)) throw new Error(`"${address}" is not an address, or is listed twice`);
    if (!Number.isFinite(points) || points < 0 || points > MAX_ADDRESS_DAY_POINTS) throw new Error(`${address} has ${r?.points} points`);
    seen.add(address);
    const micro = BigInt(Math.round(points * 1e6));
    if (micro > 0n) out.push({ address, points, micro, ethWei: /^\d{1,40}$/.test(String(r?.ethWei)) ? String(r.ethWei) : '0' });
  }
  return out.sort((a, b) => (a.address < b.address ? -1 : 1));
}

// A day's `dailyWei` shared by points, no point paid more than `capWeiPerPoint`. Rounded down, so what rounding and the cap leave unpaid stays in the pocket
// rather than going to someone else: the bucket never pays more in a day than `dailyWei`. rows: readRows' answer. One entry for each address paid, by address.
export function allocateSfDay({ rows, dailyWei, capWeiPerPoint }) {
  if (!(dailyWei > 0n)) return [];
  const total = rows.reduce((s, r) => s + r.micro, 0n);
  if (total <= 0n) return [];
  const out = [];
  for (const r of rows) {
    if (!(r.micro > 0n)) continue;
    const share = (dailyWei * r.micro) / total, ceiling = (capWeiPerPoint * r.micro) / MICRO;
    const wei = share < ceiling ? share : ceiling;
    if (wei > 0n) out.push({ address: r.address, wei });
  }
  return out.sort((a, b) => (a.address < b.address ? -1 : 1));
}

// ── the Starfish ledger, as the bucket reads it ──
// `ledger` is the Starfish service (createStarfish): events(), params, excluded, cursor().

// The ledger's own rows for a day. Whatever events() returns goes to dayRows as it is (a ledger that records more than deposits and blocks, such as the
// cap changes, is read in full), with the ledger's own params and exclusions: the same call the ledger makes for the points it shows.
export const starfishDayRows = (ledger, day, rowsOf = dayRows) => rowsOf({ ...ledger.events(), params: ledger.params, excluded: ledger.excluded, day });

// null when the ledger can answer for `day`, or why it cannot yet. A day's rows depend only on what happened before the day began, so the ledger must have
// read the chain to the day's first second; and a ledger that records cap changes must have read some (the chain sets its first caps when it is made, so
// none means they have not been read, and its rows would differ from the live ones from the day cap rounds began).
export function starfishReady(ledger, day) {
  if (!(ledger.cursor().time >= day * DAY)) return 'the Starfish ledger has not read the chain up to the day';
  const { caps } = ledger.events();
  if (Array.isArray(caps) && caps.length === 0) return 'the Starfish ledger has not read the cap changes yet';
  return null;
}

export function createSfBucket({
  store, cfg, ledger = null, rows = ledger && ((day) => starfishDayRows(ledger, day)), ready = ledger ? (day) => starfishReady(ledger, day) : () => null,
  fundingInputs, budgetFor, graceSecs = 0, nowSec = () => Math.floor(Date.now() / 1000), log = () => {},
}) {
  const NAME = 'starfish', LABEL = 'Starfish bucket', TABLE = 'sfb_days';
  const enabled = typeof rows === 'function' && cfg.pocketWei > 0n && cfg.endSec > 0 && (cfg.schedule ?? []).length > 0;
  const reserveDays = cfg.reserveDays ?? 2, minDay = cfg.minDay ?? 0;
  const db = store.db;
  if (enabled) db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (day INTEGER PRIMARY KEY, paid_at INTEGER NOT NULL, wei TEXT NOT NULL, sha256 TEXT NOT NULL, json TEXT NOT NULL);`);
  const stmts = new Map();
  const q = (sql) => { if (!stmts.has(sql)) stmts.set(sql, db.prepare(sql)); return stmts.get(sql); };
  let lastHold = '';
  const said = (why, text) => { if (why !== lastHold) { lastHold = why; log(`${LABEL} credits wait: ${why} (${text})`); } };

  // The day's credits, the mark that it is paid and its record go in together, and only while the pocket covers them.
  const applyAll = db.transaction((credits, day, t, record) => {
    const total = credits.reduce((s, c) => s + c.wei, 0n);
    if (store.creditedWithPrefix(SF_PREFIX) + total > cfg.pocketWei) throw new Hold('pocket');
    for (const c of credits) store.applyAdjustment({ id: c.id, address: c.address, wei: c.wei });
    q(`INSERT INTO ${TABLE} (day, paid_at, wei, sha256, json) VALUES (?, ?, ?, ?, ?)`).run(day, t, String(total), hashRecord(record), JSON.stringify(record));
    return total;
  });
  async function holdFor(wei, t) {
    const inputs = await fundingInputs().catch(() => null);
    const ledger = store.allRewards().reduce((s, r) => s + BigInt(r.cumulativeWei), 0n);
    const need = inputs ? reserveFor({ reserveDays, nextDay: inputs.nextDay, budgetFor }) : reserveDays;
    return holdReason({
      wei, creditedWei: store.creditedWithPrefix(SF_PREFIX), pocketWei: cfg.pocketWei, nowSec: t, endSec: cfg.endSec, reserveDays: need,
      status: (extra) => (inputs ? fundingStatus({ heldWei: inputs.heldWei, claimedWei: inputs.claimedWei, ledgerWei: ledger + extra, budgetFor, nextDay: inputs.nextDay, graceSecs }) : null),
    });
  }

  // Days in order from the schedule's first (never before minDay), each once it is over: a day that cannot be read or paid yet holds the ones after it.
  // Where the service started plays no part, so the same days are paid whenever it was switched on.
  async function settle() {
    if (!enabled) return;
    const lastPaid = q(`SELECT MAX(day) AS d FROM ${TABLE}`).get()?.d;
    let day = lastPaid == null ? Math.max(cfg.schedule[0].fromDay, minDay) : lastPaid + 1;
    const t = nowSec();
    for (; dayIsDone(day, t, graceSecs); day++) {
      const terms = day < minDay ? null : lpTermsForDay(cfg.schedule, day);
      let list = [];
      if (terms) {
        let why;
        try { why = await ready(day); } catch (err) { why = `the ledger could not be asked: ${short(err)}`; }
        if (why) { said('ledger', `day ${day}: ${why}`); return; }
        try { list = readRows(await rows(day)); } catch (err) { said('rows', `day ${day}: ${short(err)}`); return; }
      }
      const credits = terms
        ? allocateSfDay({ rows: list, dailyWei: terms.dailyWei, capWeiPerPoint: terms.capWeiPerUsdDay }).map((a) => ({ id: sfDayId(day, a.address), address: a.address, wei: a.wei }))
        : [];
      const total = credits.reduce((s, c) => s + c.wei, 0n);
      // A guard against a broken share-out, not policy: a day never pays more than its own amount.
      if (terms && total > terms.dailyWei) throw new Error(`day ${day} would credit ${total} wei, more than its ${terms.dailyWei}`);
      const record = {
        v: RECORD_VERSION, campaign: NAME, day,
        terms: terms ? { dailyWei: String(terms.dailyWei), capWeiPerPoint: String(terms.capWeiPerUsdDay) } : null,
        rows: list.map((r) => ({ address: r.address, points: r.points, ethWei: r.ethWei })),
        credits: credits.map((c) => ({ id: c.id, address: c.address, wei: String(c.wei) })),
      };
      if (total > 0n) {
        // Whether the campaign has ended is asked of the day, not of now: a day is paid only after it is over.
        const why = await holdFor(total, day * DAY);
        if (why) { said(why, `day ${day}, ${credits.length} credit(s)`); return; }
      }
      try { applyAll(credits, day, t, record); } catch (err) { if (err instanceof Hold) { said(err.why, `day ${day}`); return; } throw err; }
      lastHold = '';
      if (total > 0n) log(`${LABEL} day ${day}: ${total} wei to ${credits.length} credit(s)`);
    }
  }

  async function cycle() {
    if (!enabled || nowSec() > cfg.endSec + 3 * DAY) return;
    try { await settle(); } catch (err) { log(`${LABEL} credits failed:`, short(err)); }
  }

  // ── what a page shows ──

  const likePrefix = SF_PREFIX.replace(/[\\%_]/g, (c) => '\\' + c);
  const sumFor = (address) => db.prepare(`SELECT wei FROM reward_adjustments WHERE id LIKE ? ESCAPE '\\' AND address = ?`).all(`${likePrefix}%`, address).reduce((s, r) => s + BigInt(r.wei), 0n);
  function dayRecord(day) {
    const r = enabled && Number.isInteger(day) ? q(`SELECT sha256, json FROM ${TABLE} WHERE day = ?`).get(day) : null;
    return r ? { sha256: r.sha256, record: JSON.parse(r.json) } : null;
  }
  function view({ address = null } = {}) {
    if (!enabled) return { enabled: false };
    const day = dayOf(nowSec()), credited = store.creditedWithPrefix(SF_PREFIX);
    const termsOut = (e) => (!e ? null : e.off ? { fromDay: e.fromDay, off: true } : { fromDay: e.fromDay, dailyWei: String(e.dailyWei), capWeiPerPoint: String(e.capWeiPerUsdDay) });
    const me = address ? String(address).toLowerCase() : null;
    return {
      enabled: true, endSec: cfg.endSec,
      pocket: { totalWei: String(cfg.pocketWei), creditedWei: String(credited), remainingWei: String(cfg.pocketWei > credited ? cfg.pocketWei - credited : 0n) },
      terms: termsOut(lpTermsForDay(cfg.schedule, day)), next: termsOut(nextLpTerms(cfg.schedule, day)),
      lastPaidDay: q(`SELECT MAX(day) AS d FROM ${TABLE}`).get()?.d ?? null,
      ...(me && ADDR.test(me) ? { account: { address: me, creditedWei: String(sumFor(me)) } } : {}),
    };
  }

  return { enabled, name: NAME, cycle, settle, view, dayRecord, endSec: cfg.endSec, pocketWei: cfg.pocketWei, credited: () => store.creditedWithPrefix(SF_PREFIX) };
}
