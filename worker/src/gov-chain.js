// ============================================================================
// TAC held on the Tacit chain (TacitBlocks), as a governance weight.
// ----------------------------------------------------------------------------
// A chain note hides its value inside a Poseidon leaf, so the Bulletproofs+ tier proof the Bitcoin lane uses has
// nothing to sum. The chain does have a zero-knowledge system, the spend circuit (Halo2, one pinned key), and a
// "vote proof" is a spend proof that is never landed:
//
//   • inputs: one or two real notes under the PROPOSAL'S SNAPSHOT root (public[0]),
//   • body hash (public[1]) = bodyHash(voteBody): the proposal, the choice, the time and the exit, signed inside the
//     proof by the notes' owners. A landing spend's body is rebuilt by the block program from its own data, so this
//     one can never be landed (a different domain string, SHA-256 apart),
//   • the exit commitment opens to `exit.v` shares, the number worth at least the tier at the snapshot's rate. The
//     circuit's balance rule (inputs = outputs + exit, every term a u64) is what makes the notes hold that much,
//   • no deposit.
// What a vote shows: the tier, the choice and the notes' real nullifiers. Not the amount.
//
// Opening a proposal takes the same kind of proof, under its own domain, so Tacit chain TAC can count toward the floor. Its body binds the signed
// proposal text, the address opening it and the snapshot (govChainProposeId), so a proof counts for that one opening and is never a vote. The API keeps
// only the tier it showed, never the nullifiers.
//
// The circuit proves none of: that the root is a root of this chain, that the asset is TAC, that the nullifiers differ
// or were unspent. All of those are checked here, from Ethereum, not from the leader:
//
//   • the snapshot (root, leaf count, nullifier set, pool, shares at an Ethereum block B) is derived from the
//     contract's own `Landed` logs and the `land` calls (abi.mjs readLand), each block's lists checked against
//     the proof-committed public values, then cross-checked with archive reads of noteRoot(), height(), pool()
//     and shares() at B;
//   • a nullifier counts as spent at the snapshot when the index has it at a height at or below the snapshot's.
//
// A block that landed in blob mode (its lists are not in calldata) cannot be indexed: a snapshot at or after one
// fails closed rather than guessing.
// ============================================================================

import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, hexToBytes, concatBytes } from '@noble/hashes/utils';
import { bodyHash as zkBodyHash, pedersenBJJ, BJJ_IDENTITY, publicsAcceptable, P_FR, L_BJJ } from '../../dapp/btc-pool-zk.js';

const te = new TextEncoder();
export const GOV_CHAIN_BODY_DOMAIN = te.encode('tacit-gov-chain-vote-v1');
export const GOV_CHAIN_PROPOSE_DOMAIN = te.encode('tacit-gov-chain-propose-v1');
export const GOV_CHAIN_MAX_PROOFS = 4;
export const GOV_CHAIN_SKEW_S = 600;               // how far a ballot's signed time may be from now
export const GOV_CHAIN_PROOF_LEN = 2080;
const VIRTUAL = 100_000_000n;                      // the chain's virtual TAC and share in the rate, (pool + V) / (shares + V)
const U64 = 1n << 64n;
const MAX_STEP = 9000;                             // blocks per eth_getLogs, as the rollup reader reads them
const ADVANCE_TXS = 12;                            // transactions fetched at once
const SETTLE_BLOCKS = 12;                          // logs are read this far behind the head: a landing a reorg could still remove is not indexed

const u64be = (n) => { const o = new Uint8Array(8); let v = BigInt(n); for (let i = 7; i >= 0; i--) { o[i] = Number(v & 0xffn); v >>= 8n; } return o; };
const hex32 = (x) => '0x' + BigInt(x).toString(16).padStart(64, '0');

// What a vote proof's owners sign (through bodyHash). Mirrored in dapp/tacit-chain-wallet.js voteBodyBytes; tests/gov-chain-parity.test.mjs
// compares the two.
export function govChainBodyBytes({ chain, id, choice, issued, exitShares }, domain = GOV_CHAIN_BODY_DOMAIN) {
  const c = typeof chain === 'string' ? hexToBytes(chain.replace(/^0x/, '')) : chain;
  const i = typeof id === 'string' ? hexToBytes(id.replace(/^0x/, '')) : id;
  if (c.length !== 32 || i.length !== 32) throw new Error('gov-chain: chain and proposal id are 32 bytes');
  return concatBytes(domain, c, i, Uint8Array.of(choice & 0xff), u64be(issued), u64be(exitShares));
}
// The same layout for opening a proposal: `id` is govChainProposeId, the choice byte is 0. Mirrored in dapp/tacit-chain-wallet.js proposeBodyBytes.
export const govChainProposeBodyBytes = ({ chain, id, issued, exitShares }) => govChainBodyBytes({ chain, id, choice: 0, issued, exitShares }, GOV_CHAIN_PROPOSE_DOMAIN);

// What a proposal-opening proof is bound to: the text the Ethereum wallet signed, that address, and the snapshot the proof is made against.
// Mirrored in dapp/govern/message.js proposeBindId.
export function govChainProposeId({ message, proposer, snapshotHeight, ethBlock }) {
  return bytesToHex(sha256(te.encode(`${message}\nProposer: ${String(proposer).toLowerCase()}\nSnapshot: ${snapshotHeight | 0} ${ethBlock | 0}`)));
}

// The fewest shares worth at least `units` of TAC at a rate (pool, shares): a share is worth (pool + V) / (shares + V) units, rounded down.
export function govChainNeedShares(units, pool, shares) {
  const p = BigInt(pool) + VIRTUAL, s = BigInt(shares) + VIRTUAL, u = BigInt(units);
  let n = (u * s + p - 1n) / p;
  while (n * p / s < u) n += 1n;
  while (n > 0n && (n - 1n) * p / s >= u) n -= 1n;
  return n;
}

const canon = (x) => typeof x === 'string' && /^(0|[1-9][0-9]*)$/.test(x) && x.length <= 80;
const fail = (status, reason, extra = {}) => ({ ok: false, status, reason, ...extra });

// deps: { tiers, blocks (TacitBlocks address), from (its first Ethereum block), landedTopic, keccak256,
//         rpc(env, method, params) → result (throws when no node answers), ethCallAt(env, network, to, data, tag),
//         ethCall(network, to, data), verify(env, { proof: Uint8Array, publics: string[12] }) → true | false | null (null: no verifier here),
//         trace(env, txHash) → its callTracer trace (throws when no node answers),
//         decodeLand(input, expect) → { publicValues, lists } | null  (a test's stand-in; default: abi.mjs readLand) }
export function buildGovChain(deps) {
  const { tiers, blocks, from, landedTopic, keccak256, rpc, ethCallAt, ethCall, verify } = deps;
  const nowS = deps.now || (() => Math.floor(Date.now() / 1000));
  const sel = (sig) => bytesToHex(keccak256(te.encode(sig))).slice(0, 8);
  const SEL = { noteRoot: '0x' + sel('noteRoot()'), height: '0x' + sel('height()'), pool: '0x' + sel('pool()'), shares: '0x' + sel('shares()'), chain: '0x' + sel('CHAIN()'), asset: '0x' + sel('TAC_ASSET()') };
  const ixKey = (net) => `gov:cx:${net}`;
  const nfKey = (net, nf) => `gov:cn:${net}:${nf}`;
  const csKey = (net, b) => `gov:cs:${net}:${b}`;
  const ccKey = (net) => `gov:cc:${net}`;
  let decodeP = null;
  const decode = async (env, tx, hash, expect) => {
    if (deps.decodeLand) return deps.decodeLand(tx.input, expect);
    decodeP ||= import('../../tacit-leader/abi.mjs');
    const traceOf = async () => {
      if (!deps.trace) throw new Error('no node to trace with');
      return deps.trace(env, hash);
    };
    return (await decodeP).readLand(tx, expect, { blocks, traceOf });
  };
  const enabled = (env, network) => network === 'mainnet' && !!blocks && typeof verify === 'function' && (deps.verifyReady ? deps.verifyReady(env) : true);

  // ---- the chain index: one row per landed block, and one key per nullifier --------------------------------------------------------------
  // rows: [height, ethBlock, noteRoot, leaves so far, nullifiers so far, pool, shares]; to: the last Ethereum block whose logs were read in full;
  // last: { h, state }, so each block must start from the state the one before ended in; stop: { h, eb, why } when a block cannot be read
  // (eb: the Ethereum block it landed in: a snapshot below it is not affected).
  const emptyIndex = () => ({ v: 1, to: from - 1, rows: [], last: null, stop: null });
  async function loadIndex(env, net) {
    try { const j = await env.REGISTRY_KV.get(ixKey(net), 'json'); if (j && j.v === 1 && Array.isArray(j.rows)) return j; } catch { /* a fresh index */ }
    return emptyIndex();
  }
  const word = (pv, i) => '0x' + bytesToHex(pv.subarray(32 * i, 32 * i + 32));

  // One pass at a time in a process: a burst of callers waiting on the same blocks shares the pass that is reading them.
  const flying = new Map();
  function advance(env, net, o = {}) {
    const k = net;
    if (flying.has(k)) return flying.get(k);
    const p = advanceRun(env, net, o).finally(() => flying.delete(k));
    flying.set(k, p);
    return p;
  }
  // Reads landed blocks into the index until its logs reach `upTo` (an Ethereum block) or the budget ends. Returns the index.
  async function advanceRun(env, net, { upTo = null, budgetMs = 20_000, maxTxs = Infinity } = {}) {
    const t0 = Date.now();
    let fetched = 0;
    let ix = await loadIndex(env, net), dirty = false;
    const save = async () => { if (dirty) { await env.REGISTRY_KV.put(ixKey(net), JSON.stringify(ix)); dirty = false; } };
    try {
      for (;;) {
        if (ix.stop) break;
        if (upTo !== null && ix.to >= upTo) break;
        if (Date.now() - t0 > budgetMs || fetched >= maxTxs) break;
        const head = Number(BigInt(await rpc(env, 'eth_blockNumber', []))) - SETTLE_BLOCKS;   // (and a node a block behind refuses logs up to another's head)
        const last = upTo !== null ? Math.min(head, upTo) : head;
        if (last <= ix.to) break;
        const hi = Math.min(last, ix.to + MAX_STEP);
        const logs = (await rpc(env, 'eth_getLogs', [{ address: blocks, topics: [landedTopic], fromBlock: '0x' + (ix.to + 1).toString(16), toBlock: '0x' + hi.toString(16) }]) || [])
          .map((l) => ({ h: Number(BigInt(l.topics[1])), eb: Number(BigInt(l.blockNumber)), li: Number(BigInt(l.logIndex || 0)), tx: l.transactionHash, data: String(l.data || '').replace(/^0x/, '') }))
          .sort((a, b) => a.eb - b.eb || a.li - b.li);
        let todo = logs.filter((l) => l.h > (ix.last ? ix.last.h : 0));
        let broke = false;
        while (todo.length) {
          if (Date.now() - t0 > budgetMs || fetched >= maxTxs) { broke = true; break; }
          const batch = todo.slice(0, Math.min(ADVANCE_TXS, maxTxs - fetched));
          fetched += batch.length;
          const txs = await Promise.all(batch.map((l) => rpc(env, 'eth_getTransactionByHash', [l.tx])));
          for (let i = 0; i < batch.length; i++) {
            const l = batch[i], tx = txs[i];
            if (!tx || !tx.input) throw new Error(`transaction ${l.tx} not served`);
            const expectH = ix.last ? ix.last.h + 1 : 1;
            if (l.h !== expectH) { ix.stop = { h: l.h, eb: l.eb, why: `block ${l.h} follows ${expectH - 1}` }; dirty = true; broke = true; break; }
            if (l.data.length < 128) { ix.stop = { h: l.h, eb: l.eb, why: 'a Landed log without its words' }; dirty = true; broke = true; break; }
            const call = await decode(env, tx, l.tx, { state: '0x' + l.data.slice(0, 64), noteRoot: '0x' + l.data.slice(64, 128) });
            if (!call) { ix.stop = { h: l.h, eb: l.eb, why: 'its land call could not be read from the transaction' }; dirty = true; broke = true; break; }
            const pv = call.publicValues;
            if (ix.last && word(pv, 0) !== ix.last.state) { ix.stop = { h: l.h, eb: l.eb, why: 'it does not start from the state the block before it ended in' }; dirty = true; broke = true; break; }
            if (BigInt(word(pv, 15)) !== 0n) { ix.stop = { h: l.h, eb: l.eb, why: 'it landed in blob mode, its lists are not in calldata' }; dirty = true; broke = true; break; }
            const nfs = call.lists.nullifiers.map((x) => String(x).toLowerCase());
            // keeps the earliest height
            const spentAt = async (nf) => {
              const had = await env.REGISTRY_KV.get(nfKey(net, nf));
              if (had === null || had === undefined || Number(had) > l.h) await env.REGISTRY_KV.put(nfKey(net, nf), String(l.h));
            };
            for (let k = 0; k < nfs.length; k += 16) await Promise.all(nfs.slice(k, k + 16).map(spentAt));
            const prev = ix.rows.length ? ix.rows[ix.rows.length - 1] : null;
            const w18 = BigInt(word(pv, 18)), m = U64 - 1n;
            ix.rows.push([l.h, l.eb, word(pv, 3), (prev ? prev[3] : 0) + call.lists.leaves.length / 32, (prev ? prev[4] : 0) + nfs.length, String((w18 >> 64n) & m), String(w18 & m)]);
            ix.last = { h: l.h, state: word(pv, 1) };
            ix.to = Math.max(ix.to, l.eb - 1);
            dirty = true;
          }
          if (broke) break;
          todo = todo.slice(batch.length);
        }
        if (ix.stop) break;
        if (!broke) { ix.to = hi; dirty = true; }
        await save();
        if (broke) break;
      }
    } finally { await save(); }
    return ix;
  }

  // The chain's two constants (its binding and its TAC asset field), read once.
  let consts = null;
  async function chainConsts(env, net) {
    if (consts) return consts;
    try { const j = await env.REGISTRY_KV.get(ccKey(net), 'json'); if (j && j.chain && j.asset) return (consts = j); } catch { /* read again */ }
    const [c, a] = await Promise.all([ethCall(net, blocks, SEL.chain), ethCall(net, blocks, SEL.asset)]);
    if (!/^0x[0-9a-fA-F]{64}$/.test(c || '') || !/^0x[0-9a-fA-F]{64}$/.test(a || '')) return null;
    consts = { chain: c.toLowerCase(), asset: BigInt(a).toString() };
    try { await env.REGISTRY_KV.put(ccKey(net), JSON.stringify(consts)); } catch { /* kept in memory */ }
    return consts;
  }
  const word32 = (r) => (typeof r === 'string' && /^0x[0-9a-fA-F]+$/.test(r) ? BigInt(r) : null);

  // The chain as it stood at the proposal's Ethereum snapshot block: { eth_block, height, note_root, leaves, nullifiers, pool, shares, chain, asset }.
  async function snapshotFor(env, net, p) {
    if (!enabled(env, net)) return fail(501, 'chain voting is not enabled here');
    const B = p && p.eth_snapshot_block;
    if (!Number.isInteger(B)) return fail(409, 'this proposal has no Ethereum snapshot, so it has none of the chain either');
    try { const hit = await env.REGISTRY_KV.get(csKey(net, B), 'json'); if (hit) return { ok: true, snapshot: hit }; } catch { /* built below */ }
    const k = await chainConsts(env, net);
    if (!k) return fail(502, 'the chain\'s binding could not be read, try again');
    let ix;
    try { ix = await advance(env, net, { upTo: B }); } catch (e) { return fail(503, 'still reading the chain, try again shortly', { preparing: true, retry_after: 20 }); }
    // Every landed block up to B is in the index when its logs were read through B, or when the first block it could not read landed after B.
    const readable = ix.stop ? ix.stop.eb > B : ix.to >= B;
    if (!readable) {
      if (ix.stop) return fail(409, `the chain cannot be read at this snapshot: block ${ix.stop.h} ${ix.stop.why}`);
      return fail(503, 'still reading the chain, try again shortly', { preparing: true, retry_after: 20 });
    }
    const row = [...ix.rows].reverse().find((r) => r[1] <= B) || null;
    let snapshot;
    if (!row) {
      snapshot = { eth_block: B, height: 0, note_root: null, leaves: 0, nullifiers: 0, pool: '0', shares: '0', chain: k.chain, asset: k.asset };
    } else {
      const tag = '0x' + B.toString(16);
      const [nr, h, pool, shares] = await Promise.all([SEL.noteRoot, SEL.height, SEL.pool, SEL.shares].map((s) => ethCallAt(env, net, blocks, s, tag)));
      // an archive that answers must agree with what the logs and calldata said; one that cannot answer leaves the logs to stand
      if (nr !== null && word32(nr) !== BigInt(row[2])) return fail(502, 'the chain index disagrees with Ethereum on the note root at the snapshot');
      if (h !== null && word32(h) !== BigInt(row[0])) return fail(502, 'the chain index disagrees with Ethereum on the height at the snapshot');
      if (pool !== null && word32(pool) !== BigInt(row[5])) return fail(502, 'the chain index disagrees with Ethereum on the pool at the snapshot');
      if (shares !== null && word32(shares) !== BigInt(row[6])) return fail(502, 'the chain index disagrees with Ethereum on the shares at the snapshot');
      snapshot = { eth_block: B, height: row[0], note_root: row[2], leaves: row[3], nullifiers: row[4], pool: row[5], shares: row[6], chain: k.chain, asset: k.asset };
    }
    try { await env.REGISTRY_KV.put(csKey(net, B), JSON.stringify(snapshot)); } catch { /* built again next time */ }
    return { ok: true, snapshot };
  }

  // ---- a ballot ------------------------------------------------------------------------------------------------------------------------
  // body: { choice, issued, proofs: [{ tier, proof, publics, exit: { v, r } }] }. Returns { ok, weight, tier, nfs, proofs } or { ok:false, status, reason }.
  async function verifyBallot(env, net, p, idHex, body) {
    const snap = await snapshotFor(env, net, p);
    if (!snap.ok) return snap;
    const s = snap.snapshot, choice = body.choice;
    return verifyProofs(env, net, s, body, {
      none: 'the Tacit chain held no notes at this proposal\'s snapshot',
      skew: 'the signed time is too far from now, check your clock and vote again',
      count: 'a chain vote',
      bound: 'the proof was not made for this proposal, choice and time',
      deposit: 'a vote cannot carry a deposit',
      spent: 'a note was spent by the snapshot, so it has no vote here',
      check: () => (!Number.isInteger(choice) || choice < 0 || choice > 255 ? fail(400, 'choice out of range') : null),
      body: (issued, exitShares) => govChainBodyBytes({ chain: s.chain, id: idHex, choice, issued, exitShares }),
    });
  }

  // The weight a proposal opener shows from the chain, at an Ethereum snapshot block. `bindId`: govChainProposeId. body: { issued, proofs }.
  async function verifyOpening(env, net, ethBlock, bindId, body) {
    const snap = await snapshotFor(env, net, { eth_snapshot_block: ethBlock });
    if (!snap.ok) return snap;
    const s = snap.snapshot;
    return verifyProofs(env, net, s, body, {
      none: 'the Tacit chain held no notes at the snapshot',
      skew: 'the signed time is too far from now, check your clock and try again',
      count: 'opening a proposal',
      bound: 'the proof was not made for this proposal, address, snapshot and time',
      deposit: 'a weight proof cannot carry a deposit',
      spent: 'a note was spent by the snapshot, so it does not count',
      check: () => null,
      body: (issued, exitShares) => govChainProposeBodyBytes({ chain: s.chain, id: bindId, issued, exitShares }),
    });
  }

  // Every rule a set of proofs must hold against a snapshot `s`. `w` is what differs between a vote and an opening: its words and its signed body.
  async function verifyProofs(env, net, s, body, w) {
    if (!s.note_root || !s.leaves) return fail(403, w.none);
    const now = nowS(), issued = body.issued;
    if (!Number.isSafeInteger(issued) || Math.abs(now - issued) > GOV_CHAIN_SKEW_S) return fail(400, w.skew);
    const proofs = body.proofs;
    if (!Array.isArray(proofs) || proofs.length < 1 || proofs.length > GOV_CHAIN_MAX_PROOFS) return fail(400, `${w.count} carries 1 to ${GOV_CHAIN_MAX_PROOFS} proofs`);
    const bad = w.check();
    if (bad) return bad;
    const root = BigInt(s.note_root), asset = BigInt(s.asset), minTier = tiers[0];
    const seen = new Set(), nfs = [], plan = [];
    let weight = 0n, topTier = 0n;
    for (const [i, pr] of proofs.entries()) {
      const at = `proof ${i + 1}`;
      if (!pr || typeof pr !== 'object') return fail(400, `${at}: malformed`);
      if (!canon(String(pr.tier))) return fail(400, `${at}: tier must be a whole number`);
      const tier = BigInt(pr.tier);
      if (!tiers.some((t) => t === tier)) return fail(403, `${at}: ${tier} is not a recognised tier`);
      if (tier < minTier) return fail(403, `${at}: tier below the minimum`);
      if (!Array.isArray(pr.publics) || pr.publics.length !== 12 || !pr.publics.every((x) => canon(x))) return fail(400, `${at}: publics must be 12 whole numbers`);
      const P = pr.publics.map((x) => BigInt(x));
      if (P.some((x) => x >= P_FR)) return fail(400, `${at}: a public is not a field element`);
      if (typeof pr.proof !== 'string' || !/^(0x)?[0-9a-fA-F]+$/.test(pr.proof) || pr.proof.replace(/^0x/, '').length !== GOV_CHAIN_PROOF_LEN * 2) return fail(400, `${at}: proof must be ${GOV_CHAIN_PROOF_LEN} bytes`);
      const ex = pr.exit || {};
      if (!canon(String(ex.v)) || !canon(String(ex.r))) return fail(400, `${at}: exit opening malformed`);
      const v = BigInt(ex.v), r = BigInt(ex.r);
      if (v <= 0n || v >= U64) return fail(400, `${at}: exit shares out of range`);
      if (r <= 0n || r >= L_BJJ) return fail(400, `${at}: exit blinding out of range`);
      // publics: root, bodyHash, asset, nf0, nf1, outLeaf0..2, exitC.x, exitC.y, depC.x, depC.y
      if (P[0] !== root) return fail(403, `${at}: proved against a root other than the snapshot's`);
      let want;
      try { want = zkBodyHash(w.body(issued, v)); } catch (e) { return fail(400, `${at}: ${e.message}`); }
      if (P[1] !== want) return fail(403, `${at}: ${w.bound}`);
      if (P[2] !== asset) return fail(403, `${at}: not TAC`);
      if (!publicsAcceptable({ nf: [P[3], P[4]] })) return fail(403, `${at}: the notes' nullifiers are empty, repeated or outside the field`);
      if (P[10] !== BJJ_IDENTITY[0] || P[11] !== BJJ_IDENTITY[1]) return fail(403, `${at}: ${w.deposit}`);
      const c = pedersenBJJ(v, r);
      if (c[0] !== P[8] || c[1] !== P[9]) return fail(403, `${at}: the exit does not open to the shares claimed`);
      if (v < govChainNeedShares(tier, s.pool, s.shares)) return fail(403, `${at}: ${v} shares are worth less than ${tier} at the snapshot`);
      for (const nfv of [P[3], P[4]]) {
        if (nfv === 0n) continue;
        const nf = hex32(nfv);
        if (seen.has(nf)) return fail(403, `${at}: a note appears twice in this ballot`);
        seen.add(nf); nfs.push(nf);
      }
      plan.push({ tier, pr, P });
      weight += tier; if (tier > topTier) topTier = tier;
    }
    // unspent at the snapshot: the index has every nullifier a block up to the snapshot spent, at the height it did
    for (const nf of nfs) {
      let h = null;
      try { h = await env.REGISTRY_KV.get(nfKey(net, nf)); } catch { return fail(502, 'the nullifier index could not be read, try again'); }
      if (h !== null && Number(h) <= s.height) return fail(403, w.spent);
    }
    // the proofs last, once everything cheap has held
    for (const [i, x] of plan.entries()) {
      let ok;
      try { ok = await verify(env, { proof: hexToBytes(x.pr.proof.replace(/^0x/, '')), publics: x.P.map(String) }); } catch { return fail(502, 'the proof could not be checked just now, try again'); }
      if (ok === null) return fail(501, 'chain voting is not enabled here');
      if (ok !== true) return fail(403, `proof ${i + 1}: the proof does not verify`);
    }
    return { ok: true, weight, tier: topTier, nfs: nfs.slice().sort(), proofs: plan.map((x) => ({ tier: x.tier.toString(), proof: x.pr.proof.replace(/^0x/, ''), publics: x.P.map(String), exit: { v: String(x.pr.exit.v), r: String(x.pr.exit.r) } })), snapshot: s };
  }

  // the label a chain vote shows: not a key, a hash of its smallest nullifier
  const voterLabel = (nfs) => 'note-' + bytesToHex(sha256(hexToBytes(nfs[0].replace(/^0x/, '')))).slice(0, 16);

  return { enabled, snapshotFor, verifyBallot, verifyOpening, advance, voterLabel, loadIndex };
}
