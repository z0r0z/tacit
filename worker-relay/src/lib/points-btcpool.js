// Points for tETH put in the Bitcoin tETH pool: a campaign of its own with a pocket of its own (points-indexer.js setupBtcPool), paid by the same engine as tETH
// held on Bitcoin (points-mine-service.js createMine, its tally here). A holder registers deposits (each add's txid), signed by the key that holds the share note
// (dapp/btchold-claim.js says what is signed). A deposit counts only if the pool's records say it took that add (GET /amm/op-accepted), only while its share note
// (output 0, to the signing key) stays unspent, and as the tETH that share can take out when it is counted, never more than was put in. The pool takes an add in
// full even off its ratio and leaves the excess to those already in it, so counting what went in would pay whoever holds most of the pool for passing tETH through
// it. An add the pool has not decided yet waits and starts once it has. Whole days only, as for held tETH: registered before the day began, share note unspent
// when it ends. 1 point = 0.001 tETH counted for a day.
//
// Self-contained like points-btchold.js: the service's image holds worker-relay alone (no dapp/); the tests hold the signed text equal to the dapp's.
//
// deps: store (its db), readers { getTx(txid), outspend(txid, vout), opAccepted(txid) -> /amm/op-accepted's answer, pool() -> the pool's record }, poolId, endSec,
// nowSec, log, limits { maxAdds, perClient, windowSecs, maxPending, pendingPerAddress, maxChecks }
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils';
import { TETH_ASSET, UNIT, RegError, tacitPayload, lockedByKey, heldThroughDay, unitsOf, verifyBip340 } from './points-btchold.js';
import { btcHoldReaders } from './points-btchold-service.js';

const DAY = 86400;
export const POOL_PENDING_DAYS = 7;      // a waiting deposit the pool still has not decided after this is dropped (a page registers it again if it is still there)
export const BTCPOOL_TAG = 'tacit-points:teth-btc-pool:v1';
export const BTCPOOL_MAX = 20;
const T_LP_ADD = 0x2d;
const HEX64 = /^[0-9a-f]{64}$/;
const bare = (h) => String(h ?? '').toLowerCase().replace(/^0x/, '');

// The text a holder signs, as the page writes it (dapp/btchold-claim.js).
export function btcPoolText({ address, deposits }) {
  return [BTCPOOL_TAG, String(address).toLowerCase(), ...deposits.map(bare)].join('\n');
}

export function parsePoolRegistration(body) {
  if (!body || typeof body !== 'object') throw new RegError('send a registration');
  const address = String(body.address ?? '').toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(address)) throw new RegError('address must be an Ethereum address');
  const pubkey = String(body.pubkey ?? '').toLowerCase();
  if (!/^0[23][0-9a-f]{64}$/.test(pubkey)) throw new RegError('pubkey must be a compressed public key');
  const sig = String(body.sig ?? '').toLowerCase();
  if (!/^[0-9a-f]{128}$/.test(sig)) throw new RegError('sig must be a 64-byte signature');
  if (!Array.isArray(body.deposits) || !body.deposits.length || body.deposits.length > BTCPOOL_MAX) throw new RegError(`list 1 to ${BTCPOOL_MAX} deposits`);
  const deposits = body.deposits.map((d) => bare(d));
  if (deposits.some((d) => !HEX64.test(d))) throw new RegError('a deposit is its transaction id');
  if (new Set(deposits).size !== deposits.length) throw new RegError('a deposit is listed twice');
  return { address, pubkey, sig, deposits };
}

export function poolSignatureHolds({ address, pubkey, sig, deposits }) {
  const msg = sha256(new TextEncoder().encode(btcPoolText({ address, deposits })));
  try { return verifyBip340(hexToBytes(sig), msg, hexToBytes(pubkey.slice(2))); } catch { return false; }
}

const le64 = (b, at) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[at + i]); return v; };
// What an add put in, from its envelope (T_LP_ADD: opcode, variant, the two assets, the two amounts and the shares declared, little-endian), or null when the
// transaction is not an add.
export function lpAddOf(tx) {
  const p = tacitPayload(tx);
  if (!p || p.length < 90 || p[0] !== T_LP_ADD || (p[1] !== 0 && p[1] !== 1)) return null;
  return { variant: p[1], assetA: '0x' + bytesToHex(p.slice(2, 34)), assetB: '0x' + bytesToHex(p.slice(34, 66)), deltaA: le64(p, 66), deltaB: le64(p, 74), shares: le64(p, 82) };
}
export const tethIn = (add) => (add.assetA === TETH_ASSET ? add.deltaA : add.assetB === TETH_ASSET ? add.deltaB : null);

// What the pool's records say of an add: the shares it was paid ({ shares }), that it is not decided yet ({ waiting }), or why it never counts ({ why }). `op` is
// /amm/op-accepted's answer for it; a missing record is final once the scan has passed the add's block.
export function addOutcome(op, tx, add, poolId) {
  if (!op || typeof op.accepted !== 'boolean') throw new Error('the pool records could not be read');
  if (op.accepted) {
    if (op.op !== 'lp_add' || bare(op.pool_id) !== bare(poolId)) return { why: 'other-pool' };
    const out = (op.outputs || []).find((o) => Number(o.vout) === 0);
    // a record from before outputs were kept: the pool then took an add only when it paid exactly the shares declared
    return { shares: out ? BigInt(out.amount) : add.shares };
  }
  if (op.refund) return { why: 'refunded' };
  const height = tx.status?.confirmed ? Number(tx.status.block_height) : 0;
  if (height > 0) {
    if (op.since_height != null && height < Number(op.since_height)) return { why: 'too-old' };
    if (Number(op.scanned_height) >= height) return { why: 'not-taken' };
  }
  return { waiting: true };
}

// The tETH a share can take out of `pool` now, never more than `put`.
export function countedTeth({ shares, put }, pool) {
  const side = bare(pool?.asset_a) === bare(TETH_ASSET) ? pool.reserve_a : bare(pool?.asset_b) === bare(TETH_ASSET) ? pool.reserve_b : null;
  const supply = BigInt(pool?.lp_total_shares ?? 0);
  if (side == null || !(supply > 0n)) throw new Error('the pool could not be read');
  const out = (BigInt(shares) * BigInt(side)) / supply;
  return out < BigInt(put) ? out : BigInt(put);
}

export function createBtcPool({ store, readers, poolId, endSec = 0, nowSec = () => Math.floor(Date.now() / 1000), log = () => {}, limits = {} }) {
  const db = store.db;
  db.exec(`
    CREATE TABLE IF NOT EXISTS btcpool_adds (
      txid TEXT PRIMARY KEY, address TEXT NOT NULL, teth TEXT NOT NULL, shares TEXT NOT NULL, from_day INTEGER NOT NULL,
      registered_at INTEGER NOT NULL, spent_time INTEGER, verified INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS btcpool_by_address ON btcpool_adds (address);
  `);
  const maxAdds = limits.maxAdds ?? 5000, perClient = limits.perClient ?? 30, windowSecs = limits.windowSecs ?? 600;
  const maxPending = limits.maxPending ?? 500, pendingPerAddress = limits.pendingPerAddress ?? 20, maxChecks = limits.maxChecks ?? 600;
  const get = db.prepare('SELECT * FROM btcpool_adds WHERE txid = ?');
  const countAll = db.prepare('SELECT COUNT(*) AS n FROM btcpool_adds WHERE spent_time IS NULL');
  const countPending = db.prepare('SELECT COUNT(*) AS n FROM btcpool_adds WHERE verified = 0');
  const countPendingFor = db.prepare('SELECT COUNT(*) AS n FROM btcpool_adds WHERE verified = 0 AND address = ?');
  const upsert = db.prepare(`INSERT INTO btcpool_adds (txid, address, teth, shares, from_day, registered_at, spent_time, verified) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
    ON CONFLICT(txid) DO UPDATE SET address = excluded.address, shares = excluded.shares, from_day = excluded.from_day, registered_at = excluded.registered_at, verified = excluded.verified`);
  const setSpent = db.prepare('UPDATE btcpool_adds SET spent_time = ? WHERE txid = ?');
  // both only for the very claim that was checked: one registered again by another address while the chain was being read waits for its own check
  const setVerified = db.prepare('UPDATE btcpool_adds SET verified = 1, shares = ?, from_day = MAX(from_day, ?) WHERE txid = ? AND verified = 0 AND address = ?');
  const dropPending = db.prepare('DELETE FROM btcpool_adds WHERE txid = ? AND verified = 0 AND address = ?');

  const hits = new Map();
  function limited(client) {
    const t = nowSec(), h = hits.get(client);
    if (!h || t - h.from >= windowSecs) { hits.set(client, { from: t, n: 1 }); if (hits.size > 10_000) hits.clear(); return false; }
    return ++h.n > perClient;
  }
  const checks = { from: 0, n: 0 };
  const mayCheck = () => { const t = nowSec(); if (t - checks.from >= windowSecs) { checks.from = t; checks.n = 0; } return ++checks.n <= maxChecks; };

  async function register(body, { client = '' } = {}) {
    if (limited(client)) return { status: 429, body: { error: 'too many registrations from here: try again in a few minutes' } };
    let reg;
    try { reg = parsePoolRegistration(body); } catch (err) { return { status: 400, body: { error: err.message } }; }
    if (endSec && nowSec() >= endSec) return { status: 409, body: { error: 'the campaign has ended' } };
    if (!poolSignatureHolds(reg)) return { status: 403, body: { error: 'the signature does not match' } };
    const today = Math.floor(nowSec() / DAY), accepted = [], rejected = [];
    for (const txid of reg.deposits) {
      const kept = get.get(txid);
      // registered already for this address: nothing new to read, and the day it earns from stays
      if (kept?.address === reg.address) { accepted.push({ txid, fromDay: kept.from_day, ...(kept.verified ? {} : { pending: true }) }); continue; }
      let why = null, add = null, out = null;
      if (!mayCheck()) why = 'unread';
      else {
        try {
          const tx = await readers.getTx(txid);
          add = lpAddOf(tx);
          if (!add) why = 'not-an-add';
          else if (tethIn(add) == null) why = 'not-teth';
          else if (!lockedByKey(tx.vout?.[0]?.scriptpubkey, reg.pubkey)) why = 'not-yours';
          else {
            out = addOutcome(await readers.opAccepted(txid), tx, add, poolId);
            why = out.why || null;
            if (!why) {
              const spend = await readers.outspend(txid, 0);
              if (spend?.spent !== false) why = spend?.spent ? 'taken-out' : 'unread';
            }
          }
        } catch { why = 'unread'; }
      }
      if (why) { rejected.push({ txid, why }); continue; }
      const pending = !!out.waiting;
      if (!kept && (countAll.get().n >= maxAdds || (pending && (countPending.get().n >= maxPending || countPendingFor.get(reg.address).n >= pendingPerAddress)))) {
        rejected.push({ txid, why: 'full' }); continue;
      }
      upsert.run(txid, reg.address, String(tethIn(add)), String(out.shares ?? add.shares), today + 1, nowSec(), pending ? 0 : 1);
      accepted.push({ txid, fromDay: today + 1, ...(pending ? { pending: true } : {}) });
    }
    return { status: 200, body: { ok: true, accepted, rejected } };
  }

  // Deposits waiting for the pool: one it has taken counts from here on (from no earlier than the day after it confirmed); one it refunded or did not take, or
  // still has not decided after POOL_PENDING_DAYS, is dropped.
  async function verifyPending() {
    const rows = db.prepare('SELECT * FROM btcpool_adds WHERE verified = 0').all();
    let verified = 0, dropped = 0;
    for (const r of rows) {
      let out = { waiting: true }, tx = null;
      try {
        tx = await readers.getTx(r.txid);
        const add = lpAddOf(tx);
        out = add ? addOutcome(await readers.opAccepted(r.txid), tx, add, poolId) : { why: 'not-an-add' };
      } catch { /* asked again next time */ }
      const at = Number(tx?.status?.block_time) || 0;
      if (out.shares != null && at > 0) verified += setVerified.run(String(out.shares), Math.floor(at / DAY) + 1, r.txid, r.address).changes;
      else if (out.why || (out.shares == null && nowSec() - r.registered_at > POOL_PENDING_DAYS * DAY)) dropped += dropPending.run(r.txid, r.address).changes;
    }
    if (verified || dropped) log(`btcpool: ${verified} waiting deposit(s) now taken by the pool, ${dropped} dropped`);
    return { verified, dropped };
  }

  // The day's points: for each deposit whose share note was unspent through it, the tETH it can take out now (never more than it put in), summed by address in
  // the shape points-mine-service.js readTally takes. A spend or the pool that cannot be read throws, so the day waits rather than paying on a guess.
  async function tally(day) {
    await verifyPending();
    const end = (day + 1) * DAY;
    const rows = db.prepare('SELECT * FROM btcpool_adds WHERE verified = 1 AND from_day <= ? AND (spent_time IS NULL OR spent_time >= ?)').all(day, end);
    const sums = new Map(), counts = new Map();
    const pool = rows.length ? await readers.pool() : null;
    // a pool whose record is being re-checked pays for no day until it reads whole again: the day waits, as for a pool that cannot be read
    if (pool?.follow_agrees === false) throw new Error('the pool\u2019s record is being checked');
    for (let i = 0; i < rows.length; i += 4) {
      await Promise.all(rows.slice(i, i + 4).map(async (r) => {
        if (r.spent_time == null) {
          const spend = await readers.outspend(r.txid, 0);
          if (spend?.spent && spend.status?.confirmed) setSpent.run(Number(spend.status.block_time), r.txid);
          if (!heldThroughDay(spend, day)) return;
        }
        const counted = countedTeth({ shares: r.shares, put: r.teth }, pool);
        if (counted <= 0n) return;
        sums.set(r.address, (sums.get(r.address) ?? 0n) + counted);
        counts.set(r.address, (counts.get(r.address) ?? 0) + 1);
      }));
    }
    const miners = [...sums].map(([miner, sum]) => ({ miner, proofs: counts.get(miner), points: unitsOf(sum) })).filter((m) => m.points > 0);
    return { day, over: nowSec() >= end, miners };
  }

  // What a page shows: totals over the deposits the pool has taken (as they went in), and one address's units and waiting deposits (never their txids).
  function view({ address = null } = {}) {
    const open = db.prepare('SELECT address, teth FROM btcpool_adds WHERE verified = 1 AND spent_time IS NULL').all();
    const by = new Map();
    let total = 0n;
    for (const r of open) { total += BigInt(r.teth); by.set(r.address, (by.get(r.address) ?? 0n) + BigInt(r.teth)); }
    const me = address ? String(address).toLowerCase() : null;
    const waiting = me ? db.prepare('SELECT teth FROM btcpool_adds WHERE verified = 0 AND address = ?').all(me) : [];
    return { unit: String(UNIT), pool: bare(poolId), deposits: open.length, holders: by.size, totalUnits: unitsOf(total),
      ...(me ? { units: unitsOf(by.get(me) ?? 0n), pending: waiting.length, pendingUnits: unitsOf(waiting.reduce((s, r) => s + BigInt(r.teth), 0n)) } : {}) };
  }

  return { register, tally, verifyPending, view };
}

// The campaign's reads: transactions and spends as the held-tETH campaign reads them, and the pool's records and state from tacit-api.
export function btcPoolReaders({ api, poolId, fetchImpl = fetch, mirrors }) {
  const base = String(api).replace(/\/$/, '');
  const chain = btcHoldReaders({ api, fetchImpl, ...(mirrors ? { mirrors } : {}) });
  const get = async (url) => {
    const r = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new Error(`${new URL(url).host} answered ${r.status}`);
    return r.json();
  };
  return {
    getTx: chain.getTx,
    outspend: chain.outspend,
    opAccepted: (txid) => get(`${base}/amm/op-accepted?txid=${txid}&network=mainnet`),
    async pool() { const j = await get(`${base}/amm/pool/${bare(poolId)}?network=mainnet`); return j?.pool ?? j; },
  };
}
