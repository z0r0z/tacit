// The tETH-on-Bitcoin campaign's records and day tally (points-btchold.js says what counts). The payout is a feed campaign (points-mine-service.js createMine)
// whose feed is `tally` here, so a day's TAC is shared as proof mining's is: pro rata by points, a point never paid more than the schedule's cap, from the campaign's
// own pocket (outside the daily pot, so nobody earning in it is paid less), credited as ledger adjustments (tb:day:<day>:<address>), and held back while the pocket or
// the distributor's funding would not cover it.
//
// deps: store (its db), readers { liveSet() -> Map, getTx(txid), outspend(txid, vout) }, endSec, nowSec, log, limits { maxNotes, perClient, windowSecs }
import { parseRegistration, signatureHolds, noteRefusal, lockedByKey, heldThroughDay, outpointKey, unitsOf, UNIT } from './points-btchold.js';

const DAY = 86400;

export function createBtcHold({ store, readers, endSec = 0, nowSec = () => Math.floor(Date.now() / 1000), log = () => {}, limits = {} }) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS btchold_notes (
      outpoint TEXT PRIMARY KEY, txid TEXT NOT NULL, vout INTEGER NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL,
      from_day INTEGER NOT NULL, registered_at INTEGER NOT NULL, spent_time INTEGER
    );
    CREATE INDEX IF NOT EXISTS btchold_by_address ON btchold_notes (address);
  `);
  const maxNotes = limits.maxNotes ?? 20_000, perClient = limits.perClient ?? 30, windowSecs = limits.windowSecs ?? 600;
  const getNote = db.prepare('SELECT * FROM btchold_notes WHERE outpoint = ?');
  const countNotes = db.prepare('SELECT COUNT(*) AS n FROM btchold_notes WHERE spent_time IS NULL');
  const upsert = db.prepare(`INSERT INTO btchold_notes (outpoint, txid, vout, address, amount, from_day, registered_at, spent_time) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)
    ON CONFLICT(outpoint) DO UPDATE SET address = excluded.address, amount = excluded.amount, from_day = excluded.from_day, registered_at = excluded.registered_at`);
  const setSpent = db.prepare('UPDATE btchold_notes SET spent_time = ? WHERE outpoint = ?');

  const hits = new Map();
  function limited(client) {
    const t = nowSec(), h = hits.get(client);
    if (!h || t - h.from >= windowSecs) { hits.set(client, { from: t, n: 1 }); if (hits.size > 10_000) hits.clear(); return false; }
    return ++h.n > perClient;
  }

  async function register(body, { client = '' } = {}) {
    if (limited(client)) return { status: 429, body: { error: 'too many registrations from here: try again in a few minutes' } };
    let reg;
    try { reg = parseRegistration(body); } catch (err) { return { status: 400, body: { error: err.message } }; }
    if (endSec && nowSec() >= endSec) return { status: 409, body: { error: 'the campaign has ended' } };
    if (!signatureHolds(reg)) return { status: 403, body: { error: 'the signature does not match' } };
    let live;
    try { live = await readers.liveSet(); } catch (err) { log('btchold: the proven notes could not be read:', err?.message || err); return { status: 503, body: { error: 'the proven notes could not be read: try again in a minute' } }; }
    const today = Math.floor(nowSec() / DAY), accepted = [], rejected = [];
    for (const n of reg.notes) {
      let why = noteRefusal(n, live);
      if (!why) {
        let tx = null;
        try { tx = await readers.getTx(n.txid); } catch { why = 'unread'; }
        if (!why && !lockedByKey(tx?.vout?.[n.vout]?.scriptpubkey, reg.pubkey)) why = 'not-yours';
      }
      if (why) { rejected.push({ outpoint: n.outpoint, why }); continue; }
      const kept = getNote.get(n.outpoint);
      // the same note registered again for the same address keeps the day it earns from (a page registers what it holds on every visit)
      if (kept && kept.address === reg.address) { accepted.push({ outpoint: n.outpoint, fromDay: kept.from_day }); continue; }
      if (!kept && countNotes.get().n >= maxNotes) { rejected.push({ outpoint: n.outpoint, why: 'full' }); continue; }
      upsert.run(n.outpoint, n.txid, n.vout, reg.address, String(n.amount), today + 1, nowSec());
      accepted.push({ outpoint: n.outpoint, fromDay: today + 1 });
    }
    return { status: 200, body: { ok: true, accepted, rejected } };
  }

  // The day's points by address, in the shape points-mine-service.js readTally takes. A spend or the live set that cannot be read throws, so the day waits rather than
  // paying on a guess.
  async function tally(day) {
    const end = (day + 1) * DAY;
    const rows = db.prepare('SELECT * FROM btchold_notes WHERE from_day <= ? AND (spent_time IS NULL OR spent_time >= ?)').all(day, end);
    const sums = new Map(), counts = new Map();
    const live = rows.length ? await readers.liveSet() : null;
    for (let i = 0; i < rows.length; i += 4) {
      await Promise.all(rows.slice(i, i + 4).map(async (r) => {
        let held = r.spent_time != null;      // recorded as spent after this day ended
        if (!held) {
          const spend = await readers.outspend(r.txid, r.vout);
          held = heldThroughDay(spend, day);
          // an output still unspent must still be live in the proof: one the pool retired (its value taken there) earns nothing
          if (held && !spend.spent) held = live.has(outpointKey(r.txid, r.vout));
          if (spend.spent && spend.status?.confirmed) setSpent.run(Number(spend.status.block_time), r.outpoint);
        }
        if (!held) return;
        sums.set(r.address, (sums.get(r.address) ?? 0n) + BigInt(r.amount));
        counts.set(r.address, (counts.get(r.address) ?? 0) + 1);
      }));
    }
    const miners = [...sums].map(([miner, sum]) => ({ miner, proofs: counts.get(miner), points: unitsOf(sum) })).filter((m) => m.points > 0);
    return { day, over: nowSec() >= end, miners };
  }

  // What a page shows: totals, and one address's units (never its outpoints: which notes an address holds stays between the page and this service).
  function view({ address = null } = {}) {
    const open = db.prepare('SELECT address, amount FROM btchold_notes WHERE spent_time IS NULL').all();
    const by = new Map();
    let total = 0n;
    for (const r of open) { total += BigInt(r.amount); by.set(r.address, (by.get(r.address) ?? 0n) + BigInt(r.amount)); }
    const me = address ? String(address).toLowerCase() : null;
    return { unit: String(UNIT), notes: open.length, holders: by.size, totalUnits: unitsOf(total), ...(me ? { units: unitsOf(by.get(me) ?? 0n) } : {}) };
  }

  return { register, tally, view };
}

// The campaign's reads: the reflection's live set from tacit-api (kept a minute), and transactions and spends from its chain proxy, then public explorers.
export function btcHoldReaders({ api, fetchImpl = fetch, mirrors = ['https://mempool.space/api'] }) {
  const base = String(api).replace(/\/$/, '');
  const get = async (url) => {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
    return r.json();
  };
  const chain = async (path) => {
    let last;
    for (const url of [`${base}/chain${path}?network=mainnet`, ...mirrors.map((m) => `${m}${path}`)]) {
      try { return await get(url); } catch (err) { last = err; }
    }
    throw last;
  };
  let live = null;
  return {
    async liveSet() {
      if (live && Date.now() - live.at < 60_000) return live.map;
      const j = await get(`${base}/reflection/live?network=mainnet`);
      if (!Array.isArray(j?.liveTriples)) throw new Error('the live set has no notes');
      live = { at: Date.now(), map: new Map(j.liveTriples.map((t) => [String(t[0]).toLowerCase(), t])) };
      return live.map;
    },
    getTx: (txid) => chain(`/tx/${txid}`),
    outspend: (txid, vout) => chain(`/tx/${txid}/outspend/${vout}`),
  };
}
