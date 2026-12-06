// The shielded pool decides a shield once, and a replay run at any later time must decide it the same way. So its input
// check (worker-relay/src/lib/btc-pool-transparent.js) rests on what Bitcoin holds, never on the reflection's current set,
// which loses a note once it is spent. A pool or farm output made after POOL_OUTPUT_TRACKED_AFTER is not a shield input,
// nor is a note with one in its history, nor one with a bridge step (a cross-out mint or a bound note) at any height; a wallet
// asks the same before it sends a shield.
//   node tests/shield-input-replay.test.mjs        (Node 22)

import assert from 'node:assert/strict';
import { keccak_256 } from '@noble/hashes/sha3';
import { makeBtcWallet } from '../dapp/bitcoin-taproot-wallet.js';
import { sha256, bytesToHex, hexToBytes } from '../dapp/vendor/tacit-deps.min.js';
import { G, SECP_N, modN, pedersenCommit, bigintToBytes32, signSchnorr } from '../dapp/bulletproofs.js';
import { encodeProtocolFeeClaim } from '../dapp/amm-envelope.js';
import { encodeCrossoutMint } from '../dapp/confidential-crossout-consumer.js';
import { loadTacit, makeShieldInputResolver, TransparentUnavailableError } from '../worker-relay/src/lib/btc-pool-transparent.js';
import * as rootSecp from '@noble/secp256k1';
import { makeBtcShieldedPool } from '../dapp/btc-shielded-pool.js';
import { HALO2_PROOF_LEN } from '../dapp/btc-pool-halo2-prover.js';
import { parseTx } from '../worker-relay/src/lib/btc-pool-chain.js';
import { openBtcPoolStore } from '../worker-relay/src/lib/btc-pool-store.js';
import { createIndexer } from '../worker-relay/src/btc-pool-indexer.js';
import { bpRangeAggProve } from './bulletproofs.mjs';

const te = (s) => new TextEncoder().encode(s);
const scalar = (tag) => (BigInt('0x' + bytesToHex(sha256(te(tag)))) % (SECP_N - 1n)) + 1n;
const xonly = (d) => G.multiply(modN(d)).toRawBytes(true).slice(1);
const C = (v, r) => pedersenCommit(v, r).toRawBytes(true);
const { prims: P } = makeBtcWallet({ priv: bigintToBytes32(scalar('wallet')), hrp: 'bc', fetchUtxos: async () => [], broadcastTx: async () => { throw new Error('offline'); }, fetchFeeRate: async () => 1 });

// Every read the validator makes outside the chain is answered here, or fails.
let answers = () => null;
const asked = [];
globalThis.fetch = async (input) => {
  const url = String(input?.url ?? input);
  asked.push(url);
  const body = answers(url);
  if (body == null) throw new Error('offline test: ' + url);
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
};
const tacit = await loadTacit('mainnet');

const CUTOFF = 978512, AFTER = CUTOFF + 88;
const chain = new Map(); // txid -> { raw, status, view }
let seq = 0;

function reveal({ payload, inputs = [], outputs, height }) {
  const d = scalar('signer' + seq);
  const script = P.encodeEnvelopeScript(xonly(d), payload);
  const leaf = P.tapLeafHash(script);
  const { Q_xonly, parity } = P.tweakedOutputKey(P.TAP_NUMS, leaf);
  const commitSpk = P.p2trScript(Q_xonly);
  const commitTxid = bytesToHex(sha256(te('commit' + seq++)));
  const tx = {
    version: 2, locktime: 0,
    inputs: [{ txid: commitTxid, vout: 0, sequence: 0xfffffffd, witness: [] }, ...inputs.map((i) => ({ txid: i.txid, vout: i.vout, sequence: 0xfffffffd, witness: [] }))],
    outputs: Array.from({ length: outputs }, () => ({ value: 546, script: P.p2trScript(xonly(scalar('owner'))) })),
  };
  const prevouts = [{ value: 2000, script: commitSpk }, ...inputs.map(() => ({ value: 546, script: P.p2trScript(xonly(scalar('owner'))) }))];
  tx.inputs[0].witness = [signSchnorr(P.tapSighash(tx, 0, prevouts, leaf, 0x00), bigintToBytes32(d)), script, P.controlBlock(P.TAP_NUMS, parity)];
  for (let k = 1; k < tx.inputs.length; k++) tx.inputs[k].witness = [signSchnorr(P.tapSighashKeyPath(tx, k, prevouts, 0x00), bigintToBytes32(scalar('owner')))];
  const txid = P.txid(tx);
  const status = { confirmed: true, block_height: height };
  chain.set(txid, {
    raw: P.serializeTx(tx), status,
    view: {
      txid, status,
      vin: tx.inputs.map((i) => ({ txid: i.txid, vout: i.vout, witness: i.witness.map(bytesToHex) })),
      vout: tx.outputs.map((o) => ({ scriptpubkey: bytesToHex(o.script), value: o.value })),
    },
  });
  return txid;
}

// A protocol-fee claim: a pool output whose own transaction names its asset and commitment.
function poolOutput(height, tag = 'a') {
  const r = scalar('claim' + tag + seq), value = 1000n, poolId = sha256(te('pool' + tag));
  const payload = encodeProtocolFeeClaim({ poolId, claimerPubkey: G.multiply(scalar('owner')).toRawBytes(true), feeBps: 30, claimAmount: value, claimCSecp: C(value, r), claimBlinding: bigintToBytes32(r), claimSig: new Uint8Array(64).fill(1) });
  const txid = reveal({ payload, outputs: 1, height });
  return { txid, vout: 0, value, r, commitment: C(value, r) };
}
function transfer(assetHex, from, height) {
  const r = scalar('xfer' + seq);
  const commitment = C(from.value, r);
  const { proof } = bpRangeAggProve([from.value], [r]);
  const asset = hexToBytes(assetHex);
  const msg = tacit.computeKernelMsg(asset, [{ txid: from.txid, vout: from.vout }], [commitment], 0n);
  const kernelSig = signSchnorr(msg, bigintToBytes32(modN(r - from.r)));
  const payload = tacit.encodeCXferPayload({ assetId: asset, kernelSig, outputs: [{ commitment, encryptedAmount: new Uint8Array(8) }], rangeproof: proof });
  const txid = reveal({ payload, inputs: [from], outputs: 1, height });
  return { txid, vout: 0, value: from.value, r, commitment };
}
function etch(height) {
  const r = scalar('etch' + seq), value = 5000n;
  const { proof } = bpRangeAggProve([value], [r]);
  const payload = tacit.encodeCEtchPayload({ ticker: 'TP', decimals: 0, commitment: C(value, r), rangeproof: proof, encryptedAmount: new Uint8Array(8) });
  const txid = reveal({ payload, outputs: 1, height });
  return { txid, vout: 0, value, r, asset: bytesToHex(tacit.assetIdFor(txid, 0)) };
}

const assetOf = async (note) => (await tacit.getParentEnvelopeData(tacit.txOutputEnvelope(chain.get(note.txid).view), note.vout, note.txid)).assetIdHex;
const commitmentHashOf = (commitment) => {
  const a = tacit.bytesToPoint(commitment).toAffine();
  const be = (n) => n.toString(16).padStart(64, '0');
  return bytesToHex(keccak_256(hexToBytes(be(a.x) + be(a.y))));
};
// The reflection's checked set as it stood at `height`, holding `notes`.
async function setAt(height, notes = []) {
  const held = new Map();
  for (const n of notes) held.set(`${n.txid}:${n.vout}`, { commitmentHash: commitmentHashOf(n.commitment), asset: await assetOf(n), authKey: '0'.repeat(64), bound: false });
  tacit._testSetTrackedNotes({ height, size: held.size, get: (t, v) => held.get(`${t}:${v}`) || null });
}

const resolver = () => makeShieldInputResolver({
  network: 'mainnet', exits: () => new Map(),
  esplora: { rawTx: async (id) => chain.get(id).raw, txStatus: async (id) => chain.get(id).status },
});
// 'note' | 'refused' | 'unknown'
async function verdict(n, height = AFTER + 50) {
  try { return (await resolver()(n.txid, n.vout, { height })) ? 'note' : 'refused'; }
  catch (e) { if (e instanceof TransparentUnavailableError) return 'unknown'; throw e; }
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// The set before the output, while it is unspent, after it is spent, and none at all.
async function atEverySet(n, held = [n]) {
  const seen = [];
  await setAt(AFTER - 10); seen.push(await verdict(n));
  await setAt(AFTER + 5, held); seen.push(await verdict(n));
  await setAt(AFTER + 500); seen.push(await verdict(n));
  tacit._testSetTrackedNotes(null); seen.push(await verdict(n));
  return seen;
}

test('a pool output made after the cutoff: the same verdict whatever the set holds, refused', async () => {
  assert.deepEqual(await atEverySet(poolOutput(AFTER)), ['refused', 'refused', 'refused', 'refused']);
});

test('a transfer out of one: the same, even while the set holds the transfer itself', async () => {
  const p = poolOutput(AFTER, 'b');
  const moved = transfer(await assetOf(p), p, AFTER + 1);
  assert.deepEqual(await atEverySet(moved), ['refused', 'refused', 'refused', 'refused']);
  assert.deepEqual(await atEverySet(moved, [p]), ['refused', 'refused', 'refused', 'refused']);
});

test('a record saying the pool accepted it changes nothing', async () => {
  const p = poolOutput(AFTER, 'c');
  answers = (url) => (url.includes('/amm/op-accepted') ? { accepted: true, since_height: 970000, scanned_height: AFTER + 1000 } : null);
  await setAt(AFTER + 5, [p]);
  assert.equal(await verdict(p), 'refused');
  answers = () => null;
});

test('a pool output up to the cutoff is decided as before, from the pool record, at every set', async () => {
  const p = poolOutput(CUTOFF, 'd');
  answers = (url) => (url.includes('/amm/op-accepted') ? { accepted: true, since_height: 970000, scanned_height: AFTER + 1000 } : null);
  assert.deepEqual(await atEverySet(p), ['note', 'note', 'note', 'note']);
  answers = () => null;
});

test('an ordinary transfer is a note at every set, from its own history', async () => {
  const e = etch(AFTER);
  const moved = transfer(e.asset, e, AFTER + 1);
  assert.deepEqual(await atEverySet(moved), ['note', 'note', 'note', 'note']);
});

test('the replay does not take the set\'s word for a note whose history does not hold', async () => {
  const e = etch(AFTER);
  const bad = transfer(e.asset, { ...e, value: e.value + 1n }, AFTER + 1);
  tacit.registerAsset({ assetIdHex: e.asset, ticker: 'TP', decimals: 0, etchTxid: e.txid, etchVout: 0 });
  await setAt(AFTER + 5, [bad]);
  assert.equal(await tacit.validateOutpoint(bad.txid, 0, new Map(), async (id) => chain.get(id)?.view || null), true, 'control: outside the replay the set is taken');
  assert.equal(await verdict(bad), 'refused');
});

test('a wallet check outside the replay still takes a tracked pool output from the set', async () => {
  const p = poolOutput(AFTER, 'e');
  await setAt(AFTER + 5, [p]);
  const fetchTx = async (id) => chain.get(id)?.view || null;
  assert.equal(await tacit.validateOutpoint(p.txid, 0, new Map(), fetchTx), true);
  await setAt(AFTER + 5);
  assert.equal(await tacit.validateOutpoint(p.txid, 0, new Map(), fetchTx), false);
});

test('before a shield is sent: refused for a pool output made after the cutoff and for what came from it, with the set holding them', async () => {
  const p = poolOutput(AFTER, 'f');
  const moved = transfer(await assetOf(p), p, AFTER + 1);
  const fetchTx = async (id) => chain.get(id)?.view || null;
  for (const n of [p, moved]) {
    await setAt(AFTER + 5, [n]);
    await assert.rejects(tacit.requireShieldInput(n.txid, n.vout, { fetchTx }), (e) => e.barred === 'pool' && /nothing was sent/.test(e.message));
  }
});

// Bridge steps: a cross-out mint (its own envelope) and a transfer into a bound note.
function crossOutMint(height) {
  const payload = encodeCrossoutMint({ assetId: '0x' + '11'.repeat(32), claimId: '0x' + String(++seq).padStart(64, '0'), cx: '0x' + '22'.repeat(32), cy: '0x' + '33'.repeat(32), owner: null });
  const txid = reveal({ payload, outputs: 1, height });
  const r = scalar('minted' + seq), value = 700n;
  return { txid, vout: 0, value, r, commitment: C(value, r) };
}
function boundTransfer(assetHex, from, height) {
  const r = scalar('bound' + seq), commitment = C(from.value, r);
  const { proof } = bpRangeAggProve([from.value], [r]);
  const asset = hexToBytes(assetHex);
  const msg = tacit.computeKernelMsg(asset, [{ txid: from.txid, vout: from.vout }], [commitment], 0n);
  const kernelSig = signSchnorr(msg, bigintToBytes32(modN(r - from.r)));
  const parts = [Uint8Array.of(0x39), sha256(te('some pool')), asset, kernelSig, Uint8Array.of(1), commitment, new Uint8Array(8), Uint8Array.of(proof.length & 0xff, proof.length >> 8), proof];
  const payload = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  parts.reduce((o, x) => { payload.set(x, o); return o + x.length; }, 0);
  const txid = reveal({ payload, inputs: [from], outputs: 1, height });
  return { txid, vout: 0, value: from.value, r, commitment };
}
const walletFetch = async (id) => chain.get(id)?.view || null;

test('before a shield is sent: an ordinary note passes, its whole history read, and the replay takes it', async () => {
  const e = etch(CUTOFF - 100);
  const old = transfer(e.asset, e, CUTOFF);
  const fresh = transfer(e.asset, old, AFTER);
  tacit.registerAsset({ assetIdHex: e.asset, ticker: 'TP', decimals: 0, etchTxid: e.txid, etchVout: 0 });
  const read = [];
  await tacit.requireShieldInput(fresh.txid, 0, { fetchTx: async (id) => { read.push(id); return walletFetch(id); } });
  assert.ok(read.includes(e.txid), 'the check reached the etch');
  assert.equal(await verdict(fresh), 'note');
});

test('before a shield is sent: a cross-out mint anywhere in the history refuses it, at any height, as the replay does', async () => {
  for (const height of [CUTOFF - 500, AFTER]) {
    const m = crossOutMint(height);
    const moved = transfer('11'.repeat(32), m, height + 1);
    for (const n of [m, moved]) {
      await assert.rejects(tacit.requireShieldInput(n.txid, n.vout, { fetchTx: walletFetch }), (e) => e.barred === 'bridge' && /nothing was sent/.test(e.message));
      assert.equal(await verdict(n), 'refused');
    }
  }
});

test('before a shield is sent: a bound note anywhere in the history refuses it, at any height, as the replay does', async () => {
  for (const height of [CUTOFF - 500, AFTER]) {
    const e = etch(height);
    tacit.registerAsset({ assetIdHex: e.asset, ticker: 'TP', decimals: 0, etchTxid: e.txid, etchVout: 0 });
    const bound = boundTransfer(e.asset, e, height + 1);
    const moved = transfer(e.asset, bound, height + 2);
    for (const n of [bound, moved]) {
      await assert.rejects(tacit.requireShieldInput(n.txid, n.vout, { fetchTx: walletFetch }), (x) => x.barred === 'bridge' && /nothing was sent/.test(x.message));
    }
    assert.equal(await verdict(moved), 'refused');
  }
});

// An airdrop claim's history runs through the notes that funded its drop.
function claimFrom(funding, assetHex, height) {
  const asset = hexToBytes(assetHex);
  const drop = tacit.encodeCDropPayload({ assetId: asset, capAmount: 100n, perClaim: 100n, merkleRoot: new Uint8Array(32), expiryHeight: 0, ticker: '', decimals: 0, assetInputCount: 1, kernelSig: new Uint8Array(64).fill(1) });
  const reveal_ = reveal({ payload: drop, inputs: [funding], outputs: 1, height });
  const r = scalar('dclaim' + seq);
  const payload = tacit.encodeCDClaimPayload({ assetId: asset, dropRevealTxid: hexToBytes(reveal_), commitment: C(100n, r), amount: 100n, blinding: bigintToBytes32(r) });
  return { txid: reveal({ payload, outputs: 1, height: height + 1 }), vout: 0 };
}

test('before a shield is sent: an airdrop claim is judged by what funded its drop', async () => {
  const clean = claimFrom(etch(CUTOFF - 100), '44'.repeat(32), CUTOFF - 99);
  await tacit.requireShieldInput(clean.txid, 0, { fetchTx: walletFetch });
  const bridged = claimFrom(crossOutMint(CUTOFF - 100), '11'.repeat(32), CUTOFF - 99);
  await assert.rejects(tacit.requireShieldInput(bridged.txid, 0, { fetchTx: walletFetch }), (e) => e.barred === 'bridge');
});

test('before a shield is sent: a history that cannot be read refuses it', async () => {
  const e = etch(AFTER);
  const moved = transfer(e.asset, e, AFTER + 1);
  const fetchTx = async (id) => (id === e.txid ? null : chain.get(id)?.view || null);
  await assert.rejects(tacit.requireShieldInput(moved.txid, 0, { fetchTx }), /could not check[^]*nothing was sent/);
});

// ── the replay itself, over synthetic blocks: real shield kernels and boundaries, the spend proof stubbed ──
const dsha = (b) => sha256(sha256(b));
const cat = (...a) => { const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { out.set(x, o); o += x.length; } return out; };
const u32 = (v) => Uint8Array.of(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
const root = (level) => { while (level.length > 1) { const next = []; for (let i = 0; i < level.length; i += 2) next.push(dsha(cat(level[i], level[i + 1] || level[i]))); level = next; } return level[0]; };
const BITS = 0x207fffff; // an easy proof-of-work limit, as the indexer's own tests use
function block(prevHash, height, txids) {
  const raws = txids.map((id) => chain.get(id).raw);
  const wtxids = raws.map(dsha);
  const commitment = dsha(cat(root([new Uint8Array(32), ...wtxids]), new Uint8Array(32)));
  const coinbase = P.serializeTx({
    version: 2, locktime: 0,
    inputs: [{ txid: '00'.repeat(32), vout: 0xffffffff, sequence: 0xffffffff, witness: [new Uint8Array(32)] }],
    outputs: [{ value: 0, script: cat(Uint8Array.of(0x6a), u32(height)) }, { value: 0, script: cat(Uint8Array.of(0x6a, 0x24, 0xaa, 0x21, 0xa9, 0xed), commitment) }],
  });
  const all = [coinbase, ...raws];
  const merkle = root(all.map((raw) => hexToBytes(parseTx(raw).tx.txid).reverse()));
  for (let nonce = 0; ; nonce++) {
    const header = cat(u32(0x20000000), hexToBytes(prevHash).reverse(), merkle, u32(1700000000 + height), u32(BITS), u32(nonce));
    const hash = dsha(header).reverse();
    if (BigInt('0x' + bytesToHex(hash)) <= BigInt(BITS & 0x7fffff) << BigInt(8 * ((BITS >>> 24) - 3))) {
      return { hash: bytesToHex(hash), raw: cat(header, Uint8Array.of(all.length), ...all) };
    }
  }
}

const pool = makeBtcShieldedPool({ secp: rootSecp, keccak256: keccak_256, sha256: (b) => sha256(b) });
const alice = pool.walletFromSeed(new Uint8Array(32).fill(1), 'mainnet');
function shield(note, assetHex, height) {
  const xy = pool.commitXY(note.value, note.r);
  const built = pool.buildShieldEnvelope({ asset: '0x' + assetHex, inputs: [{ txid: note.txid, vout: note.vout, value: note.value, blinding: note.r, Cx: xy.cx, Cy: xy.cy }], recipientAddress: alice.addressString, network: 'mainnet' });
  return reveal({ payload: pool.assembleShield(built, new Uint8Array(HALO2_PROOF_LEN).fill(1)), inputs: [note], outputs: 1, height });
}

test('replay: shields of a pool output and of what came from it are refused, an ordinary one is taken, and the pool is the same at every set', async () => {
  const e = etch(AFTER - 1);
  const plain = transfer(e.asset, e, AFTER);
  const p = poolOutput(AFTER, 'g'), q = poolOutput(AFTER, 'h');
  const lp = await assetOf(p), lq = await assetOf(q);
  const moved = transfer(lq, q, AFTER);
  const ids = [shield(plain, e.asset, AFTER + 1), shield(p, lp, AFTER + 1), shield(moved, lq, AFTER + 1)];
  const b = block('ff'.repeat(32), AFTER + 1, ids);
  const esplora = {
    tipHeight: async () => AFTER + 1, blockHash: async () => b.hash, rawBlock: async () => b.raw,
    rawTx: async (id) => chain.get(id).raw, txStatus: async (id) => chain.get(id).status,
  };
  const runs = [];
  for (const [height, held] of [[AFTER - 10, []], [AFTER, [p, moved]], [AFTER + 500, []], [null, []]]) {
    if (height == null) tacit._testSetTrackedNotes(null); else await setAt(height, held);
    const store = openBtcPoolStore(':memory:');
    const ix = createIndexer({ store, esplora, verifier: { enabled: true, verify: async () => true }, network: 'mainnet', startHeight: AFTER + 1, chain: { powLimitBits: BITS, checkpoint: null }, log: () => {} });
    await ix.syncOnce().catch(() => {});
    runs.push({ tip: ix.state.tip, halted: ix.halted?.reason ?? null, leaves: ix.state.tree.size, taken: ids.map((id) => !!store.envelopes(id)[0]?.accepted) });
  }
  for (const r of runs) assert.deepEqual(r, { tip: AFTER + 1, halted: null, leaves: 1, taken: [true, false, false] });
});

let failed = 0;
for (const [name, fn] of tests) {
  try { await fn(); console.log(`  ok - ${name}`); }
  catch (e) { failed++; console.log(`  FAIL - ${name}\n    ${String(e?.message || e).split('\n').join('\n    ')}`); }
  finally { answers = () => null; tacit._testSetTrackedNotes(null); }
}
console.log(`\n${tests.length - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
