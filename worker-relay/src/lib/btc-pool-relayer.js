// Relayer for the Bitcoin-native shielded pool (DESIGN-btc-shielded-pool.md §6, SPEC §3.10).
// Quotes a per-asset fee and the batch's bind outpoint (a confirmed relayer UTXO the carrier spends), binds
// exit_vout slots of a fixed carrier layout at submit time, admits payloads only when their bind is the quoted
// outpoint, the client's proof (and an exit's boundary) verifies natively against the local replayed root, the
// nullifiers are free, and one output is fully received by the relayer's pool wallet, then carries them in one
// commit/reveal pair funded from its own BTC.
//
// Keys: BTC_POOL_RELAYER_BTC_KEY (funding + envelope signing) and BTC_POOL_RELAYER_POOL_SEED (pool wallet).
// Both are read once and removed from process.env.

import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { secp, sha256, keccak_256, hmac, hexToBytes, bytesToHex, concatBytes } from '../../../dapp/vendor/tacit-deps.min.js';
import { makeBtcShieldedPool } from '../../../dapp/btc-shielded-pool.js';
import { makeBtcWallet } from '../../../dapp/bitcoin-taproot-wallet.js';
import { parseTx, decodeEnvelopeScript } from './btc-pool-chain.js';
import { clientKey } from './token-bucket.js';
import { encodeAggregate, aggregateStatement, AGG_WRAP_PLONK, AGG_WRAP_GROTH16 } from '../../../worker/src/btc-shielded-pool.js';
import { parseUrl } from './safe-url.js';

// RFC 6979 nonces for the ECDSA commit-input signatures.
if (!secp.etc.hmacSha256Sync) secp.etc.hmacSha256Sync = (k, ...m) => hmac(sha256, k, concatBytes(...m));

export const ANCHOR_WINDOW = 144;
const T_BTC_SPEND = 0x6d;
const NF_AT = 1 + 32 + 4 + 36 + 1; // opcode ‖ asset ‖ h_anchor ‖ bind ‖ n_in
const ENVELOPE_DUST = 330;
const MAX_BODY_BYTES = 16 * 1024;
const P2WPKH_IN_VB = 68;
const P2WPKH_OUT_VB = 31;
const P2WPKH_IN_BASE = 41;
const P2WPKH_IN_WIT = 1 + 1 + 72 + 1 + 33;
const TERMINAL = new Set(['confirmed', 'dropped', 'rejected', 'replayed-elsewhere']);
const CARRIER_DONE = new Set(['confirmed', 'dropped', 'empty', 'cancelled']);
// A P2WPKH output: 8 value + 1 script length + 22 script. What one more change output adds to the commit.
const CHANGE_OUT_VB = 31;

// How to hand a carrier's change back. One output is the natural thing to do and the wrong thing to keep
// doing: every carrier spends its funding and returns the remainder as a single coin, so the wallet
// converges on one — and one coin is the shape the relayer cannot work in, because the first quote reserves
// it as a bind and nothing is left to fund the carrier.
//
// Splitting is only worth it when every piece lands at a useful size, so this returns one output unless it
// can do better. The extra outputs are paid for out of the change, which is why the inputs already chosen
// still cover the transaction and nothing needs re-selecting. Values returned always sum, with the fee the
// extra outputs cost, to exactly the change passed in.
export function planChangeOutputs({ change, rate, survive, dust, targetCoins = 6, targetCoinSats = 12000, maxChangeSplit = 4 }) {
  if (!(change >= dust)) return [];
  const want = Math.min(maxChangeSplit, Math.max(1, targetCoins - Math.max(0, survive)));
  for (let k = want; k > 1; k--) {
    const extraFee = Math.ceil(CHANGE_OUT_VB * (k - 1) * rate);
    const each = Math.floor((change - extraFee) / k);
    if (each < targetCoinSats || each < dust) continue;
    const parts = new Array(k).fill(each);
    parts[0] = change - extraFee - each * (k - 1);   // the remainder rides on the first
    return parts;
  }
  return [change];
}
// States in which each transaction has actually been broadcast, so its txid is worth reporting.
const REVEAL_OUT = new Set(['broadcast', 'confirmed']);
const COMMIT_OUT = new Set(['committed', 'broadcast', 'confirmed', 'cancelling', 'cancelled']);

const strip = (h) => String(h).replace(/^0x/i, '').toLowerCase();
const toHex = (v) => (v == null ? null : typeof v === 'string' ? strip(v) : bytesToHex(v));
const newId = () => randomBytes(16).toString('hex');
const bpm = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256 });

export class RelayError extends Error {
  constructor(status, message, extra = null, retryAfter = 0) { super(message); this.status = status; this.extra = extra; if (retryAfter) this.retryAfter = retryAfter; }
}
const bad = (m) => new RelayError(400, m);

// Public signals of a spend payload against `root` (hex), the exit boundary checked; throws when it fails.
export function spendPublics(payload, root) {
  return bpm.payloadPublics(payload, { root: typeof root === 'string' ? '0x' + strip(root) : root }).publics;
}

// ── BIP-341 script-path sighash, SIGHASH_DEFAULT, any input index ──
const tagged = (tag, ...m) => { const t = sha256(new TextEncoder().encode(tag)); return sha256(concatBytes(t, t, ...m)); };
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
const u64 = (v) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, BigInt(v), true); return b; };
const compact = (n) => (n < 0xfd ? Uint8Array.of(n) : n <= 0xffff ? Uint8Array.of(0xfd, n & 0xff, n >> 8) : concatBytes(Uint8Array.of(0xfe), u32(n)));
export function tapScriptSighash(tx, inputIdx, prevouts, leafHash) {
  const rev = (h) => hexToBytes(h).reverse();
  return tagged('TapSighash', concatBytes(
    Uint8Array.of(0x00, 0x00), u32(tx.version), u32(tx.locktime),
    sha256(concatBytes(...tx.inputs.flatMap((i) => [rev(i.txid), u32(i.vout)]))),
    sha256(concatBytes(...prevouts.map((p) => u64(p.value)))),
    sha256(concatBytes(...prevouts.flatMap((p) => [compact(p.script.length), p.script]))),
    sha256(concatBytes(...tx.inputs.map((i) => u32(i.sequence ?? 0xffffffff)))),
    sha256(concatBytes(...tx.outputs.flatMap((o) => [u64(o.value), compact(o.script.length), o.script]))),
    Uint8Array.of(0x02), u32(inputIdx), leafHash, Uint8Array.of(0x00), u32(0xffffffff),
  ));
}

// Standard output scripts only, so every carrier stays relayable.
export function isStandardSpk(s) {
  const n = s.length;
  return (n === 34 && s[0] === 0x51 && s[1] === 0x20)
    || (n === 22 && s[0] === 0x00 && s[1] === 0x14)
    || (n === 34 && s[0] === 0x00 && s[1] === 0x20)
    || (n === 25 && s[0] === 0x76 && s[1] === 0xa9 && s[2] === 0x14 && s[23] === 0x88 && s[24] === 0xac)
    || (n === 23 && s[0] === 0xa9 && s[1] === 0x14 && s[22] === 0x87);
}

// nf hex → keccak(body) hex (null when the envelope does not parse) for every T_BTC_SPEND envelope of a tx.
export function spendsOfTx(tx) {
  const out = new Map();
  for (const i of tx.vin) {
    if (!i.witness || i.witness.length !== 3) continue;
    const env = decodeEnvelopeScript(i.witness[1]);
    if (!env || env.opcode !== T_BTC_SPEND) continue;
    const p = env.payload;
    if (p.length < NF_AT) continue;
    let body = null;
    try { body = bytesToHex(keccak_256(bpm.parseSpend(p, { full: true }).body)); } catch { /* nullifiers still count */ }
    const n = p[NF_AT - 1];
    for (let j = 0; j < n && NF_AT + 32 * (j + 1) <= p.length; j++) out.set(bytesToHex(p.subarray(NF_AT + 32 * j, NF_AT + 32 * (j + 1))), body);
  }
  return out;
}
export const spendNullifiersOfTx = (tx) => new Set(spendsOfTx(tx).keys());

// Pool view over a live indexer: committed tip, retained roots, replayed nullifier set, plus the chain tip and
// the spends seen in blocks the replay has not reached yet (indexer `trackAhead`).
export function poolViewFromIndexer(ix) {
  const rootHex = (r) => (r == null ? null : typeof r === 'string' ? strip(r) : bytesToHex(r));
  return {
    tip: () => ix.state.tip,
    chainTip: () => ix.chainTip,
    rootAt: (h) => rootHex(ix.state.roots.get(h)),
    isSpent: (nf) => ix.state.nullifiers.has(strip(nf)),
    spentBy: (nf) => ix.state.nullifiers.get(strip(nf))?.txid ?? null,
    pendingSpend: (nf) => {
      const t = ix.state.tip ?? -1;
      for (const [h, b] of ix.ahead || []) if (h > t) { const r = b.nfs.get(strip(nf)); if (r) return r; }
      return null;
    },
    aheadComplete: () => (typeof ix.aheadComplete === 'function' ? ix.aheadComplete() : true),
  };
}

// ── mempool sources ──
// Spends of pool nullifiers in the mempool, keyed by txid. `listTxids` returns null when the mempool is too
// large to track; entries then age out after `staleMs`.
export function makeMempoolTracker({ listTxids, txHex, maxFetchPerRefresh = 200, staleMs = 30 * 60_000, now = () => Date.now(), log = () => {} }) {
  const byTx = new Map(); // txid → { spends: Map nf → body, at }
  let backoffUntil = 0, backoffMs = 0;
  const limited = (e) => e && (e.status === 429 || /\b429\b|rate.?limit/i.test(String(e.message || '')));
  const backoff = () => { backoffMs = Math.min(10 * 60_000, backoffMs ? backoffMs * 2 : 30_000); backoffUntil = now() + backoffMs; };
  const self = {
    complete: false,
    async refresh() {
      if (now() < backoffUntil) return;
      let ids;
      try { ids = await listTxids(); } catch (e) { if (limited(e)) backoff(); throw e; }
      if (ids == null) {
        self.complete = false;
        for (const [t, r] of byTx) if (now() - r.at > staleMs) byTx.delete(t);
        log('mempool too large to track; skipped');
        return;
      }
      const set = new Set(ids);
      for (const t of byTx.keys()) if (!set.has(t)) byTx.delete(t);
      let fetched = 0;
      for (const t of set) {
        if (byTx.has(t)) continue;
        if (fetched >= maxFetchPerRefresh) { self.complete = false; backoffMs = 0; return; }
        fetched++;
        try { byTx.set(t, { spends: spendsOfTx(parseTx(hexToBytes(strip(await txHex(t)))).tx), at: now() }); } catch (e) {
          if (limited(e)) { backoff(); self.complete = false; return; }
        }
      }
      backoffMs = 0;
      self.complete = true;
    },
    spender(nf, ignore = new Set()) {
      for (const [t, r] of byTx) if (!ignore.has(t) && r.spends.has(nf)) return { txid: t, body: r.spends.get(nf) };
      return null;
    },
    conflict(nfs, ignore = new Set()) {
      for (const n of nfs) { const s = self.spender(n, ignore); if (s) return s.txid; }
      return null;
    },
    size: () => byTx.size,
  };
  return self;
}

// Esplora: /mempool/txids, skipped when larger than `maxTxids`.
export function makeMempoolWatch({ bases, fetchImpl = fetch, maxFetchPerRefresh = 200, maxTxids = 20_000, timeoutMs = 15000, now, log }) {
  const list = bases.map((b) => b.replace(/\/$/, ''));
  const maxBytes = maxTxids * 70 + 2;
  async function get(path, limit = Infinity) {
    let last;
    for (const b of list) {
      try {
        const r = await fetchImpl(b + path, { signal: AbortSignal.timeout(timeoutMs) });
        if (r.ok) {
          if (Number(r.headers?.get?.('content-length') || 0) > limit) { try { await r.body?.cancel?.(); } catch { /* ignore */ } return null; }
          const t = (await r.text()).trim();
          return t.length > limit ? null : t;
        }
        last = Object.assign(new Error(`${path} -> ${r.status}`), { status: r.status });
        if (r.status === 429) break;
      } catch (e) { last = e; }
    }
    throw last;
  }
  return makeMempoolTracker({
    listTxids: async () => { const t = await get('/mempool/txids', maxBytes); if (t == null) return null; const ids = JSON.parse(t); return ids.length > maxTxids ? null : ids; },
    txHex: (t) => get(`/tx/${t}/hex`),
    maxFetchPerRefresh, now, log,
  });
}

export function makeBitcoindRpc({ url, user = null, pass = null, fetchImpl = fetch, timeoutMs = 20000 }) {
  const u = new URL(url);
  const auth = user != null ? `${user}:${pass ?? ''}` : u.username ? `${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}` : null;
  u.username = ''; u.password = '';
  const endpoint = u.toString();
  let id = 0;
  return async (method, params = []) => {
    const r = await fetchImpl(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(auth ? { Authorization: 'Basic ' + Buffer.from(auth).toString('base64') } : {}) },
      body: JSON.stringify({ jsonrpc: '1.0', id: ++id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = await r.json().catch(() => null);
    if (!j) throw Object.assign(new Error(`${method} -> ${r.status}`), { status: r.status });
    if (j.error) throw Object.assign(new Error(`${method}: ${j.error.message || JSON.stringify(j.error)}`), { status: r.status });
    return j.result;
  };
}

// bitcoind: getrawmempool + getrawtransaction.
export function makeBitcoindMempool({ rpc, maxFetchPerRefresh = 5000, maxTxids = 500_000, now, log }) {
  return makeMempoolTracker({
    listTxids: async () => { const ids = await rpc('getrawmempool', [false]); return ids.length > maxTxids ? null : ids; },
    txHex: (t) => rpc('getrawtransaction', [t, false]),
    maxFetchPerRefresh, now, log,
  });
}

// ── admission helpers ──
export function makeRateLimiter({ perMin = 60, burst = 30, maxClients = 10_000, now = () => Date.now() } = {}) {
  const buckets = new Map();
  const fill = (b, t) => { b.tokens = Math.min(burst, b.tokens + ((t - b.at) * perMin) / 60_000); b.at = t; };
  const check = (key) => {
    const t = now();
    let b = buckets.get(key);
    if (!b) {
      if (buckets.size >= maxClients) for (const [k, v] of buckets) { fill(v, t); if (v.tokens >= burst) buckets.delete(k); }
      if (buckets.size >= maxClients) return false;
      b = { tokens: burst, at: t };
      buckets.set(key, b);
    }
    fill(b, t);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  };
  // Whole seconds until this key has a token again, so a 429 can say how long to wait.
  check.retryAfter = (key) => {
    const b = buckets.get(key);
    return b ? Math.max(1, Math.ceil(((1 - b.tokens) * 60_000) / perMin / 1000)) : 1;
  };
  return check;
}

export { clientKey };

function makeSemaphore(n) {
  let active = 0;
  const waiting = [];
  const run = async (fn) => {
    if (active >= n) await new Promise((r) => waiting.push(r));
    else active++;
    try { return await fn(); } finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
  run.active = () => active;
  return run;
}

// chain:    { utxos(address), feeRate(), broadcast(hex), txStatus(txid) → { confirmed, block_height } | null,
//             outspend?(txid, vout) → { spent } }
// pool:     { tip(), rootAt(h) → hex|null, isSpent(nfHex), chainTip?(), spentBy?(nf) → txid|null,
//             pendingSpend?(nf) → { txid, body }|null, aheadComplete?() }
// verifier: { enabled, verify({ proof, publics }) → bool }  (lib/btc-pool-verify.js)
// mempool:  { refresh(), conflict(nfs, ignoreTxids) → txid|null, spender?(nf, ignoreTxids) → { txid, body }|null }
//           (accepted for configuration; conflicts are taken from the replay only, see spentElsewhere)
// persist:  { save(payloadRecs, carrierRecs), load() → { payloads, carriers } } (optional)
// aggregator: async ({ spends: [{ proof: hex, publics: [dec; 12] }] }) → { wrap: 'plonk'|'groth16', proof: hex }
//           (optional). With it, a carrier of at least `aggMin` spends posts them proofless under one T_BTC_AGG,
//           once the relayer's own verifier (verifier.verifyAggregate) accepts the aggregate; any failure posts
//           the individual proofs instead.
export function createRelayer({
  network = 'signet', btcKey, poolSeed, fees, pool, verifier, chain, mempool = null, persist = null,
  exitSats = 546, batchMs = 60_000, maxPayloads = 16, maxSlots = 8, anchorMargin = 6, anchorHeadroom,
  bumpWithin = 3, maxReplayLag = 12,
  // Reveal replacements one carrier may make (fee bumps and dropping replayed payloads together). Past it a
  // payload spent elsewhere rides along and the replay rejects it; an expiring carrier is cancelled.
  maxReplacements = 6,
  maxFeeRate = 50, dropAfterMs = 6 * 3600_000, maxPending = 256, maxVerify = 2,
  // How long a carrier may fail to reach the chain before its payloads are handed back. dropAfterMs cannot
  // serve here: it is measured from broadcastAt, which a carrier that never broadcasts never sets. Set
  // below the client's own patience so it reads a reason and self-funds, rather than timing out blind.
  buildGiveUpMs = 4 * 60_000,
  // What the coins left after the bind must add up to before a quote is given. The carrier's real cost is
  // only known once a batch is built; this is the floor under which it certainly cannot be paid for.
  minCarrierSats = 3000,
  // How many spendable coins the relayer tries to keep, and how big each wants to be. A carrier spends its
  // funding and hands the remainder back as one change output, so left alone the wallet converges on a
  // single coin — which is the one shape it cannot work in: the first quote reserves it as a bind and
  // nothing is left to fund the carrier. Change is split back out toward this shape instead.
  targetCoins = 6,
  targetCoinSats = 12000,
  maxChangeSplit = 4,
  // Per-asset price, in the asset's smallest units per satoshi, for assets that opt into cost-linked fees
  // (the third field of BTC_POOL_RELAYER_FEES). Static on purpose: the Bitcoin-lane books are thin, and a
  // fee quoted off one could be moved by whoever wanted a free carrier. It is the asset's price that is
  // held still here, not its cost — see quotedFee.
  feeUnitsPerSat = null,
  feeMarginPct = 135,
  // What a carrier costs, in vbytes, before one has been built to measure. Conservative; the first
  // single-payload carrier replaces it with the real number.
  soloCarrierVb = 2000,
  maxQuotes = 1024, maxQuotesPerClient = 8, quoteTtlMs = 600_000, retainMs = 24 * 3600_000,
  rateLimit = null, now = () => Date.now(), log = () => {}, aggregator = null, aggMin = 2,
} = {}) {
  if (!(btcKey instanceof Uint8Array) || btcKey.length !== 32) throw new Error('relayer BTC key must be 32 bytes');
  if (!(poolSeed instanceof Uint8Array) || poolSeed.length !== 32) throw new Error('relayer pool seed must be 32 bytes');
  if (anchorHeadroom != null) anchorMargin = anchorHeadroom;
  const bp = makeBtcShieldedPool({ secp, keccak256: keccak_256, sha256 });
  const wallet = bp.walletFromSeed(poolSeed, network);
  const btcPriv = BigInt('0x' + bytesToHex(btcKey));
  const { prims } = makeBtcWallet({ priv: btcKey, hrp: network === 'mainnet' ? 'bc' : 'tb', fetchUtxos: chain.utxos, broadcastTx: chain.broadcast, fetchFeeRate: chain.feeRate });
  const fundAddress = prims.wallet.address();
  const changeSpk = prims.p2wpkhScript(prims.wallet.pub);
  const envKey = prims.wallet.xonly();
  const feeTable = new Map([...(fees instanceof Map ? fees : Object.entries(fees || {}))].map(([a, f]) => [strip(a), BigInt(f)]));
  const rateTable = new Map([...(feeUnitsPerSat instanceof Map ? feeUnitsPerSat : Object.entries(feeUnitsPerSat || {}))].map(([a, r]) => [strip(a), BigInt(r)]));
  const verifySlot = makeSemaphore(Math.max(1, maxVerify));

  const quotes = new Map();   // quoteId → { asset, fee, spk, client, used, expiresAt, batchId, bind }
  const payloads = new Map(); // id → record
  const holds = new Map();    // nf hex → payload id
  const reservedUtxos = new Set();
  const carriers = [];
  let batch = null;           // the batch taking quotes
  const draining = [];        // past closesAt: no new quotes, still takes submits for its unexpired quotes
  let opening = null;
  const opKey = (o) => `${o.txid}:${o.vout}`;
  const sameBind = (a, b) => !!a && !!b && a.txid === b.txid && a.vout === b.vout;
  const bindOut = (b) => ({ txid: b.txid, vout: b.vout });
  const releaseBind = (b) => { if (b) reservedUtxos.delete(opKey(b)); };

  // ── persistence ──
  const pRec = (p) => ({
    id: p.id, state: p.state, reason: p.reason || null, nullifiers: p.nullifiers, payload: bytesToHex(p.payload),
    hAnchor: p.hAnchor, root: p.root, asset: p.asset, bodyHash: p.bodyHash, fee: String(p.fee), feeLeaf: toHex(p.feeLeaf),
    slot: p.slot ? { vout: p.slot.vout, spk: bytesToHex(p.slot.spk) } : null, bind: p.bind || null, quoteId: p.quoteId, receivedAt: p.receivedAt,
    batchId: p.batch?.id || null, carrierId: p.carrier?.id || null, foreignTxid: p.foreignTxid || null,
    feeViaForeign: p.feeViaForeign ?? null, publics: p.publics || null, updatedAt: now(),
  });
  const cRec = (c) => ({
    id: c.id, state: c.state, createdAt: c.createdAt, updatedAt: now(), bind: c.bind || null,
    slots: c.slots.map((sl, v) => (sl ? { vout: v, spk: bytesToHex(sl.spk), payloadId: sl.payloadId } : null)).filter(Boolean),
    payloadIds: c.payloads.map((p) => p.id), live: c.live || [],
    commitHex: c.commitHex || null, revealHex: c.revealHex || null, commitTxid: c.commitTxid || null, revealTxid: c.revealTxid || null,
    cancelHex: c.cancelHex || null, cancelTxid: c.cancelTxid || null,
    outputs: (c.outputs || []).map((o) => ({ value: o.value, script: bytesToHex(o.script) })),
    utxos: c.utxos || [], picked: c.picked || [], rate: c.rate ?? null, commitFee: c.commitFee ?? null, revealFee: c.revealFee ?? null,
    broadcastAt: c.broadcastAt ?? null, height: c.height ?? null, replaced: c.replaced || [], bumps: c.bumps || 0, failures: c.failures || 0,
    bumpedAt: c.bumpedAt ?? null, needsReplace: !!c.needsReplace, lastError: c.lastError || null, agg: c.agg || null,
  });
  const save = (c, ...ps) => { if (persist) persist.save(ps.filter(Boolean).map(pRec), c ? [cRec(c)] : []); };

  // The bind of a batch: the smallest confirmed relayer coin not otherwise reserved. The carrier spends it.
  async function reserveBind() {
    const spkHex = bytesToHex(changeSpk);
    const free = (await chain.utxos(fundAddress))
      .filter((u) => u.value >= prims.DUST && u.status?.confirmed !== false && !reservedUtxos.has(opKey(u))
        && (!u.scriptpubkey || strip(u.scriptpubkey) === spkHex))
      .sort((a, b) => a.value - b.value);
    if (!free.length) throw new RelayError(503, 'no confirmed relayer UTXO free to bind');
    // Binding a coin was the whole check, but a bound batch still has to be funded from the coins left
    // over — and that was discovered inside buildCarrier, long after the payer had proved and handed the
    // payload across. Refusing here costs them nothing: no proof has been made yet, and the wallet funds
    // the spend itself the moment a quote does not come back.
    const [bind, ...rest] = free;
    const restSats = rest.reduce((a, u) => a + u.value, 0);
    if (!rest.length || restSats < minCarrierSats) {
      throw new RelayError(503, `relayer cannot fund a carrier: ${rest.length} coin(s) free after the bind, ${restSats} sats`);
    }
    reservedUtxos.add(opKey(bind));
    return { txid: bind.txid, vout: bind.vout, value: bind.value };
  }
  async function openBatch() {
    if (batch && !batch.closed && !batch.draining) return batch;
    if (!opening) {
      opening = (async () => {
        try {
          const bind = await reserveBind();
          batch = { id: newId(), openedAt: now(), closesAt: now() + batchMs, slots: [], payloads: [], closed: false, draining: false, bind };
          return batch;
        } finally { opening = null; }
      })();
    }
    return opening;
  }
  const drain = (b) => { b.draining = true; if (batch === b) batch = null; if (!draining.includes(b)) draining.push(b); };
  const outstanding = (b) => { const t = now(); for (const q of quotes.values()) if (q.batchId === b.id && !q.used && t < q.expiresAt) return true; return false; };
  const batchOf = (bind) => [batch, ...draining].find((b) => b && !b.closed && sameBind(b.bind, bind)) || null;
  const feeFor = (asset) => {
    const f = feeTable.get(strip(asset));
    if (f == null) throw bad('asset not relayed');
    return f;
  };

  // The vbytes of the last carrier that held exactly one payload — the relayer measuring its own costs
  // rather than being told them. Proof size is fixed by the circuit, so this barely moves once set.
  let observedSoloVb = null;

  // What to charge now. The configured figure is a floor; where an asset gives a price, the fee tracks what
  // the carrier will actually cost. Cost is the thing that moves — the fee rate runs from 1 sat/vB to the
  // maxFeeRate cap, a fiftyfold swing against revenue that never changed — while the asset's price against
  // sats barely stirs by comparison. So the sats are measured and the price is a constant.
  //
  // Priced as though the payload rides alone, because on a quiet relayer it usually does and that is the
  // case that loses money. A carrier that ends up shared then runs at a profit, which pays for the ones
  // that do not. Unlike the EVM pool's fee this one is a note in the carrier, so its value is hidden and
  // letting it vary tells an observer nothing; there it is public in pv.fees and deliberately static.
  async function quotedFee(asset) {
    const floor = feeFor(asset);
    const perSat = rateTable.get(strip(asset));
    if (!perSat) return floor;
    // Pricing needs a live fee rate, and reading one can fail — every esplora refusing is the same outage
    // that would stop the relayer broadcasting anyway. Not a reason to stop quoting: the floor is what the
    // fee was before any of this, so fall back to it and say so rather than turning a read into an outage.
    let rate;
    try { rate = await currentRate(); }
    catch (e) { log(`fee rate unavailable (${e?.message || e}) — quoting the configured floor`); return floor; }
    const vb = observedSoloVb ?? soloCarrierVb;
    const sats = Math.ceil((vb * rate * feeMarginPct) / 100);
    const units = BigInt(Math.max(0, sats)) * perSat;
    return units > floor ? units : floor;
  }
  // Next-block reference: the chain tip when known, else the replayed tip.
  const chainRef = () => {
    const t = pool.tip(), c = pool.chainTip ? pool.chainTip() : null;
    return c == null ? t : t == null ? c : Math.max(c, t);
  };
  const minAnchor = () => { const r = chainRef(); return r == null ? null : r + 1 - ANCHOR_WINDOW + anchorMargin; };
  const heldCount = () => { let n = 0; for (const p of payloads.values()) if (p.state === 'verifying' || p.state === 'held' || p.state === 'carried' || p.state === 'broadcast') n++; return n; };
  const freeVout = (b) => { for (let v = 0; v < maxSlots; v++) if (!b || !b.slots[v]) return v; return null; };
  const trimSlots = (b) => { while (b.slots.length && !b.slots[b.slots.length - 1]) b.slots.length--; };
  const ownTxids = () => {
    const s = new Set();
    for (const c of carriers) { if (c.revealTxid) s.add(c.revealTxid); for (const t of c.replaced || []) s.add(t); }
    return s;
  };

  function release(p, state, reason) {
    for (const nf of p.nullifiers) if (holds.get(nf) === p.id) holds.delete(nf);
    p.state = state;
    if (reason) p.reason = reason;
    p.updatedAt = now();
    save(null, p);
  }

  // Spend of `nf` by a transaction other than the relayer's own carriers, as recorded by the replay. A
  // mempool transaction or a block past the replayed tip only names nullifiers: its proof has not been
  // checked, and one that does not verify spends nothing. Such a spend counts once the replay accepts it;
  // if it is rejected instead, the carrier's spend still lands.
  function spentElsewhere(nf, own) {
    const by = pool.spentBy ? pool.spentBy(nf) : null;
    if (by && !own.has(by)) return { txid: by, body: null };
    return null;
  }

  async function info() {
    const b = batch && !batch.closed && !batch.draining ? batch : null;
    return {
      network, address: wallet.addressString, fundAddress,
      // What a quote would say right now, asset by asset — not the configured floor. Callers size a spend
      // from this (amount + fee must come out of the notes they hold), so publishing the floor while
      // quoting something higher hands them an amount their own spend cannot cover. The floor is still
      // here as `feeFloors`, and carrierVb and the margin below show how the number was arrived at.
      fees: Object.fromEntries(await Promise.all([...feeTable.keys()].map(async (a) => ['0x' + a, (await quotedFee(a)).toString()]))),
      feeFloors: Object.fromEntries([...feeTable].map(([a, f]) => ['0x' + a, f.toString()])),
      feeUnitsPerSat: rateTable.size ? Object.fromEntries([...rateTable].map(([a, r]) => ['0x' + a, r.toString()])) : null,
      carrierVb: observedSoloVb ?? soloCarrierVb,
      feeMarginPct,
      exitSats, minAnchor: minAnchor(), anchorPolicy: 'tip - 6, rounded down to a multiple of 6',
      batch: b ? { id: b.id, closesAt: b.closesAt, bind: bindOut(b.bind), exitVout: freeVout(b), slotsLeft: maxSlots - b.slots.filter(Boolean).length } : null,
      verifierEnabled: !!verifier?.enabled, pending: heldCount(),
    };
  }

  function pruneQuotes() {
    const t = now();
    for (const [id, q] of quotes) if (t >= q.expiresAt) quotes.delete(id);
  }

  // { asset, exitScriptPubKey? } → quote. `bind` is the outpoint the sender signs into the body; exitVout is
  // provisional, the slot is bound at submit.
  async function quote({ asset, exitScriptPubKey } = {}, client = null) {
    if (!/^(0x)?[0-9a-fA-F]{64}$/.test(String(asset || ''))) throw bad('asset must be 32 bytes hex');
    const fee = await quotedFee(asset);
    let spk = null;
    if (exitScriptPubKey != null) {
      try { spk = hexToBytes(strip(exitScriptPubKey)); } catch { throw bad('exitScriptPubKey must be hex'); }
      if (!isStandardSpk(spk)) throw bad('exitScriptPubKey is not a standard output script');
    }
    pruneQuotes();
    if (client != null) {
      let n = 0, oldest = null;
      for (const [id, q] of quotes) if (!q.used && q.client === client) { n++; if (oldest == null) oldest = id; }
      if (n >= maxQuotesPerClient && oldest != null) quotes.delete(oldest);
    }
    let open = 0;
    for (const q of quotes.values()) if (!q.used) open++;
    if (open >= maxQuotes) throw new RelayError(503, 'quote table full, retry shortly');
    let b = await openBatch();
    if (b.payloads.length >= maxPayloads) { drain(b); b = await openBatch(); }
    const q = { id: newId(), asset: strip(asset), fee, spk, client, used: false, expiresAt: now() + quoteTtlMs, batchId: b.id, bind: bindOut(b.bind) };
    quotes.set(q.id, q);
    const v = spk ? freeVout(b) : null;
    return {
      quoteId: q.id, asset: '0x' + q.asset, fee: fee.toString(), address: wallet.addressString, bind: bindOut(b.bind),
      exitVout: spk ? (v ?? 0) : null, exitSats: spk ? exitSats : null,
      batchId: b.id, closesAt: b.closesAt, expiresAt: q.expiresAt, minAnchor: minAnchor(),
    };
  }

  // { payload: hex (body ‖ proof_len ‖ proof), quoteId? } → { id, batchId }.
  async function submit({ payload, quoteId } = {}, client = null) {
    let bytes, s;
    try { bytes = hexToBytes(strip(payload)); } catch { throw bad('payload must be hex'); }
    if (bytes.length > MAX_BODY_BYTES) throw bad('payload too large');
    try { s = bp.parseSpend(bytes, { full: true }); } catch (e) { throw bad(`non-canonical spend: ${e.message}`); }
    if (heldCount() >= maxPending) throw new RelayError(503, 'relayer busy');
    const asset = strip(s.asset);
    const nfs = s.nullifiers.map(strip);
    if (s.want) throw bad('a spend with a want is not relayed');
    if (!s.bind) throw bad('payload has no bind: sign over the quoted bind');

    let q = null;
    if (quoteId != null) {
      q = quotes.get(String(quoteId));
      if (!q) throw bad('unknown quote');
      if (q.used) throw bad('quote already used');
      if (now() >= q.expiresAt) throw bad('quote expired');
      if (q.asset !== asset) throw bad('quote is for another asset');
      if (!sameBind(q.bind, s.bind)) throw bad('bind is not the quoted outpoint');
    }
    const fee = q ? q.fee : feeFor(asset);

    if (s.exit) {
      if (!q || !q.spk) throw bad('an exit needs a quote with an exit script');
      if (strip(s.exit.destSpkHash) !== strip(bp.exitDestHash(q.spk))) throw bad('dest_spk_hash does not match the quoted script');
    } else if (q && q.spk) throw bad('quote is for an exit but the spend has none');

    const tip = pool.tip();
    if (tip == null) throw new RelayError(503, 'pool replay not ready');
    const ref = chainRef();
    if (ref - tip > maxReplayLag) throw new RelayError(503, 'pool replay behind the chain tip');
    if (pool.aheadComplete && !pool.aheadComplete()) throw new RelayError(503, 'chain view catching up, retry shortly');
    if (s.hAnchor > tip) throw bad('h_anchor is ahead of the replayed tip');
    if (s.hAnchor < minAnchor()) throw bad('h_anchor too old');
    const root = pool.rootAt(s.hAnchor);
    if (!root) throw bad('no root retained for h_anchor');

    // Only the replayed nullifier set counts here (see spentElsewhere): a mempool or not-yet-replayed
    // envelope naming these nullifiers is unverified.
    for (const nf of nfs) {
      if (pool.isSpent(nf)) throw bad('nullifier already spent');
      if (holds.has(nf)) throw bad('nullifier held by another pending payload');
    }

    const got = s.outputs.map((o) => bp.tryReceive(wallet, o)).filter(Boolean);
    if (!got.length) throw bad('no output is received by the relayer');
    const feeNote = got.reduce((a, b) => (b.value > a.value ? b : a));
    if (feeNote.value < fee) throw bad('fee output below the quoted fee');

    if (!verifier || !verifier.enabled || typeof verifier.verify !== 'function') throw new RelayError(503, 'proof verifier unavailable');

    // Bind the batch, exit slot, nullifiers and quote before the async proof check.
    const b = batchOf(s.bind);
    if (!b) throw new RelayError(409, 'bind names no open carrier of this relayer; request a new quote');
    if (b.payloads.length >= maxPayloads) throw new RelayError(503, 'carrier full; request a new quote');
    const p = {
      id: newId(), state: 'verifying', nullifiers: nfs, payload: bytes, hAnchor: s.hAnchor, root, asset,
      bodyHash: bytesToHex(keccak_256(s.body)), slot: null, bind: { ...b.bind }, quoteId: q ? q.id : null, fee: feeNote.value,
      feeLeaf: feeNote.leaf, receivedAt: now(), batch: b,
    };
    if (s.exit) {
      const v = s.exit.exitVout, free = freeVout(b);
      if (free == null) throw new RelayError(503, `no exit slot left until ${b.closesAt}`);
      if (!(v < maxSlots && !b.slots[v] && v <= b.slots.length)) {
        throw new RelayError(409, 'exit_vout is not free in the open carrier; re-sign with exitVout', { exitVout: free, batchId: b.id });
      }
      p.slot = { vout: v, spk: q.spk, payloadId: p.id };
      b.slots[v] = p.slot;
    }
    b.payloads.push(p);
    for (const nf of nfs) holds.set(nf, p.id);
    if (q) q.used = true;
    payloads.set(p.id, p);

    let ok, publics = null;
    try { publics = spendPublics(bytes, root); } catch { ok = false; }
    try {
      if (publics) ok = await verifySlot(() => verifier.verify({ proof: hexToBytes(strip(s.proof)), publics }));
    } catch (e) {
      ok = null;
      log(`verifier error: ${e?.message || e}`);
    }
    const fail = (status, m) => {
      for (const nf of nfs) if (holds.get(nf) === p.id) holds.delete(nf);
      const bb = p.batch;
      if (p.slot && bb.slots[p.slot.vout] === p.slot) { delete bb.slots[p.slot.vout]; trimSlots(bb); }
      const i = bb.payloads.indexOf(p); if (i >= 0) bb.payloads.splice(i, 1);
      payloads.delete(p.id);
      if (q) q.used = false;
      throw new RelayError(status, m);
    };
    if (ok === null) fail(503, 'proof verifier error');
    if (ok !== true) fail(400, publics ? 'proof does not verify against the replayed root' : 'exit boundary does not verify');
    if (pool.rootAt(s.hAnchor) !== root) fail(409, 'root changed during verification');
    if (b.closed) fail(409, 'carrier closed during verification; request a new quote');
    p.publics = publics;
    p.state = 'held';
    save(null, p);
    log(`payload ${p.id} held for batch ${b.id}`);
    return { id: p.id, batchId: b.id, closesAt: b.closesAt };
  }

  function status(id) {
    const p = payloads.get(String(id));
    if (!p) return null;
    return {
      // Both txids exist as soon as the carrier is signed, but the client stops polling the moment it sees
      // `carrier` and shows it as sent. Reporting one before it is broadcast hands back a txid that may
      // never exist and, worse, stops the wallet funding the spend itself. Report what is on the wire.
      id: p.id, state: p.state, reason: p.reason || null,
      carrier: p.carrier && REVEAL_OUT.has(p.carrier.state) ? p.carrier.revealTxid || null : null,
      commit: p.carrier && COMMIT_OUT.has(p.carrier.state) ? p.carrier.commitTxid || null : null,
      ...(p.foreignTxid ? { foreignTxid: p.foreignTxid, feeViaForeign: p.feeViaForeign ?? null } : {}),
    };
  }

  // Still valid for the next two blocks: anchor inside the window, nullifiers free, root unchanged.
  function stillValid(p, own) {
    if (p.hAnchor < chainRef() + 2 - ANCHOR_WINDOW) return 'h_anchor expired';
    if (pool.rootAt(p.hAnchor) !== p.root) return 'root no longer retained';
    if (p.nullifiers.some((n) => pool.isSpent(n))) return 'nullifier spent';
    return null;
  }

  // Outputs keep every signed exit_vout in place. A slot without a live exit pays the relayer; trailing
  // unused slots are trimmed, which moves no live exit. The bind's value returns to the relayer after them.
  function layout(slots, live) {
    const liveIds = new Set(live.map((p) => p.id));
    const outs = [];
    for (let v = 0; v < slots.length; v++) {
      const sl = slots[v];
      const on = !!(sl && sl.payloadId && liveIds.has(sl.payloadId));
      outs.push({ value: exitSats, script: on ? sl.spk : changeSpk, live: on });
    }
    while (outs.length && !outs[outs.length - 1].live) outs.pop();
    return outs.map(({ value, script }) => ({ value, script }));
  }

  async function currentRate() {
    let rate = Number(await chain.feeRate());
    if (!Number.isFinite(rate) || rate <= 0) rate = 1;
    return Math.min(rate, maxFeeRate);
  }

  // The aggregate for a carrier's live spends, proved once per live set and kept on the carrier; null when
  // aggregation is off, the set is too small, a spend lacks its publics, or proving or the local check fails.
  async function aggregateLive(c, live) {
    if (!aggregator || live.length < aggMin || live.length > 255 || typeof verifier?.verifyAggregate !== 'function') return null;
    if (live.some((p) => !Array.isArray(p.publics))) return null;
    const ids = live.map((p) => p.id).join(',');
    if (c.agg && c.agg.ids === ids) return c.agg;
    if (c.aggFailed === ids) return null;
    try {
      const r = await aggregator({ spends: live.map((p) => ({ proof: strip(bp.parseSpend(p.payload, { full: true }).proof), publics: p.publics })) });
      const wrap = r.wrap === 'plonk' ? AGG_WRAP_PLONK : r.wrap === 'groth16' ? AGG_WRAP_GROTH16 : null;
      if (!wrap) throw new Error(`unknown wrap ${r.wrap}`);
      const proof = hexToBytes(strip(r.proof));
      const statement = aggregateStatement(verifier.vkHash, live.map((p) => p.publics));
      if ((await verifier.verifyAggregate({ wrap, proof, statement })) !== true) throw new Error('aggregate does not verify locally');
      c.agg = { ids, wrap: r.wrap, n: live.length, envelope: bytesToHex(encodeAggregate({ wrap, n: live.length, proof })), bytes: proof.length };
      log(`carrier ${c.id}: ${live.length} spends aggregated (${r.wrap}, ${proof.length} B)`);
      save(c);
      return c.agg;
    } catch (e) {
      c.aggFailed = ids;
      log(`carrier ${c.id}: aggregation failed, posting individual proofs: ${e?.message || e}`);
      return null;
    }
  }

  // Commit: relayer UTXOs → one P2TR envelope output per payload (+ change). Reveal: those outputs as
  // vin[0..k-1], each a script-path spend of its Tacit envelope leaf, then the bind as vin[k], paying the
  // fixed layout and the bind's value back to the relayer. The commit funds the whole reveal fee.
  // `force` inputs are always spent (a replacement conflicts with every input of the one it replaces);
  // `replaces` is the fee of the replaced commit + reveal, which the new commit exceeds by 1 sat/vB.
  async function buildCarrier(live, outputs, { bind, rate = null, force = null, replaces = 0, agg = null } = {}) {
    if (!bind) throw new Error('carrier has no bind');
    const slotSum = outputs.reduce((a, o) => a + o.value, 0);
    outputs = [...outputs, { value: bind.value, script: changeSpk }];
    // Aggregated: each spend proofless (body ‖ proof_len 0), then the T_BTC_AGG envelope after them.
    const bodies = agg
      ? [...live.map((p) => concatBytes(bp.parseSpend(p.payload, { full: true }).body, Uint8Array.of(0, 0))), hexToBytes(strip(agg.envelope))]
      : live.map((p) => p.payload);
    const envs = bodies.map((payload) => {
      const script = prims.encodeEnvelopeScript(envKey, payload);
      const leaf = prims.tapLeafHash(script);
      const { Q_xonly, parity } = prims.tweakedOutputKey(prims.TAP_NUMS, leaf);
      return { script, leaf, spk: prims.p2trScript(Q_xonly), cb: prims.controlBlock(prims.TAP_NUMS, parity) };
    });
    if (rate == null) rate = await currentRate();

    const base = 4 + 1 + 41 * envs.length + P2WPKH_IN_BASE + compact(outputs.length).length + outputs.reduce((a, o) => a + 8 + compact(o.script.length).length + o.script.length, 0) + 4;
    const wit = 2 + envs.reduce((a, e) => a + 1 + 65 + compact(e.script.length).length + e.script.length + 1 + e.cb.length, 0) + P2WPKH_IN_WIT;
    const revealVb = Math.ceil((base * 4 + wit) / 4) + 2;
    const revealFee = Math.ceil(revealVb * rate);
    const envVals = envs.map((_, i) => (i === 0 ? 0 : ENVELOPE_DUST));
    envVals[0] = Math.max(ENVELOPE_DUST, slotSum + revealFee - ENVELOPE_DUST * (envs.length - 1));
    const commitNeed = envVals.reduce((a, v) => a + v, 0);

    const forced = force || [];
    const forcedKeys = new Set(forced.map((u) => `${u.txid}:${u.vout}`));
    const utxos = (await chain.utxos(fundAddress))
      .filter((u) => u.value >= prims.DUST && !reservedUtxos.has(`${u.txid}:${u.vout}`) && !forcedKeys.has(`${u.txid}:${u.vout}`))
      .sort((a, b) => b.value - a.value);
    const picked = [...forced];
    let total = forced.reduce((a, u) => a + u.value, 0);
    const commitVb = (n) => prims.estCommitVb(n) + 43 * (envs.length - 1);
    const feeAt = (n) => Math.max(Math.ceil(commitVb(n) * rate), replaces ? replaces + commitVb(n) : 0);
    let commitFee = picked.length ? feeAt(picked.length) : 0;
    for (const u of utxos) {
      if (picked.length && total >= commitNeed + commitFee) break;
      picked.push(u); total += u.value;
      commitFee = feeAt(picked.length);
    }
    if (!picked.length || total < commitNeed + commitFee) throw new RelayError(503, `relayer funding short: need ${commitNeed + commitFee} sats`);
    // Measure what a lone carrier costs, so the next quote is priced off this network's real numbers
    // rather than a constant someone has to remember to update. Only a single-payload carrier is
    // comparable to what quotedFee prices, so only that one is recorded.
    if (envs.length === 1) observedSoloVb = revealVb + commitVb(picked.length);
    const change = total - commitNeed - commitFee;
    // Split the change back into working coins where it is worth doing. Each extra output costs 31 vB, paid
    // out of the change itself, so no further input is needed and the inputs already chosen still cover the
    // transaction. A split only happens when every piece would come out at a useful size — otherwise this
    // would trade one coin it can use for several it cannot.
    const changeOutputs = planChangeOutputs({
      change, rate, dust: prims.DUST, targetCoins, targetCoinSats, maxChangeSplit,
      survive: utxos.length - (picked.length - forced.length),
    }).map((value) => ({ value, script: changeSpk }));
    const commitTx = {
      version: 2, locktime: 0,
      inputs: picked.map((u) => ({ txid: u.txid, vout: u.vout, sequence: 0xfffffffd, witness: [] })),
      outputs: [...envs.map((e, i) => ({ value: envVals[i], script: e.spk })), ...changeOutputs],
    };
    prims.signCommitInputs(commitTx, picked, changeSpk);
    const commitTxid = prims.txid(commitTx);

    const revealTx = {
      version: 2, locktime: 0,
      inputs: [
        ...envs.map((_, i) => ({ txid: commitTxid, vout: i, sequence: 0xfffffffd, witness: [] })),
        { txid: bind.txid, vout: bind.vout, sequence: 0xfffffffd, witness: [] },
      ],
      outputs,
    };
    const prevouts = [...envs.map((e, i) => ({ value: envVals[i], script: e.spk })), { value: bind.value, script: changeSpk }];
    envs.forEach((e, i) => {
      const sig = bp.schnorrSign(tapScriptSighash(revealTx, i, prevouts, e.leaf), btcPriv);
      revealTx.inputs[i].witness = [sig, e.script, e.cb];
    });
    revealTx.inputs[envs.length].witness = prims.signP2wpkhInput(revealTx, envs.length, bind.value);
    return {
      commitTxid, revealTxid: prims.txid(revealTx), rate, outputs,
      picked: picked.map((u) => ({ txid: u.txid, vout: u.vout, value: u.value, ...(u.scriptpubkey ? { scriptpubkey: u.scriptpubkey } : {}) })),
      commitHex: bytesToHex(prims.serializeTx(commitTx)), revealHex: bytesToHex(prims.serializeTx(revealTx)),
      revealFee: (commitNeed - slotSum), commitFee,
    };
  }

  function adopt(c, built, live, outputs = built.outputs) {
    if (c.revealTxid && c.revealTxid !== built.revealTxid) (c.replaced ||= []).push(c.revealTxid);
    for (const k of c.utxos || []) reservedUtxos.delete(k);
    Object.assign(c, {
      commitTxid: built.commitTxid, revealTxid: built.revealTxid, commitHex: built.commitHex, revealHex: built.revealHex,
      outputs, live: live.map((p) => p.id), picked: built.picked, utxos: built.picked.map((u) => `${u.txid}:${u.vout}`),
      rate: built.rate, commitFee: built.commitFee, revealFee: built.revealFee, state: 'signed', failures: 0, needsReplace: false,
    });
    for (const k of c.utxos) reservedUtxos.add(k);
    for (const p of live) p.carrier = c;
  }

  // Broadcast; an error is ambiguous until the tx status says otherwise. `absent` marks a provable miss.
  async function pushTx(hex, txid) {
    try { await chain.broadcast(hex); return; } catch (e) {
      const st = await chain.txStatus(txid).catch(() => undefined);
      if (st) return;
      e.absent = st === null;
      throw e;
    }
  }
  async function inputsUnspent(c) {
    if (typeof chain.outspend !== 'function') return false;
    for (const u of c.picked || []) {
      const r = await chain.outspend(u.txid, u.vout).catch(() => null);
      if (!r || r.spent !== false) return false;
    }
    return true;
  }

  // Moves a signed carrier forward with its stored bytes. A commit is rebuilt (on the same inputs) only
  // after an identical rebroadcast failed, the commit is absent, and its inputs are unspent.
  async function advance(c) {
    if (c.state === 'signed') {
      try { await pushTx(c.commitHex, c.commitTxid); } catch (e) {
        c.failures = (c.failures || 0) + 1;
        c.lastError = String(e?.message || e);
        if (e.absent && c.failures >= 2 && (await inputsUnspent(c))) c.state = 'building';
        save(c);
        throw e;
      }
      c.state = 'committed';
      c.failures = 0;
      save(c);
    }
    if (c.state === 'committed') {
      await pushTx(c.revealHex, c.revealTxid);
      c.state = 'broadcast';
      c.broadcastAt = now();
      const live = c.live.map((id) => payloads.get(id)).filter(Boolean);
      for (const p of live) if (p.state === 'carried' || p.state === 'broadcast') { p.state = 'broadcast'; p.carrier = c; }
      save(c, ...live);
      log(`carrier ${c.revealTxid}: ${c.live.length} spend(s), ${c.outputs.length} output(s)`);
    }
    if (c.state === 'cancelling') {
      await pushTx(c.cancelHex, c.cancelTxid);
      c.state = 'cancelled';
      releaseBind(c.bind);
      save(c);
      log(`carrier ${c.id}: commit returned to the relayer by ${c.cancelTxid}`);
    }
  }

  async function attempt(c) {
    const own = ownTxids();
    for (const p of c.payloads) {
      if (p.state !== 'carried') continue;
      const why = stillValid(p, own);
      if (why) release(p, 'dropped', why);
    }
    const live = c.payloads.filter((p) => p.state === 'carried');
    if (!live.length) { c.state = 'empty'; releaseBind(c.bind); save(c); return c; }
    const agg = await aggregateLive(c, live);
    const built = await buildCarrier(live, layout(c.slots, live), { bind: c.bind, agg, ...(c.picked?.length ? { force: c.picked } : {}) });
    adopt(c, built, live);
    save(c, ...live);
    await advance(c);
    return c;
  }

  // Replaces the unconfirmed commit (and so the reveal) with one carrying `live` at `rate`.
  async function replace(c, live, rate) {
    const agg = c.agg && c.agg.ids === live.map((p) => p.id).join(',') ? c.agg : null;
    const built = await buildCarrier(live, layout(c.slots, live), { bind: c.bind, rate, force: c.picked, replaces: (c.commitFee || 0) + (c.revealFee || 0), agg });
    adopt(c, built, live);
    // Only replacements of a broadcast carrier count toward maxReplacements; rebuilds after failed broadcasts do not.
    c.bumps = (c.bumps || 0) + 1;
    save(c, ...live);
    log(`carrier ${c.id}: replaced at ${rate} sat/vB`);
    await advance(c);
  }

  // Spends the commit's inputs back to the relayer, which drops the reveal.
  async function cancel(c, rest, reason) {
    const picked = c.picked || [];
    const total = picked.reduce((a, u) => a + u.value, 0);
    const vb = 11 + P2WPKH_IN_VB * picked.length + P2WPKH_OUT_VB;
    const fee = Math.max(Math.ceil(vb * (await currentRate())), (c.commitFee || 0) + (c.revealFee || 0) + vb);
    if (!picked.length || total - fee < prims.DUST) throw new Error('commit inputs cannot fund a replacement');
    const tx = {
      version: 2, locktime: 0,
      inputs: picked.map((u) => ({ txid: u.txid, vout: u.vout, sequence: 0xfffffffd, witness: [] })),
      outputs: [{ value: total - fee, script: changeSpk }],
    };
    prims.signCommitInputs(tx, picked, changeSpk);
    c.cancelHex = bytesToHex(prims.serializeTx(tx));
    c.cancelTxid = prims.txid(tx);
    c.state = 'cancelling';
    c.needsReplace = false;
    save(c);
    for (const p of rest) release(p, 'dropped', reason);
    await advance(c);
  }

  // Unconfirmed carrier: payloads whose nullifier another tx spent leave it; a carrier whose earliest anchor
  // is close to expiry is fee-bumped up to maxFeeRate, then returned to the relayer.
  async function watch(c, st) {
    const own = ownTxids();
    const live = c.live.map((id) => payloads.get(id)).filter((p) => p && p.state === 'broadcast');
    let changed = false;
    for (const p of live) {
      if (pool.spentBy && p.nullifiers.every((n) => own.has(pool.spentBy(n)))) { release(p, 'confirmed', 'carried by an earlier version of the carrier'); continue; }
      let f = null;
      for (const nf of p.nullifiers) if ((f = spentElsewhere(nf, own))) break;
      if (!f) continue;
      p.foreignTxid = f.txid;
      p.feeViaForeign = f.body == null ? null : f.body === p.bodyHash;
      release(p, 'replayed-elsewhere', `nullifier spent by ${f.txid}`);
      log(`payload ${p.id}: nullifier spent by ${f.txid}${p.feeViaForeign ? ' (same body, fee output included)' : ''}`);
      changed = true;
    }
    if (changed) c.needsReplace = true;
    changed = !!c.needsReplace;
    const rest = live.filter((p) => p.state === 'broadcast');
    if (!changed && !rest.length) {
      for (const k of c.utxos) reservedUtxos.delete(k);
      releaseBind(c.bind);
      c.state = 'confirmed';
      save(c);
      return;
    }
    const ref = chainRef();
    const left = rest.length ? Math.min(...rest.map((p) => p.hAnchor)) + ANCHOR_WINDOW - ref : Infinity;
    const expiring = left <= bumpWithin && c.bumpedAt !== ref;
    if (changed || expiring || left <= 0) {
      const cst = await chain.txStatus(c.commitTxid).catch(() => undefined);
      if (cst === undefined) return;
      if (cst && cst.confirmed) {
        if (changed) { c.needsReplace = false; save(c); }
        return;
      }
      if (!rest.length) return cancel(c, rest, 'carrier emptied');
      const capped = (c.bumps || 0) >= maxReplacements;
      if (left <= 0 || (expiring && (c.rate >= maxFeeRate || capped))) return cancel(c, rest, 'h_anchor expiring before confirmation');
      if (capped) {
        if (changed) { c.needsReplace = false; save(c); log(`carrier ${c.id}: replacement limit reached, kept as broadcast`); }
        return;
      }
      let rate = Math.max(c.rate || 1, await currentRate());
      if (expiring) { rate = Math.min(maxFeeRate, Math.max(Math.ceil((c.rate || 1) * 1.25), (c.rate || 1) + 1, rate)); c.bumpedAt = ref; }
      return replace(c, rest, rate);
    }
    if (!st) {
      if (now() - c.broadcastAt > dropAfterMs) {
        for (const p of rest) release(p, 'dropped', 'carrier not confirmed');
        for (const k of c.utxos) reservedUtxos.delete(k);
        releaseBind(c.bind);
        c.state = 'dropped';
        save(c);
      } else {
        await chain.broadcast(c.commitHex).catch(() => {});   // usually already confirmed or held
        await chain.broadcast(c.revealHex);                   // a refusal is recorded and logged by tick
      }
    }
  }

  function finalize(c, st) {
    const tip = pool.tip();
    if (tip == null || tip < st.block_height) return;
    const own = ownTxids();
    for (const id of c.live) {
      const p = payloads.get(id);
      if (!p || p.state !== 'broadcast') continue;
      const by = p.nullifiers.map((n) => (pool.spentBy ? pool.spentBy(n) : pool.isSpent(n) ? c.revealTxid : null));
      if (by.every((t) => t === c.revealTxid)) release(p, 'confirmed');
      else {
        const other = by.find((t) => t && !own.has(t));
        if (other) { p.foreignTxid = other; p.feeViaForeign = null; release(p, 'replayed-elsewhere', `nullifier spent by ${other}`); }
        else release(p, 'rejected', 'not accepted by replay');
      }
    }
    for (const k of c.utxos) reservedUtxos.delete(k);
    releaseBind(c.bind);
    c.state = 'confirmed';
    c.height = st.block_height;
    save(c);
  }

  // Closes a batch (the open one by default) and carries its payloads.
  async function flush(target = null) {
    const b = target || batch || draining[0] || null;
    if (!b || b.closed) return null;
    b.closed = true;
    if (batch === b) batch = null;
    const i = draining.indexOf(b); if (i >= 0) draining.splice(i, 1);
    const held = b.payloads.filter((p) => p.state === 'held');
    if (!held.length) { releaseBind(b.bind); return null; }
    const c = { id: b.id, slots: b.slots, payloads: held, bind: b.bind, state: 'building', createdAt: now() };
    for (const p of held) { p.state = 'carried'; p.carrier = c; }
    carriers.push(c);
    save(c, ...held);
    try { await attempt(c); } catch (e) { c.lastError = String(e?.message || e); log(`carrier ${c.id} not broadcast: ${c.lastError}`); }
    return c;
  }

  function pruneMemory() {
    const cut = now() - retainMs;
    for (let i = carriers.length - 1; i >= 0; i--) {
      const c = carriers[i];
      if (CARRIER_DONE.has(c.state) && (c.broadcastAt ?? c.createdAt) < cut && c.payloads.every((p) => TERMINAL.has(p.state))) carriers.splice(i, 1);
    }
    for (const [id, p] of payloads) if (TERMINAL.has(p.state) && (p.updatedAt ?? p.receivedAt) < cut) payloads.delete(id);
    if (persist?.prune && now() - lastDbPrune > 3600_000) { lastDbPrune = now(); persist.prune(cut); }
  }
  let lastDbPrune = 0;

  // Tracks carriers: retries unbroadcast ones with their stored bytes, replaces or cancels ones that can no
  // longer confirm as built, finalizes confirmed ones once the replay has passed them.
  async function tick() {
    // A batch past closesAt stops quoting; it is carried once no unexpired quote for its bind is outstanding.
    if (batch && !batch.closed && now() >= batch.closesAt) drain(batch);
    pruneQuotes();
    for (const b of [...draining]) if (!outstanding(b)) await flush(b);
    for (const c of carriers) {
      try {
        // A carrier that never reaches the chain had no give-up of its own. `dropAfterMs` is measured from
        // broadcastAt, so it never applied to these states, and `attempt`/`advance` were retried every tick
        // forever while the bind stayed reserved. On a wallet with few coins that is terminal rather than
        // slow: each stuck carrier holds one coin, and once none is free every quote is refused — and the
        // resume path re-reserves those binds, so restarting does not clear it either. Nothing is on chain
        // in these two states, so the payloads go back to their owners and the coins go back to the pool.
        if ((c.state === 'building' || c.state === 'signed') && now() - c.createdAt > buildGiveUpMs) {
          const why = c.lastError ? `carrier never broadcast: ${c.lastError}` : 'carrier never broadcast';
          for (const p of c.payloads) if (p.state === 'carried') release(p, 'dropped', why);
          for (const k of c.utxos || []) reservedUtxos.delete(k);
          releaseBind(c.bind);
          c.state = 'dropped';
          save(c);
          log(`carrier ${c.id} gave up unbroadcast after ${Math.round((now() - c.createdAt) / 1000)}s — bind and coins released`);
          continue;
        }
        if (c.state === 'building') await attempt(c);
        else if (c.state === 'signed' || c.state === 'committed' || c.state === 'cancelling') await advance(c);
        else if (c.state === 'broadcast') {
          const st = await chain.txStatus(c.revealTxid).catch(() => undefined);
          if (st && st.confirmed) finalize(c, st);
          else await watch(c, st);
        }
      } catch (e) {
        const m = String(e?.message || e);
        if (m !== c.lastError) log(`carrier ${c.id} (${c.state}): ${m}`);
        c.lastError = m;
      }
    }
    pruneMemory();
  }

  // ── resume ──
  if (persist) {
    const { payloads: pr = [], carriers: cr = [] } = persist.load() || {};
    for (const r of pr) {
      if (r.state === 'verifying') continue;
      const p = {
        id: r.id, state: r.state, reason: r.reason || undefined, nullifiers: r.nullifiers, payload: hexToBytes(r.payload),
        hAnchor: r.hAnchor, root: r.root, asset: r.asset, bodyHash: r.bodyHash, fee: BigInt(r.fee), feeLeaf: r.feeLeaf,
        slot: r.slot ? { vout: r.slot.vout, spk: hexToBytes(r.slot.spk), payloadId: r.id } : null, bind: r.bind || null,
        quoteId: r.quoteId, receivedAt: r.receivedAt, updatedAt: r.updatedAt, foreignTxid: r.foreignTxid || undefined,
        feeViaForeign: r.feeViaForeign, publics: r.publics || null, _batchId: r.batchId,
      };
      payloads.set(p.id, p);
      if (!TERMINAL.has(p.state)) for (const nf of p.nullifiers) holds.set(nf, p.id);
    }
    for (const r of cr) {
      const slots = [];
      for (const sl of r.slots) slots[sl.vout] = { vout: sl.vout, spk: hexToBytes(sl.spk), payloadId: sl.payloadId };
      const c = {
        ...r, slots, payloads: r.payloadIds.map((id) => payloads.get(id)).filter(Boolean),
        outputs: r.outputs.map((o) => ({ value: o.value, script: hexToBytes(o.script) })),
      };
      delete c.payloadIds;
      for (const k of ['commitHex', 'revealHex', 'commitTxid', 'revealTxid', 'cancelHex', 'cancelTxid', 'lastError']) if (c[k] == null) delete c[k];
      for (const p of c.payloads) p.carrier = c;
      carriers.push(c);
      if (!CARRIER_DONE.has(c.state)) { for (const k of c.utxos) reservedUtxos.add(k); if (c.bind) reservedUtxos.add(opKey(c.bind)); }
    }
    // Held payloads regroup by bind into draining batches, carried on the next tick.
    const held = [...payloads.values()].filter((p) => p.state === 'held');
    const groups = new Map();
    for (const p of held) {
      if (!p.bind || p.bind.value == null) { release(p, 'dropped', 'no bind on resume'); continue; }
      const k = opKey(p.bind);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(p);
    }
    for (const [k, ps] of groups) {
      const b = { id: ps[0]._batchId || newId(), openedAt: now(), closesAt: now(), slots: [], payloads: [], closed: false, draining: true, bind: { ...ps[0].bind } };
      reservedUtxos.add(k);
      for (const p of ps) {
        if (p.slot) { if (b.slots[p.slot.vout]) { release(p, 'dropped', 'slot conflict on resume'); continue; } b.slots[p.slot.vout] = p.slot; }
        p.batch = b;
        b.payloads.push(p);
      }
      draining.push(b);
    }
    for (const p of payloads.values()) delete p._batchId;
    if (pr.length || cr.length) log(`resumed ${held.length} held payload(s), ${carriers.filter((c) => !CARRIER_DONE.has(c.state)).length} open carrier(s)`);
  }

  // ── HTTP ──
  const PREFIX = '/btc-pool/relay';
  function readBody(req) {
    return new Promise((resolve, reject) => {
      let n = 0; const chunks = [];
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY_BYTES * 2 + 1024) { reject(new RelayError(413, 'body too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(bad('body must be JSON')); } });
      req.on('error', reject);
    });
  }
  let limiter = () => true;
  const setRateLimit = (opts) => { limiter = makeRateLimiter({ now, ...opts }); };
  if (rateLimit) setRateLimit(rateLimit);
  async function handle(req, res) {
    const url = parseUrl(req);
    if (!url) return false;                      // no URL: not this handler's, and the next one answers it
    const p = url.pathname.replace(/\/$/, '');
    if (!p.startsWith(PREFIX)) return false;
    const send = (code, body, retryAfter) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', ...(code === 429 ? { 'Retry-After': String(retryAfter || 10) } : {}) });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' });
      res.end();
      return true;
    }
    try {
      let m;
      const client = clientKey(req);
      const limited = (route) => { if (!limiter(`${route} ${client}`)) throw new RelayError(429, 'rate limited: too many requests from this address, wait and ask again (a batch should be paced)', null, limiter.retryAfter(`${route} ${client}`)); };
      if (p === `${PREFIX}/info` && req.method === 'GET') send(200, await info());
      else if (p === `${PREFIX}/quote` && req.method === 'POST') { limited('quote'); send(200, await quote(await readBody(req), client)); }
      else if (p === `${PREFIX}/submit` && req.method === 'POST') { limited('submit'); send(200, await submit(await readBody(req), client)); }
      else if ((m = p.match(/^\/btc-pool\/relay\/status\/([0-9a-f]{32})$/)) && req.method === 'GET') {
        const s = status(m[1]);
        send(s ? 200 : 404, s || { error: 'unknown payload' });
      } else send(404, { error: 'not found' });
    } catch (e) {
      send(e instanceof RelayError ? e.status : 500, e instanceof RelayError ? { error: e.message, ...(e.extra || {}) } : { error: 'internal error' }, e instanceof RelayError ? e.retryAfter : 0);
      if (!(e instanceof RelayError)) log(`relay handler error: ${e?.message || e}`);
    }
    return true;
  }
  const wrap = (next) => async (req, res) => { if (!(await handle(req, res))) next(req, res); };

  let timer = null;
  const start = (intervalMs = 5000) => {
    if (timer) return;
    let busy = false;
    timer = setInterval(async () => { if (busy) return; busy = true; try { await tick(); } finally { busy = false; } }, intervalMs);
    timer.unref?.();
  };
  const stop = () => { if (timer) clearInterval(timer); timer = null; };

  return {
    info, quote, submit, status, flush, tick, handle, wrap, start, stop, setRateLimit,
    address: wallet.addressString, fundAddress,
    _state: { payloads, holds, carriers, quotes, reservedUtxos, draining, get batch() { return batch; }, verifyActive: () => verifySlot.active() },
  };
}

// ── env ──
// The optional third field of BTC_POOL_RELAYER_FEES: the asset's smallest units per satoshi, which turns
// a measured carrier cost into a fee in that asset. Absent for an asset ⇒ its configured fee is flat, the
// behaviour before this existed. cBTC needs 1: at eight decimals one unit already is one satoshi.
export function parseFeeUnitsPerSat(s) {
  const m = new Map();
  if (!s) return m;
  const t = String(s).trim();
  if (t.startsWith('{')) return m; // object form carries a fee only
  for (const x of t.split(',').map((y) => y.trim()).filter(Boolean)) {
    const [a, , r] = x.split(':');
    if (r == null || String(r).trim() === '') continue;
    if (!/^\d+$/.test(String(r).trim())) throw new Error(`BTC_POOL_RELAYER_FEES: bad units-per-sat for ${a}`);
    const v = BigInt(String(r).trim());
    if (v > 0n) m.set(strip(String(a).trim()), v);
  }
  return m;
}

export function parseFees(s) {
  if (!s) return new Map();
  const t = String(s).trim();
  const entries = t.startsWith('{') ? Object.entries(JSON.parse(t)) : t.split(',').map((x) => x.trim()).filter(Boolean).map((x) => x.split(':'));
  const m = new Map();
  for (const [a, f] of entries) {
    if (!/^(0x)?[0-9a-fA-F]{64}$/.test(String(a).trim())) throw new Error(`BTC_POOL_RELAYER_FEES: bad asset ${a}`);
    if (!/^\d+$/.test(String(f).trim())) throw new Error(`BTC_POOL_RELAYER_FEES: bad fee for ${a}`);
    m.set(strip(String(a).trim()), BigInt(String(f).trim()));
  }
  return m;
}

export function makeEsploraRelayChain(bases, { fetchImpl = fetch, feeTarget = '3', timeoutMs = 20000, fallbackBroadcast = null } = {}) {
  const list = (Array.isArray(bases) ? bases : String(bases).split(',')).map((b) => b.trim().replace(/\/$/, '')).filter(Boolean);
  async function req(path, init, won = null) {
    let last;
    for (const b of list) {
      try {
        const r = await fetchImpl(b + path, { ...init, signal: AbortSignal.timeout(timeoutMs) });
        const text = (await r.text()).trim();
        if (r.ok) { if (won) won.base = b; return text; }
        last = Object.assign(new Error(`${path} -> ${r.status} ${text.slice(0, 200)}`), { status: r.status });
        // A 400 on a broadcast used to end the loop, on the reading that the transaction is simply invalid.
        // Often it is instead the node's own policy talking — its minimum relay fee, a standardness rule,
        // its mempool already full — and those differ between nodes, so one strict base was deciding the
        // broadcast for all of them. Ask the rest; an invalid transaction just collects the same answer.
      } catch (e) { last = e; }
    }
    throw last;
  }
  return {
    utxos: async (addr) => JSON.parse(await req(`/address/${addr}/utxo`)),
    // The bases disagree, and not slightly: 1.07, 1.08, 1.13 and 2.29 sat/vB for the same target at the
    // same moment. Taking whichever answered first made the carrier's price depend on which host was
    // quickest that second, and let one outlier set it for everybody. Ask them all and take the middle
    // one — a single base cannot move a median, and a base that is down simply does not vote.
    feeRate: async () => {
      const seen = (await Promise.all(list.map(async (b) => {
        try {
          const r = await fetchImpl(b + '/fee-estimates', { signal: AbortSignal.timeout(timeoutMs) });
          if (!r.ok) return null;
          const f = JSON.parse((await r.text()).trim());
          const v = Number(f[feeTarget] ?? f['6']);
          return Number.isFinite(v) && v > 0 ? v : null;
        } catch { return null; }
      }))).filter((v) => v != null).sort((a, b) => a - b);
      if (!seen.length) throw new Error('/fee-estimates: no base answered');
      return seen.length % 2 ? seen[(seen.length - 1) / 2] : (seen[seen.length / 2 - 1] + seen[seen.length / 2]) / 2;
    },
    broadcast: async (hex) => {
      const init = { method: 'POST', body: hex, headers: { 'Content-Type': 'text/plain' } };
      const won = {};
      let out;
      try { out = await req('/tx', init, won); }
      catch (e) {
        if (!fallbackBroadcast) throw e;
        // Every esplora refused. They share a view and frequently a policy, so another of them is not a
        // second opinion — a node of our own is, and it is the only path here that does not end at esplora.
        try { return await fallbackBroadcast(hex); }
        catch (e2) { throw Object.assign(new Error(`${e.message}; own node: ${e2.message}`), { status: e.status }); }
      }
      // A mirror can answer 200 and then lose the transaction before it has spread (the API's own broadcast records a
      // mainnet reveal that did), and asking only the first that accepts leaves the carrier with that one. The same bytes
      // go to every other base, unawaited and unheard: an identical transaction sent twice is harmless.
      for (const b of list) if (b !== won.base) fetchImpl(b + '/tx', { ...init, signal: AbortSignal.timeout(timeoutMs) }).catch(() => {});
      return out;
    },
    // `/tx/:txid/status` answers 200 {"confirmed":false} for a txid no node has ever seen, so that alone cannot tell a
    // transaction in the mempool from one that was never sent. A refused broadcast read as sent (pushTx) and a carrier
    // missing from the chain was never rebroadcast (watch). The transaction itself settles it: null when no base has it.
    txStatus: async (txid) => {
      let st;
      try { st = JSON.parse(await req(`/tx/${txid}/status`)); } catch (e) { if (e.status === 404) return null; throw e; }
      if (st?.confirmed) return st;
      try { await req(`/tx/${txid}`); } catch (e) { if (e.status === 404) return null; throw e; }
      return st;
    },
    outspend: async (txid, vout) => JSON.parse(await req(`/tx/${txid}/outspend/${vout}`)),
  };
}

// Aggregator over the btc-pool-agg host: `cmd prove` with the spends on stdin, the wrapped proof on stdout.
export function makeCommandAggregator({ cmd, wrap = 'plonk', timeoutMs = 1_800_000, env = process.env, log = () => {} }) {
  return ({ spends }) => new Promise((resolve, reject) => {
    const child = spawn(cmd, ['prove'], { env: { ...env, PROVE_MODE: 'network', AGG_WRAP: wrap }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('aggregation timed out')); }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; if (err.length > 65536) err = err.slice(-32768); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`aggregator exited ${code}: ${err.trim().split('\n').pop() || ''}`));
      try {
        const j = JSON.parse(out.trim().split('\n').pop());
        log(`aggregate: ${j.n} spends, ${j.wrap} ${j.proof_bytes} B, request ${j.request}, gas ${j.gas_used ?? j.gas}`);
        resolve({ wrap: j.wrap, proof: j.proof, meta: j });
      } catch (e) { reject(new Error(`aggregator output: ${e.message}`)); }
    });
    child.stdin.end(JSON.stringify({ spends }));
  });
}

// Returns null when the relayer keys are not configured. Removes the key variables from env.
export function startBtcPoolRelayerFromEnv({ ix, store = null, verifier, network, esploraBases, log = console.log, env = process.env }) {
  const kHex = env.BTC_POOL_RELAYER_BTC_KEY, sHex = env.BTC_POOL_RELAYER_POOL_SEED;
  delete env.BTC_POOL_RELAYER_BTC_KEY;
  delete env.BTC_POOL_RELAYER_POOL_SEED;
  if (!kHex || !sHex) return null;
  if (!/^(0x)?[0-9a-fA-F]{64}$/.test(kHex) || !/^(0x)?[0-9a-fA-F]{64}$/.test(sHex)) throw new Error('relayer keys must be 32-byte hex');
  if (network === 'mainnet' && env.BTC_POOL_RELAYER_ENABLE_MAINNET !== '1') throw new Error('relayer on mainnet requires BTC_POOL_RELAYER_ENABLE_MAINNET=1');
  const bases = String(esploraBases).split(',').map((s) => s.trim()).filter(Boolean);
  const num = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);

  // Mempool source: esplora (default on signet), bitcoind (default on mainnet), or off.
  let source = env.BTC_POOL_RELAYER_MEMPOOL || (env.BTC_POOL_RELAYER_MEMPOOL_WATCH === '0' ? 'off' : network === 'mainnet' ? 'bitcoind' : 'esplora');
  let mempool = null;
  let bitcoind = null;
  const ownNode = () => makeBitcoindRpc({ url: env.BTC_POOL_BITCOIND_URL, user: env.BTC_POOL_BITCOIND_USER ?? null, pass: env.BTC_POOL_BITCOIND_PASS ?? null });
  if (source === 'bitcoind') {
    if (!env.BTC_POOL_BITCOIND_URL) throw new Error('BTC_POOL_RELAYER_MEMPOOL=bitcoind requires BTC_POOL_BITCOIND_URL');
    bitcoind = ownNode();
    mempool = makeBitcoindMempool({ rpc: bitcoind, maxFetchPerRefresh: num('BTC_POOL_RELAYER_MEMPOOL_FETCH', 5000), log });
  } else if (source === 'esplora') {
    mempool = makeMempoolWatch({ bases, maxTxids: num('BTC_POOL_RELAYER_MEMPOOL_MAX_TXIDS', 20_000), maxFetchPerRefresh: num('BTC_POOL_RELAYER_MEMPOOL_FETCH', 200), log });
  } else if (source !== 'off') throw new Error('BTC_POOL_RELAYER_MEMPOOL must be esplora, bitcoind or off');

  ix.trackAhead = spendsOfTx;
  // Optional aggregation: BTC_POOL_RELAYER_AGG_CMD is the btc-pool-agg host binary (contracts/sp1/confidential/
  // btc-pool-agg/host), run with PROVE_MODE=network; it needs NETWORK_PRIVATE_KEY in its environment.
  let aggregator = null;
  if (env.BTC_POOL_RELAYER_AGG_CMD) {
    aggregator = makeCommandAggregator({ cmd: env.BTC_POOL_RELAYER_AGG_CMD, wrap: env.BTC_POOL_RELAYER_AGG_WRAP || 'plonk', timeoutMs: num('BTC_POOL_RELAYER_AGG_TIMEOUT_SECS', 1800) * 1000, env, log });
  }
  const r = createRelayer({
    network,
    btcKey: hexToBytes(strip(kHex)),
    poolSeed: hexToBytes(strip(sHex)),
    fees: parseFees(env.BTC_POOL_RELAYER_FEES),
    feeUnitsPerSat: parseFeeUnitsPerSat(env.BTC_POOL_RELAYER_FEES),
    feeMarginPct: num('BTC_POOL_RELAYER_FEE_MARGIN_PCT', 135),
    pool: poolViewFromIndexer(ix),
    verifier,
    // Our own node is also the only broadcast path that does not go through esplora, so it is wired up
    // whenever its URL is set — not only when it happens to be the mempool source too.
    chain: makeEsploraRelayChain(bases, {
      feeTarget: env.BTC_POOL_RELAYER_FEE_TARGET || '3',
      fallbackBroadcast: (bitcoind ||= env.BTC_POOL_BITCOIND_URL ? ownNode() : null)
        ? (hex) => bitcoind('sendrawtransaction', [hex])
        : null,
    }),
    mempool,
    persist: store && store.relay ? store.relay : null,
    exitSats: num('BTC_POOL_RELAYER_EXIT_SATS', 546),
    batchMs: num('BTC_POOL_RELAYER_BATCH_SECS', 60) * 1000,
    maxPayloads: num('BTC_POOL_RELAYER_MAX_PAYLOADS', 16),
    maxSlots: num('BTC_POOL_RELAYER_MAX_EXITS', 8),
    maxFeeRate: num('BTC_POOL_RELAYER_MAX_FEE_RATE', 50),
    maxPending: num('BTC_POOL_RELAYER_MAX_PENDING', 256),
    maxVerify: num('BTC_POOL_RELAYER_MAX_VERIFY', 2),
    maxQuotes: num('BTC_POOL_RELAYER_MAX_QUOTES', 1024),
    maxQuotesPerClient: num('BTC_POOL_RELAYER_MAX_QUOTES_PER_CLIENT', 8),
    quoteTtlMs: num('BTC_POOL_RELAYER_QUOTE_TTL_SECS', 600) * 1000,
    anchorMargin: num('BTC_POOL_RELAYER_ANCHOR_MARGIN', 6),
    bumpWithin: num('BTC_POOL_RELAYER_BUMP_WITHIN', 3),
    maxReplayLag: num('BTC_POOL_RELAYER_MAX_REPLAY_LAG', 12),
    maxReplacements: num('BTC_POOL_RELAYER_MAX_REPLACEMENTS', 6),
    aggregator,
    aggMin: num('BTC_POOL_RELAYER_AGG_MIN', 2),
    log,
  });
  r.setRateLimit({ perMin: num('BTC_POOL_RELAYER_RATE_PER_MIN', 60), burst: num('BTC_POOL_RELAYER_RATE_BURST', 30) });
  r.start();
  log(`relayer enabled: pool address ${r.address}, funding ${r.fundAddress}, mempool ${source}`);
  return r;
}
