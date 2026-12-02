// The tETH-on-Bitcoin campaign's records and day tally (points-btchold.js says what counts). The payout is a feed campaign (points-mine-service.js createMine)
// whose feed is `tally` here, so a day's TAC is shared as proof mining's is: pro rata by points, a point never paid more than the schedule's cap, from the campaign's
// own pocket (outside the daily pot, so nobody earning in it is paid less), credited as ledger adjustments (tb:day:<day>:<address>), and held back while the pocket or
// the distributor's funding would not cover it.
//
// A note registered before the proof has reached it waits (verified = 0): it counts for nothing, shows in no total, and joins the rest only once the reflection holds
// exactly what was registered (verifyPending, run by the service's loop and before every tally). One join is then enough, though the proof trails Bitcoin by hours.
//
// A note bound to this pool (made ready to come back fast) counts too, while the pool has not recorded it taken by the fast lane (`lane_nu`, its nullifier there,
// checked at registration and for every day paid), so the same tETH never counts on both sides.
//
// deps: store (its db), readers { liveSet() -> Map of live triples with `.height`, the block it is proven through; getTx(txid), outspend(txid, vout),
// laneSpent(nullifier) -> whether the pool has recorded it spent }, binding (this pool's name in a bound note; without one no bound note counts), endSec, nowSec,
// log, limits { maxNotes, perClient, windowSecs, maxPending, pendingPerAddress, maxChecks }
import { keccak_256 } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { parseRegistration, signatureHolds, noteRefusal, tripleRefusal, lockedByKey, heldThroughDay, outpointKey, commitmentHash, boundNullifier, boundTarget, unitsOf, UNIT } from './points-btchold.js';

const DAY = 86400;
export const PENDING_DAYS = 7;      // a waiting note the proof still does not hold after this is dropped (a page registers it again if it is still there)

// Back pay as a campaign of one day for createMine, from POINTS_TETHBTC_BACK's entry: `terms.fromDay` is the last day to join by and the day paid, pro rata if its
// budget would not pay everyone at the cap. The engine stops trying a few days after a campaign ends and what waits must not be lost, so its end is a month on.
export const backPayCfg = (terms) => ({
  schedule: [terms, { fromDay: terms.fromDay + 1, off: true }], feedUrl: 'btchold://back', pocketWei: terms.dailyWei,
  endSec: (terms.fromDay + 31) * DAY - 1, campaign: { name: 'tethbtcback', prefix: 'tbr:', table: 'tbr', label: 'tETH on Bitcoin back pay' },
});

export function createBtcHold({ store, readers, binding = null, endSec = 0, nowSec = () => Math.floor(Date.now() / 1000), log = () => {}, limits = {} }) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS btchold_notes (
      outpoint TEXT PRIMARY KEY, txid TEXT NOT NULL, vout INTEGER NOT NULL, address TEXT NOT NULL, amount TEXT NOT NULL,
      from_day INTEGER NOT NULL, registered_at INTEGER NOT NULL, spent_time INTEGER, commit_hash TEXT, verified INTEGER NOT NULL DEFAULT 1, lane_nu TEXT
    );
    CREATE INDEX IF NOT EXISTS btchold_by_address ON btchold_notes (address);
  `);
  // a table made before notes could wait: every row in it was proven when it was registered
  const have = new Set(db.prepare('PRAGMA table_info(btchold_notes)').all().map((c) => c.name));
  if (!have.has('commit_hash')) db.exec('ALTER TABLE btchold_notes ADD COLUMN commit_hash TEXT');
  if (!have.has('verified')) db.exec('ALTER TABLE btchold_notes ADD COLUMN verified INTEGER NOT NULL DEFAULT 1');
  if (!have.has('lane_nu')) db.exec('ALTER TABLE btchold_notes ADD COLUMN lane_nu TEXT');
  const maxNotes = limits.maxNotes ?? 20_000, perClient = limits.perClient ?? 30, windowSecs = limits.windowSecs ?? 600;
  const maxPending = limits.maxPending ?? 2000, pendingPerAddress = limits.pendingPerAddress ?? 40, maxChecks = limits.maxChecks ?? 600;
  const getNote = db.prepare('SELECT * FROM btchold_notes WHERE outpoint = ?');
  const countNotes = db.prepare('SELECT COUNT(*) AS n FROM btchold_notes WHERE spent_time IS NULL');
  const countPending = db.prepare('SELECT COUNT(*) AS n FROM btchold_notes WHERE verified = 0');
  const countPendingFor = db.prepare('SELECT COUNT(*) AS n FROM btchold_notes WHERE verified = 0 AND address = ?');
  const upsert = db.prepare(`INSERT INTO btchold_notes (outpoint, txid, vout, address, amount, from_day, registered_at, spent_time, commit_hash, verified, lane_nu)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
    ON CONFLICT(outpoint) DO UPDATE SET address = excluded.address, amount = excluded.amount, from_day = excluded.from_day, registered_at = excluded.registered_at,
      commit_hash = excluded.commit_hash, verified = excluded.verified, lane_nu = excluded.lane_nu`);
  const setSpent = db.prepare('UPDATE btchold_notes SET spent_time = ? WHERE outpoint = ?');
  // both only for the very claim that was checked: one registered again while the chain was being read waits for its own check
  const setVerified = db.prepare('UPDATE btchold_notes SET verified = 1, from_day = MAX(from_day, ?) WHERE outpoint = ? AND verified = 0 AND commit_hash = ?');
  const dropPending = db.prepare('DELETE FROM btchold_notes WHERE outpoint = ? AND verified = 0 AND commit_hash = ?');

  const hits = new Map();
  function limited(client) {
    const t = nowSec(), h = hits.get(client);
    if (!h || t - h.from >= windowSecs) { hits.set(client, { from: t, n: 1 }); if (hits.size > 10_000) hits.clear(); return false; }
    return ++h.n > perClient;
  }
  // chain reads for notes the proof does not hold, across all callers: past this, they are asked again later
  const checks = { from: 0, n: 0 };
  const mayCheck = () => { const t = nowSec(); if (t - checks.from >= windowSecs) { checks.from = t; checks.n = 0; } return ++checks.n <= maxChecks; };

  // The nullifier the fast lane would record for this note, when it is bound to this pool at the key's own Taproot output; null otherwise.
  function laneOf(tx, n, pubkey) {
    const x = pubkey.slice(2);
    if (!binding || String(tx.vout?.[n.vout]?.scriptpubkey).toLowerCase() !== '5120' + x || boundTarget(tx) !== binding) return null;
    return boundNullifier({ amount: n.amount, blinding: n.blinding, authKey: '0x' + x, binding });
  }
  // Why a bound note with an owner key does not count, or null: only one bound to this pool, whose record can be watched, and not taken by it already.
  async function laneRefusal(nu) {
    if (!nu) return 'can-leave';
    try { return (await readers.laneSpent(nu)) ? 'can-leave' : null; } catch { return 'unread'; }
  }

  // Why a note the proof does not hold may not wait for it, or null: only one the proof has not reached yet (unconfirmed, or in a later block) and not spent can.
  async function waitRefusal(n, tx, live) {
    const proven = Number(live.height);
    if (!(proven > 0)) return 'not-proven';
    if (tx.status?.confirmed && !(Number(tx.status.block_height) > proven)) return 'not-proven';
    try { return (await readers.outspend(n.txid, n.vout))?.spent === false ? null : 'not-proven'; } catch { return 'unread'; }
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
      if (n.amount === 0n) { rejected.push({ outpoint: n.outpoint, why: 'empty' }); continue; }      // a transfer's padding output holds nothing
      const kept = getNote.get(n.outpoint), mine = kept?.address === reg.address;
      let why = noteRefusal(n, live), hash = null, tx = null, pending = false, laneNu = null;
      try { hash = commitmentHash(n.amount, n.blinding); } catch { why = 'wrong-opening'; }
      // already waiting, registered just so: nothing new to read
      if (why === 'not-proven' && mine && !kept.verified && kept.commit_hash === hash) { accepted.push({ outpoint: n.outpoint, fromDay: kept.from_day, pending: true }); continue; }
      const mayWait = why === 'not-proven' && !kept?.verified, bound = why === 'can-leave';
      if (mayWait && !mayCheck()) why = 'unread';
      else if (!why || mayWait || bound) {
        try { tx = await readers.getTx(n.txid); } catch { why = 'unread'; }
        if (tx && !lockedByKey(tx.vout?.[n.vout]?.scriptpubkey, reg.pubkey)) why = 'not-yours';
        else if (tx) {
          laneNu = laneOf(tx, n, reg.pubkey);
          if (bound) why = await laneRefusal(laneNu);
          else if (mayWait) { why = await waitRefusal(n, tx, live); pending = !why; }
        }
      }
      if (why) { rejected.push({ outpoint: n.outpoint, why }); continue; }
      // the same note registered again for the same address keeps the day it earns from (a page registers what it holds on every visit)
      if (!pending && mine && kept.verified) { accepted.push({ outpoint: n.outpoint, fromDay: kept.from_day }); continue; }
      if (!kept && (countNotes.get().n >= maxNotes || (pending && (countPending.get().n >= maxPending || countPendingFor.get(reg.address).n >= pendingPerAddress)))) {
        rejected.push({ outpoint: n.outpoint, why: 'full' }); continue;
      }
      // a note that waited and is proven now keeps its day, unless it confirmed later than that
      const confirmed = Number(tx?.status?.block_time) || 0;
      const fromDay = mine ? Math.max(kept.from_day, pending || !confirmed ? 0 : Math.floor(confirmed / DAY) + 1) : today + 1;
      upsert.run(n.outpoint, n.txid, n.vout, reg.address, String(n.amount), fromDay, mine ? kept.registered_at : nowSec(), hash, pending ? 0 : 1, laneNu);
      accepted.push({ outpoint: n.outpoint, fromDay, ...(pending ? { pending: true } : {}) });
    }
    return { status: 200, body: { ok: true, accepted, rejected } };
  }

  // Notes waiting for the proof: one the reflection now holds as registered counts from here on (from no earlier than the day after it confirmed); one it holds
  // otherwise, or still not after PENDING_DAYS, is dropped.
  async function verifyPending() {
    const rows = db.prepare('SELECT * FROM btchold_notes WHERE verified = 0').all();
    let verified = 0, dropped = 0;
    if (!rows.length) return { verified, dropped };
    const live = await readers.liveSet();
    for (const r of rows) {
      const t = live.get(outpointKey(r.txid, r.vout));
      if (!t) { if (nowSec() - r.registered_at > PENDING_DAYS * DAY) dropped += dropPending.run(r.outpoint, r.commit_hash).changes; continue; }
      const refusal = tripleRefusal(t, r.commit_hash);
      if (refusal && !(refusal === 'can-leave' && r.lane_nu)) { dropped += dropPending.run(r.outpoint, r.commit_hash).changes; continue; }
      let at = 0;
      try { at = Number((await readers.getTx(r.txid))?.status?.block_time) || 0; } catch { /* read next time */ }
      if (at > 0) verified += setVerified.run(Math.floor(at / DAY) + 1, r.outpoint, r.commit_hash).changes;
    }
    if (verified || dropped) log(`btchold: ${verified} waiting note(s) now proven, ${dropped} dropped`);
    return { verified, dropped };
  }

  // Of `rows`, those still held at the end of `day`, summed by address with each note counted as `weigh` says (nothing for a weight of zero), in the shape
  // points-mine-service.js readTally takes. A spend or the live set that cannot be read throws, so the day waits rather than paying on a guess.
  async function heldTally(day, rows, weigh) {
    const end = (day + 1) * DAY;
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
        // a bound note the pool has taken is on Ethereum now, whatever its Bitcoin output says
        if (held && r.lane_nu && await readers.laneSpent(r.lane_nu)) held = false;
        const weight = held ? await weigh(r) : 0n;
        if (weight <= 0n) return;
        sums.set(r.address, (sums.get(r.address) ?? 0n) + weight);
        counts.set(r.address, (counts.get(r.address) ?? 0) + 1);
      }));
    }
    const miners = [...sums].map(([miner, sum]) => ({ miner, proofs: counts.get(miner), points: unitsOf(sum) })).filter((m) => m.points > 0);
    return { day, over: nowSec() >= end, miners };
  }

  // The day's points: what each address held through it, among the proven notes.
  async function tally(day) {
    await verifyPending();
    const rows = db.prepare('SELECT * FROM btchold_notes WHERE verified = 1 AND from_day <= ? AND (spent_time IS NULL OR spent_time >= ?)').all(day, (day + 1) * DAY);
    return heldTally(day, rows, (r) => BigInt(r.amount));
  }

  // Back pay, one tally on day `day`: for every note registered by the end of that day and still held through it, the whole days it had been held before `first`,
  // the first day the campaign pays, counted from the day after it confirmed. A note holds its confirmation time on chain, so nothing is taken on the holder's word.
  async function backTally(day, first) {
    await verifyPending();
    const end = (day + 1) * DAY;
    const rows = db.prepare('SELECT * FROM btchold_notes WHERE verified = 1 AND registered_at < ? AND (spent_time IS NULL OR spent_time >= ?)').all(end, end);
    return heldTally(day, rows, async (r) => {
      const confirmed = Number((await readers.getTx(r.txid))?.status?.block_time);
      if (!(confirmed > 0)) throw new Error('when a note confirmed could not be read');
      const days = first - Math.floor(confirmed / DAY) - 1;
      return days > 0 ? BigInt(r.amount) * BigInt(days) : 0n;
    });
  }

  // What a page shows: totals over proven notes, and one address's units and waiting notes (never its outpoints: which notes an address holds stays between the page
  // and this service). Waiting notes are in no total, so none can move the rate a page quotes before it is proven.
  function view({ address = null } = {}) {
    const open = db.prepare('SELECT address, amount FROM btchold_notes WHERE spent_time IS NULL AND verified = 1').all();
    const by = new Map();
    let total = 0n;
    for (const r of open) { total += BigInt(r.amount); by.set(r.address, (by.get(r.address) ?? 0n) + BigInt(r.amount)); }
    const me = address ? String(address).toLowerCase() : null;
    const waiting = me ? db.prepare('SELECT amount FROM btchold_notes WHERE verified = 0 AND address = ?').all(me) : [];
    return { unit: String(UNIT), notes: open.length, holders: by.size, totalUnits: unitsOf(total),
      ...(me ? { units: unitsOf(by.get(me) ?? 0n), pending: waiting.length, pendingUnits: unitsOf(waiting.reduce((s, r) => s + BigInt(r.amount), 0n)) } : {}) };
  }

  return { register, tally, backTally, verifyPending, view };
}

// The campaign's reads: the reflection's live set from tacit-api (kept a minute), transactions and spends from its chain proxy, then public explorers, and from
// the pool (`client`, a viem public client, and `pool`) whether a nullifier is spent: `nullifierSpent`, storage slot 70 (as the fast page reads it).
export const NULLIFIER_SPENT_SLOT = 70n;
export function btcHoldReaders({ api, fetchImpl = fetch, mirrors = ['https://mempool.space/api'], client = null, pool = null }) {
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
      const map = new Map(j.liveTriples.map((t) => [String(t[0]).toLowerCase(), t]));
      map.height = Number(j.height) || 0;
      live = { at: Date.now(), map };
      return map;
    },
    getTx: (txid) => chain(`/tx/${txid}`),
    outspend: (txid, vout) => chain(`/tx/${txid}/outspend/${vout}`),
    async laneSpent(nu) {
      if (!client || !pool) throw new Error('no node to ask what the pool has recorded');
      const slot = '0x' + bytesToHex(keccak_256(concatBytes(hexToBytes(String(nu).replace(/^0x/, '').padStart(64, '0')), hexToBytes(NULLIFIER_SPENT_SLOT.toString(16).padStart(64, '0')))));
      return BigInt((await client.getStorageAt({ address: pool, slot })) || 0) !== 0n;
    },
  };
}
