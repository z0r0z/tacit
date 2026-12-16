// Replay service for the Bitcoin-native shielded pool (contracts/sp1/confidential/DESIGN-btc-shielded-pool.md §5).
// Follows Bitcoin from BTC_POOL_START_HEIGHT, replays 0x6C/0x6D envelopes in block and input order, persists one SQLite
// transaction per block, rolls back on reorgs, and serves roots, paths, the note feed, nullifiers and exit
// status over read-only HTTP. Proofs are verified natively against the pinned key (lib/btc-pool-verify.js). The
// replay signs nothing and holds no keys; the optional relayer, mounted only when BTC_POOL_RELAYER_* keys are
// set, does.

import { createServer } from 'node:http';
import { withRateLimit } from './lib/rate-limit.js';
import { makeTokenBucket, clientKey } from './lib/token-bucket.js';
import { pathToFileURL } from 'node:url';
import {
  BtcPoolState, ReorgTooDeepError, VerifierUnavailableError, parseEnvelope, carrierPoolEnvelopes,
  ANCHOR_WINDOW, UNDO_DEPTH, bytesToHex,
} from '../../worker/src/btc-shielded-pool.js';
import {
  makeEsplora, parseBlock, parseHeader, txEnvelopes, checkProofOfWork, retargetBits, bitsToTarget, RETARGET_INTERVAL, CHAIN_PARAMS,
} from './lib/btc-pool-chain.js';
import { makeShieldInputResolver } from './lib/btc-pool-transparent.js';
import { openBtcPoolStore } from './lib/btc-pool-store.js';
import { makeBtcPoolVerifier } from './lib/btc-pool-verify.js';
import { parseUrl, badRequest } from './lib/safe-url.js';

const x0 = (b) => '0x' + bytesToHex(b);
const pre = (s) => (s == null ? null : '0x' + s);

export class ChainIntegrityError extends Error {
  constructor(msg) { super(msg); this.name = 'ChainIntegrityError'; }
}

// Public esplora sources. Mainnet always carries every one of these, whatever BTC_POOL_ESPLORA lists first (set
// BTC_POOL_ESPLORA_ONLY=1 to use exactly the list): one operator limiting this host must not stop the replay.
const MAINNET_ESPLORA = ['https://mempool.space/api', 'https://blockstream.info/api', 'https://mempool.emzy.de/api', 'https://mempool.bitaroo.net/api', 'https://mempool.bullbitcoin.com/api'];
export function esploraSources(network, env = {}) {
  const set = String(env.BTC_POOL_ESPLORA || '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean);
  if (network === 'signet') return set.length ? set : ['https://mempool.space/signet/api'];
  const first = set.length ? set : String(env.BTC_ESPLORA || '').split(',').map((x) => x.trim().replace(/\/$/, '')).filter(Boolean);
  if (env.BTC_POOL_ESPLORA_ONLY === '1' && first.length) return first;
  return [...first, ...MAINNET_ESPLORA.filter((b) => !first.includes(b))];
}

// How long the service waits before its next pass. Quick while it has blocks to catch up on, slow when idle, and
// slower the more passes in a row failed (5 s doubling to 2 min), at least as long as the sources ask (`restMs`),
// with a little jitter so two services do not ask in step.
export const MAX_BACKOFF_MS = 120000;
export function nextDelayMs({ failures = 0, behind = false, pollMs = 30000, restMs = 0, rnd = Math.random } = {}) {
  let ms = behind ? 1000 : pollMs;
  if (failures > 0) ms = Math.max(ms, Math.min(MAX_BACKOFF_MS, 5000 * 2 ** Math.min(failures - 1, 8)));
  if (restMs > 0) ms = Math.max(ms, Math.min(restMs + 500, MAX_BACKOFF_MS));
  return Math.round(ms * (0.85 + 0.3 * rnd()));
}

// `resolveShieldInput` defaults to the canonical transparent validator (lib/btc-pool-transparent.js).
// `chain` ({ powLimitBits, checkpoint: { height, hash } | null }) defaults to CHAIN_PARAMS[network].
export function createIndexer({ store, esplora, verifier, network, startHeight, confirmations = 1, log = console.log, resolveShieldInput = null, aheadDepth = 12, chain = null }) {
  if (!Number.isInteger(startHeight) || startHeight < 1) throw new Error('startHeight must be a positive integer');
  const params = chain || CHAIN_PARAMS[network];
  if (!params) throw new Error(`no chain parameters for ${network}`);
  const checkpoint = params.checkpoint || null;
  const metaNet = store.meta('network'), metaStart = store.meta('start_height');
  if (metaNet && metaNet !== network) throw new Error(`database is for ${metaNet}, not ${network}`);
  if (metaStart && Number(metaStart) !== startHeight) throw new Error(`database starts at ${metaStart}, not ${startHeight}`);
  store.setMeta('network', network);
  store.setMeta('start_height', startHeight);
  if (checkpoint) {
    const b = store.block(checkpoint.height);
    if (b && b.hash !== checkpoint.hash) throw new ChainIntegrityError(`database block ${checkpoint.height} is ${b.hash}, not checkpoint ${checkpoint.hash}`);
  }

  const self = {
    state: BtcPoolState.restore(store.snapshot()),
    chainTip: null,
    // Spends in blocks past the replayed tip, kept while `trackAhead` (tx → Map nf → body) is set.
    trackAhead: null,
    ahead: new Map(), // height → { hash, nfs: Map nf → { txid, body } }
    aheadTip: null,
    halted: null,
    lastError: null,
    network, startHeight, verifier,
  };
  const resolveNote = resolveShieldInput || makeShieldInputResolver({ esplora, network, exits: () => self.state.exits });
  // A note bound to a pool deployment (T_CXFER_BOUND output) is not a shield input (design §5 step 4).
  const resolveInput = async (op, assetHex) => {
    const n = await resolveNote(op.txid, op.vout, { height: self.state.pending ? self.state.pending.height : null });
    return n && n.asset === assetHex && !n.bound ? { cx: n.Cx, cy: n.Cy } : null;
  };

  // Headers of replayed blocks: height → { hash, time, bits }.
  const headers = new Map();
  const readHeader = async (hash) => parseHeader(esplora.header ? await esplora.header(hash) : (await esplora.rawBlock(hash)).subarray(0, 80));
  async function headerAt(h) {
    if (headers.has(h)) return headers.get(h);
    const b = store.block(h);
    if (!b) return null;
    const hd = await readHeader(b.hash);
    if (hd.hash !== b.hash) throw new Error(`header for ${h} does not hash to ${b.hash}`);
    headers.set(h, hd);
    return hd;
  }

  // Header chain from the checkpoint to the block before the start height, walked back by hash.
  const MAX_ANCHOR_WALK = 10000;
  let anchored = null; // { prevHash, header }
  async function anchorBelowStart(block) {
    if (!checkpoint || checkpoint.height >= startHeight) return null;
    if (anchored && anchored.prevHash === block.prevHash) return anchored.header;
    const header = await walkToCheckpoint(block);
    anchored = { prevHash: block.prevHash, header };
    return header;
  }
  async function walkToCheckpoint(block) {
    if (startHeight - 1 - checkpoint.height > MAX_ANCHOR_WALK) throw new ChainIntegrityError(`checkpoint ${checkpoint.height} is too far below start ${startHeight}`);
    let hash = block.prevHash, first = null;
    for (let h = startHeight - 1; ; h--) {
      const hd = await readHeader(hash);
      if (hd.hash !== hash) throw new Error(`header for ${h} does not hash to ${hash}`);
      if (h === checkpoint.height) {
        if (hash !== checkpoint.hash) throw new ChainIntegrityError(`block ${h} is ${hash}, not checkpoint ${checkpoint.hash}`);
        return first || hd;
      }
      checkProofOfWork(hash, hd.bits, params.powLimitBits);
      if (!first) first = hd;
      hash = hd.prevHash;
    }
  }

  // Proof of work, difficulty transitions and the checkpoint. Linkage to h − 1 is checked by the caller.
  async function checkHeader(h, block) {
    try {
      checkProofOfWork(block.hash, block.bits, params.powLimitBits);
    } catch (e) { throw new ChainIntegrityError(e.message); }
    if (checkpoint && h === checkpoint.height && block.hash !== checkpoint.hash) {
      throw new ChainIntegrityError(`block ${h} is ${block.hash}, not checkpoint ${checkpoint.hash}`);
    }
    const prev = h > startHeight ? await headerAt(h - 1) : await anchorBelowStart(block);
    if (!prev) return;
    if (h % RETARGET_INTERVAL !== 0) {
      if (block.bits !== prev.bits) throw new ChainIntegrityError(`block ${h} changes difficulty off a retarget boundary`);
      return;
    }
    const first = h - RETARGET_INTERVAL >= startHeight ? await headerAt(h - RETARGET_INTERVAL) : null;
    if (first) {
      if (block.bits !== retargetBits(prev.bits, first.time, prev.time, params.powLimitBits)) throw new ChainIntegrityError(`block ${h} has the wrong retarget`);
      return;
    }
    const t = bitsToTarget(block.bits), p = bitsToTarget(prev.bits);
    if (t * 4n < p || t > p * 4n) throw new ChainIntegrityError(`block ${h} retargets by more than a factor of 4`);
  }

  function rescan(why) {
    log(`full rescan from ${startHeight}: ${why}`);
    store.wipe();
    self.state = new BtcPoolState();
    headers.clear();
  }

  function rollback(from) {
    log(`reorg: rolling back to ${from - 1}`);
    for (const h of [...headers.keys()]) if (h >= from) headers.delete(h);
    try {
      self.state.rollbackFrom(from);
    } catch (e) {
      if (e instanceof ReorgTooDeepError) return rescan(e.message);
      throw e;
    }
    try { store.rollbackFrom(from); } catch (e) { self.state = BtcPoolState.restore(store.snapshot()); throw e; }
  }

  async function findFork() {
    const tip = self.state.tip;
    for (let h = tip; h >= Math.max(startHeight, tip - UNDO_DEPTH + 1); h--) {
      const local = store.block(h);
      if (!local) break;
      if (h <= self.chainTip && (await esplora.blockHash(h)) === local.hash) return h + 1;
    }
    return null;
  }

  // A source whose tip is below ours is behind, not a reorg: compare at the lower of the two tips.
  async function checkReorg() {
    const tip = self.state.tip;
    if (tip === null || self.chainTip < startHeight) return;
    const at = Math.min(tip, self.chainTip);
    const local = store.block(at);
    if (local && (await esplora.blockHash(at)) === local.hash) return;
    const fork = await findFork();
    if (fork === null) rescan(`fork deeper than ${UNDO_DEPTH} blocks`);
    else rollback(fork);
  }

  async function processBlock(height, block) {
    const st = self.state;
    st.beginBlock(height);
    const envelopes = [];
    let delta;
    try {
      for (let i = 0; i < block.txs.length; i++) {
        const tx = block.txs[i];
        if (i === 0) continue;
        const { vin0TacitOp, items } = carrierPoolEnvelopes(txEnvelopes(tx));
        const parsedAll = items.map((env) => parseEnvelope(env.payload));
        let aggregate = null;
        try {
          aggregate = await st.aggregateFor(parsedAll, { vkDigest: verifier.vkHash, verifyAggregate: verifier.verifyAggregate });
        } catch (e) {
          if (e instanceof VerifierUnavailableError) self.halted = { height, txid: tx.txid, reason: verifier.aggReason || 'aggregate verifier unavailable' };
          throw e;
        }
        for (let k = 0; k < items.length; k++) {
          const env = items[k], parsed = parsedAll[k];
          let res;
          if (!parsed) res = { accepted: false, reason: 'non-canonical envelope' };
          else if (parsed.kind === 'aggregate') {
            res = aggregate ? { accepted: aggregate.ok, reason: aggregate.reason } : { accepted: false, reason: 'aggregate covers no proofless spend' };
          }
          else if (parsed.kind === 'shield') {
            if (env.vin !== 0) res = { accepted: false, reason: 'T_BTC_SHIELD must ride vin[0]' };
            else {
              try {
                res = await st.acceptShield(parsed, { txid: tx.txid, inputs: tx.vin, resolveInput, verifyProof: verifier.verify });
              } catch (e) {
                self.halted = { height, txid: tx.txid, reason: e instanceof VerifierUnavailableError ? verifier.reason : `shield input unresolved: ${e?.message || e}` };
                throw e;
              }
            }
          } else {
            try {
              res = await st.acceptSpend(parsed, { txid: tx.txid, inputs: tx.vin, outputs: tx.vout, vin0TacitOp, verifyProof: verifier.verify, aggregate });
            } catch (e) {
              if (e instanceof VerifierUnavailableError) self.halted = { height, txid: tx.txid, reason: verifier.reason };
              throw e;
            }
          }
          envelopes.push({ txIndex: i, vin: env.vin, txid: tx.txid, opcode: env.opcode, accepted: res.accepted, reason: res.reason });
          if (!res.accepted) log(`${height} ${tx.txid} vin ${env.vin} 0x${env.opcode.toString(16)} rejected: ${res.reason}`);
        }
      }
      delta = st.endBlock();
    } catch (e) {
      st.abortBlock();
      throw e;
    }
    try {
      store.commitBlock(delta, block.hash, envelopes);
    } catch (e) {
      st.rollbackFrom(height);
      throw e;
    }
    self.halted = null;
    if (envelopes.length) log(`${height}: ${envelopes.length} pool envelope(s), ${st.tree.size} leaves, root ${x0(delta.root)}`);
  }

  // One pass: reorg check, then every confirmed block not yet replayed. Throws on I/O failure with no
  // partial block applied.
  self.syncOnce = async function syncOnce({ maxBlocks = Infinity } = {}) {
    self.chainTip = await esplora.tipHeight();
    await checkReorg();
    const target = self.chainTip - confirmations + 1;
    let done = 0;
    for (let h = self.state.tip === null ? startHeight : self.state.tip + 1; h <= target && done < maxBlocks; h++, done++) {
      const hash = await esplora.blockHash(h);
      const block = parseBlock(await esplora.rawBlock(hash), hash);
      if (h > startHeight) {
        const prev = store.block(h - 1);
        if (!prev || prev.hash !== block.prevHash) { log(`block ${h} does not extend ${h - 1}; rechecking`); break; }
      }
      try {
        await checkHeader(h, block);
      } catch (e) {
        if (e instanceof ChainIntegrityError) self.halted = { height: h, txid: null, reason: e.message };
        throw e;
      }
      await processBlock(h, block);
      headers.set(h, { hash: block.hash, prevHash: block.prevHash, time: block.time, bits: block.bits });
      headers.delete(h - RETARGET_INTERVAL - 1);
    }
    if (self.trackAhead) await syncAhead();
    return done;
  };

  // Blocks in (replayed tip, chain tip], at most `aheadDepth` of them, re-fetched when their hash changes.
  async function syncAhead() {
    const next = self.state.tip === null ? startHeight : self.state.tip + 1;
    if (self.chainTip - next + 1 > aheadDepth) { self.ahead.clear(); return; }
    const from = next;
    for (const h of [...self.ahead.keys()]) if (h < from || h > self.chainTip) self.ahead.delete(h);
    for (let h = from; h <= self.chainTip; h++) {
      const hash = await esplora.blockHash(h);
      if (self.ahead.get(h)?.hash === hash) continue;
      const block = parseBlock(await esplora.rawBlock(hash), hash);
      const nfs = new Map();
      for (const tx of block.txs.slice(1)) for (const [nf, body] of self.trackAhead(tx)) nfs.set(nf, { txid: tx.txid, body });
      self.ahead.set(h, { hash, nfs });
    }
    self.aheadTip = self.chainTip;
  }

  // True when every block past the replayed tip up to the chain tip has been scanned.
  self.aheadComplete = () => {
    if (!self.trackAhead) return true;
    if (self.chainTip === null || self.aheadTip !== self.chainTip) return false;
    for (let h = (self.state.tip === null ? startHeight : self.state.tip + 1); h <= self.chainTip; h++) if (!self.ahead.has(h)) return false;
    return true;
  };

  self.status = () => {
    const st = self.state;
    return {
      network, startHeight, confirmations,
      height: st.tip,
      tip: self.chainTip,
      leafCount: st.pending ? st.pending.leafStart : st.tree.size,
      root: st.tip === null ? null : x0(st.roots.get(st.tip)),
      verifierEnabled: !!verifier.enabled,
      verifierReason: verifier.reason || null,
      proofSystem: verifier.system?.id || null,
      vkHash: verifier.vkHash || null,
      halted: self.halted,
      shieldInputValidation: 'canonical',
      lastError: self.lastError,
      sources: typeof esplora.health === 'function' ? esplora.health() : null,
    };
  };
  return self;
}

// ── HTTP ──
function noteRow(r) {
  return {
    leafIndex: r.idx, txid: r.txid, height: r.height, leaf: pre(r.leaf), asset: pre(r.asset), pk_eph: pre(r.pk_eph), ct_note: pre(r.ct_note),
  };
}

export function createHandler(ix, store) {
  return (req, res) => {
    const send = (code, body, extra = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store', ...extra });
      res.end(JSON.stringify(body));
    };
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, OPTIONS', 'Access-Control-Allow-Headers': '*' });
      return res.end();
    }
    if (req.method !== 'GET') return send(405, { error: 'read-only' });
    const url = parseUrl(req, 'http://localhost');
    if (!url) return badRequest(res);
    const p = url.pathname.replace(/\/$/, '');
    let m;
    try {
      if (p === '/health' || p === '/btc-pool/status') return send(200, ix.status());
      const st = ix.state;
      if (p === '/btc-pool/roots') {
        const from = st.tip === null ? 0 : st.tip + 1 - ANCHOR_WINDOW;
        return send(200, { height: st.tip, roots: store.rootsFrom(from).map((r) => ({ height: r.height, root: pre(r.root) })) });
      }
      if ((m = p.match(/^\/btc-pool\/root\/(\d+)$/))) {
        const b = store.block(Number(m[1]));
        if (!b) return send(404, { error: 'height not replayed' });
        return send(200, { height: b.height, root: pre(b.root), blockHash: b.hash, retained: st.roots.has(b.height) });
      }
      if ((m = p.match(/^\/btc-pool\/path\/(\d+)$/))) {
        if (st.pending) return send(503, { error: 'block in progress' }, { 'Retry-After': '1' });
        const i = Number(m[1]);
        const atParam = url.searchParams.get('at');
        if (atParam !== null) {
          // The path over the tree as it stood at the end of block `at`, for any height with a retained root.
          if (!/^\d+$/.test(atParam)) return send(400, { error: 'at must be a block height' });
          const at = Number(atParam);
          const R = st.roots.get(at);
          if (!R) return send(404, { error: 'no root retained for that height' });
          const n = st.leafCountAt(at);
          if (i >= n) return send(404, { error: 'no such leaf at that height' });
          const { root, path } = st.tree.rootAndPathAt(i, n);
          if (bytesToHex(root) !== bytesToHex(R)) return send(500, { error: `root at ${at} does not match the retained root` });
          return send(200, { leafIndex: i, leaf: x0(st.tree.leaf(i)), height: st.tip, hAnchor: at, root: x0(root), path: path.map(x0) });
        }
        if (i >= st.tree.size) return send(404, { error: 'no such leaf' });
        const { root, path } = st.tree.rootAndPath(i);
        return send(200, { leafIndex: i, leaf: x0(st.tree.leaf(i)), height: st.tip, root: x0(root), path: path.map(x0) });
      }
      if (p === '/btc-pool/notes') {
        const from = Math.max(0, Number(url.searchParams.get('from')) || 0);
        const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get('limit')) || 200));
        const rows = store.notes(from, limit).map(noteRow);
        return send(200, { height: st.tip, from, notes: rows, next: rows.length ? rows[rows.length - 1].leafIndex + 1 : from });
      }
      if (p === '/btc-pool/nullifiers') {
        // Every spend's nullifier from block `from` on, in (height, nf) order, `limit` at a time; `next` continues.
        // A wallet checks its notes against the whole list.
        const from = Math.max(0, Number(url.searchParams.get('from')) || 0);
        const after = String(url.searchParams.get('after') || '').replace(/^0x/, '').toLowerCase();
        if (after && !/^[0-9a-f]{64}$/.test(after)) return send(400, { error: 'after must be a nullifier' });
        const limit = Math.min(5000, Math.max(1, Number(url.searchParams.get('limit')) || 2000));
        const rows = store.nullifiersFrom(from, after, limit), last = rows[rows.length - 1];
        return send(200, { height: st.tip, nullifiers: rows.map((r) => [pre(r.nf), r.height]), next: rows.length === limit ? { from: last.height, after: pre(last.nf) } : null });
      }
      if ((m = p.match(/^\/btc-pool\/nullifier\/(?:0x)?([0-9a-fA-F]{64})$/))) {
        const r = store.nullifier(m[1].toLowerCase());
        return send(200, r ? { nf: pre(r.nf), spent: true, height: r.height, txid: r.txid } : { nf: pre(m[1].toLowerCase()), spent: false, height: st.tip });
      }
      if ((m = p.match(/^\/btc-pool\/exit\/([0-9a-fA-F]{64})\/(\d+)$/))) {
        const r = store.exit(m[1].toLowerCase(), Number(m[2]));
        return send(200, r
          ? { exists: true, txid: r.txid, vout: r.vout, height: r.height, asset: pre(r.asset), Cx: pre(r.cx), Cy: pre(r.cy) }
          : { exists: false, height: st.tip });
      }
      if ((m = p.match(/^\/btc-pool\/envelope\/(?:0x)?([0-9a-fA-F]{64})$/))) {
        // What the replay made of the pool envelopes in one transaction: each taken, or refused with the reason the replay logs. `seen: false` is a transaction in which it
        // found no pool envelope (or one in a block it has not read: compare `height` with the block's).
        const txid = m[1].toLowerCase(), rows = store.envelopes(txid);
        return send(200, { txid, height: st.tip, seen: rows.length > 0, envelopes: rows.map((r) => ({ height: r.height, vin: r.vin, opcode: r.opcode, accepted: r.accepted === 1, reason: r.reason ?? null })) });
      }
      return send(404, { error: 'not found' });
    } catch (e) {
      return send(500, { error: 'internal error' });
    }
  };
}

// ── main ──
async function main() {
  const env = process.env;
  const network = env.BTC_POOL_NETWORK || 'signet';
  if (network !== 'signet' && network !== 'mainnet') throw new Error('BTC_POOL_NETWORK must be signet or mainnet');
  const startHeight = Number(env.BTC_POOL_START_HEIGHT);
  // Mainnet falls back to the relay's own esplora list (lib/config.js btcEsplora) and always carries the public
  // sources in MAINNET_ESPLORA; config.js itself is not imported because it demands relay env this service does not carry.
  const esploraBases = esploraSources(network, env);
  const confirmations = Number(env.BTC_POOL_CONFIRMATIONS || (network === 'signet' ? 1 : 3));
  const pollMs = Number(env.BTC_POOL_POLL_SECS || 30) * 1000;
  const log = (...a) => console.log(`[btc-pool ${network} ${new Date().toISOString()}]`, ...a);

  // BTC_POOL_CHECKPOINT "height:hash" pins the header chain; signet has a built-in one, mainnet needs it set.
  const chain = { ...CHAIN_PARAMS[network] };
  if (env.BTC_POOL_CHECKPOINT) {
    const [ch, hash] = String(env.BTC_POOL_CHECKPOINT).split(':');
    if (!/^\d+$/.test(ch || '') || !/^[0-9a-f]{64}$/.test(hash || '')) throw new Error('BTC_POOL_CHECKPOINT must be <height>:<block hash>');
    chain.checkpoint = { height: Number(ch), hash };
  }
  if (!chain.checkpoint) throw new Error(`BTC_POOL_CHECKPOINT is required on ${network}`);
  // BTC_POOL_HASH_QUORUM: how many of the esplora sources must agree on each block hash (default 1).
  const hashQuorum = Number(env.BTC_POOL_HASH_QUORUM || 1);

  const store = openBtcPoolStore(env.BTC_POOL_DB || '/var/lib/tacit-btc-pool/btc-pool.db');
  const verifier = makeBtcPoolVerifier({ network, log: (...a) => console.error(...a) });
  // Load the wasm and params up front, so a broken image fails here rather than at the first envelope.
  if (verifier.enabled) await verifier.ready().catch((e) => console.error(`!!! btc-pool: verifier failed to load: ${e.message}`));
  const ix = createIndexer({ store, esplora: makeEsplora(esploraBases, { hashQuorum, log, keep: { get: store.cacheGet, put: store.cachePut } }), verifier, network, startHeight, confirmations, log, chain });
  log(`resuming at ${ix.state.tip ?? `(empty, start ${startHeight})`}; verifier ${verifier.enabled ? 'enabled' : `DISABLED: ${verifier.reason}`}`);

  let handler = await withRelayer(createHandler(ix, store), { ix, store, verifier, network, esploraBases: esploraBases.join(','), log, env });
  if (env.BTC_POOL_SP_HINTS === '1') handler = (await import('./lib/sp-hints.js')).makeSpHints({ db: store.db }).wrap(handler);
  // Flood backstop for every route (the relayer and sp-hints keep their own, tighter limits): BTC_POOL_RATE_PER_MIN per client, default 1200.
  const perMin = Number(env.BTC_POOL_RATE_PER_MIN) || 1200;
  handler = withRateLimit(handler, { allow: makeTokenBucket({ perMin, burst: Math.max(60, Math.round(perMin / 4)) }), key: clientKey, exempt: ['/health', '/btc-pool/status'] });
  const server = createServer(handler);
  server.headersTimeout = 10_000; server.requestTimeout = 30_000; server.keepAliveTimeout = 5_000; server.maxConnections = 2000;
  server.listen(Number(env.PORT || 10000), () => log(`listening on ${env.PORT || 10000}`));

  let failures = 0;
  for (;;) {
    const before = ix.state.tip;
    let restMs = 0;
    try {
      await ix.syncOnce({ maxBlocks: 500 });
      ix.lastError = null;
      failures = 0;
    } catch (e) {
      ix.lastError = String(e?.message || e);
      // A pass that got blocks in before it failed made progress: the next one starts the count again.
      failures = ix.state.tip !== before ? 1 : failures + 1;
      restMs = Number(e?.restMs) || 0;
      if (e instanceof VerifierUnavailableError) console.error(`!!! btc-pool halted at ${ix.halted?.height} (${ix.halted?.txid}): proof verifier unavailable`);
      else log(`sync failed (${failures} in a row): ${ix.lastError}`);
    }
    const behind = ix.state.tip !== null && ix.chainTip !== null && ix.state.tip < ix.chainTip - confirmations;
    await new Promise((r) => setTimeout(r, nextDelayMs({ failures, behind, pollMs, restMs })));
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}

// ── relayer hook (lib/btc-pool-relayer.js): mounts /btc-pool/relay/* only when its keys are set ──
// With BTC_POOL_RELAY_GATEWAY_KEY also set (a gateway key: node src/sealed-keygen.js), the relayer is reachable over the private route too (lib/btc-pool-relay-sealed.js):
// POST /sealed takes a request sealed to that key, carried by a forwarder, and runs the relayer's info, quote, submit and status for it. BTC_POOL_RELAY_FORWARDERS lists, comma
// separated, the addresses of the forwarders whose caller tokens are believed; BTC_POOL_RELAY_NOSTR_RELAYS (wss://…,wss://…) also takes the same envelopes over public Nostr relays.
// The direct /btc-pool/relay/* routes are unchanged.
export async function withRelayer(handler, ctx) {
  const { startBtcPoolRelayerFromEnv } = await import('./lib/btc-pool-relayer.js');
  const env = ctx.env || process.env, log = ctx.log || console.log;
  const secret = env.BTC_POOL_RELAY_GATEWAY_KEY;
  delete env.BTC_POOL_RELAY_GATEWAY_KEY;
  const relayer = startBtcPoolRelayerFromEnv(ctx);
  if (!relayer) { if (secret) log('BTC_POOL_RELAY_GATEWAY_KEY is set but the relayer is not enabled: no private route'); return handler; }
  const wrapped = relayer.wrap(handler);
  if (!secret) return wrapped;
  const { makeBtcPoolRelaySealed } = await import('./lib/btc-pool-relay-sealed.js');
  const take = makeBtcPoolRelaySealed({ secret, forwarders: String(env.BTC_POOL_RELAY_FORWARDERS || '').split(','), log });
  log('the private route for the relayer is on at POST /sealed');
  const relays = String(env.BTC_POOL_RELAY_NOSTR_RELAYS || '').split(',').map((x) => x.trim()).filter((x) => /^wss:\/\//.test(x));
  if (relays.length) {
    try {
      if (typeof WebSocket !== 'function') throw new Error('this Node has no WebSocket');
      const [{ gatewayKeys }, { bytesToHex }, { makeNostrRoad }] = await Promise.all([import('../../dapp/sealed-request.js'), import('../../dapp/vendor/tacit-deps.min.js'), import('./lib/evm-pool-keeper-nostr.js')]);
      makeNostrRoad({ take: (rq, rs) => take(rq, rs, relayer.handle), kidHex: bytesToHex(gatewayKeys(secret).kid), relays, WS: WebSocket, minBits: Number(env.BTC_POOL_RELAY_NOSTR_BITS || 12), log }).start();
      log(`the private route for the relayer is on over Nostr: ${relays.length} relays`);
    } catch (e) { log(`the Nostr road did not start: ${String(e?.message || e).slice(0, 120)}`); }
  }
  return (req, res) => (take(req, res, relayer.handle) ? undefined : wrapped(req, res));
}
