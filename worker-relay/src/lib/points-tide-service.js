// Reads a Tide Pool's logs into the liquidity campaign's store (lib/points-lp-service.js), for the rules in lib/points-tide.js.
//
// What has been read is used only up to a block where it agrees with the chain's own books: what the Tide Pool says is in its notes and in waiting deposits, and
// the campaign pool's shares its wrapper holds. When it does not agree (a node left a log out), what was read since the last block that did is read again.
// A day waits up to `WAIT` for that and is then paid without the Tide Pool, so it can never hold up everybody else's for long.
//
// deps: db (the store's), client (a viem public client), t (an entry of parseLpTides), chunk, budgetMs, nowSec, log, blockTimes(blocks, cache, began),
// transient(err) -> whether a refused read is a rate limit.
import { parseAbi } from 'viem';
import { TIDE_EVENTS, TIDE_ABI, assetWord, tideRow, tideTransfers, tideCounts, tideAgrees } from './points-tide.js';

const DAY = 86400, WAIT = 5400, AGAIN = 300;
const SHARES_ABI = parseAbi(['function balanceOf(address) view returns (uint256)']);

// The pool's books at a block: what tideAgrees holds the rows against.
export async function tideBooks(client, t, block) {
  const at = BigInt(block), own = (functionName) => client.readContract({ address: t.tide, abi: TIDE_ABI, functionName, args: [assetWord(t.asset)], blockNumber: at });
  const [inChain, pendingIn, wrapped] = await Promise.all([own('inChain'), own('pendingIn'), client.readContract({ address: t.pool, abi: SHARES_ABI, functionName: 'balanceOf', args: [t.wrapper], blockNumber: at })]);
  return { inChain, pendingIn, wrapped };
}
export const tideLogs = (client, t, from, to) => client.getLogs({ address: [t.tide, ...t.exitBoxes], events: TIDE_EVENTS, fromBlock: BigInt(from), toBlock: BigInt(to) });

export function createTide({ db, client, t, chunk = 2000, budgetMs = 30_000, nowSec, log = () => {}, blockTimes, transient }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS lp_tide_rows (tide TEXT NOT NULL, block INTEGER NOT NULL, idx INTEGER NOT NULL, ts INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (tide, block, idx));
    CREATE TABLE IF NOT EXISTS lp_tide_cursor (tide TEXT PRIMARY KEY, terms TEXT NOT NULL, block INTEGER NOT NULL, ts INTEGER NOT NULL, ok_block INTEGER, ok_ts INTEGER);
  `);
  const sql = {
    cursor: db.prepare('SELECT terms, block, ts, ok_block, ok_ts FROM lp_tide_cursor WHERE tide = ?'),
    put: db.prepare('INSERT INTO lp_tide_cursor (tide, terms, block, ts) VALUES (?, ?, ?, ?) ON CONFLICT(tide) DO UPDATE SET block = excluded.block, ts = excluded.ts'),
    agreed: db.prepare('UPDATE lp_tide_cursor SET ok_block = block, ok_ts = ts WHERE tide = ?'),
    back: db.prepare('UPDATE lp_tide_cursor SET block = ok_block, ts = ok_ts WHERE tide = ?'),
    forget: db.prepare('DELETE FROM lp_tide_cursor WHERE tide = ?'),
    add: db.prepare('INSERT OR IGNORE INTO lp_tide_rows (tide, block, idx, ts, json) VALUES (?, ?, ?, ?, ?)'),
    drop: db.prepare('DELETE FROM lp_tide_rows WHERE tide = ? AND block > ?'),
    rows: db.prepare('SELECT ts, json FROM lp_tide_rows WHERE tide = ? AND block <= ? ORDER BY block, idx'),
  };
  // What is stored was read for this asset, from this block and with these exit boxes: if one of them changes, it is read again from the start.
  const terms = JSON.stringify([t.asset, t.fromBlock, [...t.exitBoxes].sort()]);
  const cursor = () => sql.cursor.get(t.tide);
  const rowsTo = (block) => (block == null ? [] : sql.rows.all(t.tide, block).map((r) => ({ ts: r.ts, ...JSON.parse(r.json) })));
  const why = (err) => String(err?.shortMessage || err?.message || err).slice(0, 200);
  const asked = new Map();                                                        // a day -> when it was first asked for
  let size = chunk, retryAt = 0, said = '', now = null;
  const say = (key, text) => { if (said !== key) { said = key; log(text); } };

  async function scan(safe, times, began) {
    let c = cursor();
    if (c && c.terms !== terms) { db.transaction(() => { sql.drop.run(t.tide, -1); sql.forget.run(t.tide); })(); log(`lp tide ${t.tide}: its settings changed, its logs are read again from block ${t.fromBlock}`); c = undefined; now = null; }
    if (nowSec() < retryAt) return;
    let at = c?.block ?? t.fromBlock - 1, moved = false;
    while (at < safe && Date.now() - began < budgetMs) {
      const from = at + 1, to = Math.min(from + size - 1, safe);
      let rows;
      try {
        rows = (await tideLogs(client, t, from, to)).map((l) => ({ block: Number(l.blockNumber), idx: l.logIndex, row: tideRow(l, t) })).filter((r) => r.row);
      } catch (err) {
        if (transient(err)) { say(`rl${from}`, `lp tide ${t.tide}: rate limited at block ${from}, resuming next cycle`); return; }
        if (size > 50) { size = Math.max(50, Math.floor(size / 2)); continue; }
        say(`fail${from}`, `lp tide ${t.tide}: blocks ${from}-${to} could not be read: ${why(err)}`); return;
      }
      if (!(await blockTimes([...rows.map((r) => r.block), to], times, began))) { size = Math.max(50, Math.floor(size / 2)); return; }
      db.transaction(() => {
        for (const r of rows) sql.add.run(t.tide, r.block, r.idx, times.get(r.block), JSON.stringify(r.row));
        sql.put.run(t.tide, terms, to, times.get(to));
      })();
      at = to; moved = true; size = Math.min(chunk, size * 2);
    }
    if (at < safe || (!moved && c?.ok_block === at)) return;
    let books;
    try { books = await tideBooks(client, t, at); } catch (err) { say(`books${at}`, `lp tide ${t.tide}: its books at block ${at} could not be read (${why(err)}); its days wait`); return; }
    if (tideAgrees(rowsTo(at), t, books)) { sql.agreed.run(t.tide); now = null; if (said) say('', `lp tide ${t.tide}: read to block ${at}, and it agrees with the chain`); return; }
    const last = cursor().ok_block;
    db.transaction(() => { sql.drop.run(t.tide, last ?? -1); if (last == null) sql.forget.run(t.tide); else sql.back.run(t.tide); })();
    retryAt = nowSec() + AGAIN;
    say('bad', `lp tide ${t.tide}: what was read to block ${at} does not agree with the pool's own books; it is read again from ${last == null ? 'the start' : `block ${last + 1}`}`);
  }

  // Whether `day` can be paid with this Tide Pool counted: 'off' before its first day, 'ok' once it has been read through the day's end and agrees with the chain,
  // 'wait' until then, and 'skip' once it has waited long enough.
  function state(day) {
    if (day < t.fromDay) return 'off';
    if ((cursor()?.ok_ts ?? 0) >= (day + 1) * DAY) return 'ok';
    if (nowSec() < (day + 1) * DAY) return 'wait';                                // the clock below starts no sooner than the day has ended
    if (!asked.has(day)) asked.set(day, nowSec());
    if (nowSec() < asked.get(day) + WAIT) return 'wait';
    say(`skip${day}`, `lp tide ${t.tide}: NOT COUNTED on day ${day}: it could not be read through the day's end`);
    return 'skip';
  }
  const transfers = (start, end) => tideTransfers(rowsTo(cursor()?.ok_block), t, start, end);
  // What the day's record says of it: enough to read the same logs again and come to the same counts.
  const record = (status) => {
    const c = cursor(), { fromDay, pool, ...rest } = t;
    return { ...rest, status, ...(status === 'ok' ? { cursor: { block: c.ok_block, ts: c.ok_ts } } : {}) };
  };
  // What it counts now, for the page and the log: kept until more has been read.
  const counts = () => { now ??= tideCounts(rowsTo(cursor()?.ok_block), t); return now; };
  const sharesOf = (address) => (counts().counts.get(address) ?? 0n) * BigInt(t.perUnit);
  function view() {
    const c = cursor(), n = counts(), per = BigInt(t.perUnit);
    return { tide: t.tide, asset: t.asset, replay: c?.ok_block == null ? 'checking' : c.ok_block === c.block ? 'ok' : 'checking', heldShares: (n.pool + n.waiting) * per, countedShares: n.counted * per, accounts: n.counts.size };
  }
  return { t, scan, state, transfers, record, sharesOf, view };
}
