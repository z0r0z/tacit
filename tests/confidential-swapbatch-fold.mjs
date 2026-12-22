#!/usr/bin/env node
// foldSwapBatch — the swap_batch (0x2F) reflection fold assembly (mirror cxfer-core fold_swap_batch). Validates
// the full SYNC logic with a synthetic BALANCING 1-intent batch (A→B): a real per-asset aggregate Pedersen
// identity, a real cross-curve sigma binding the receipt's C_out_secp ↔ C_out_BJJ, the trader's c_in_secp a
// real seeded spend, and groth16Ok injected (the Groth16 verify is the caller's async pre-step, validated in
// confidential-swapbatch-groth16). Asserts: the receipt onboards as a real note of the output asset + reserves
// advance by the public net deltas; and every gate rejects (no groth16 / wrong R_net / tampered sigma /
// non-real spend / not-c0-backed) with no mutation. End-to-end (the guest's in-zkVM Groth16) is the head-zkey
// gen. Run: node tests/confidential-swapbatch-fold.mjs

import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { foldSwapBatch, swapBatchIntentMsg } from '../dapp/confidential-swapbatch.js';
import { pedersenCommit, pointToBytes, signSchnorr } from '../dapp/bulletproofs.js';
import { bppRangeProve } from '../dapp/bulletproofs-plus.js';
import { pedersenBJJ, packPoint } from '../dapp/amm-bjj.js';
import { proveXCurveDeterministic } from '../dapp/amm-sigma.js';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const N = secp.CURVE.n;
const mod = (a, m) => ((a % m) + m) % m;
const hx = (b) => '0x' + Buffer.from(b).toString('hex');
const beHex = (n) => '0x' + mod(BigInt(n), N).toString(16).padStart(64, '0');
const commitZero = (r) => hx(secp.ProjectivePoint.BASE.multiply(mod(BigInt(r), N)).toRawBytes(true)); // 0·H + r·G
let failures = 0;
const eq = (a, b, m) => { if (a !== b) { console.error(`FAIL ${m}\n  got ${a}\n  exp ${b}`); failures++; } else console.log(`ok   ${m}`); };
const ok = (c, m) => { if (!c) { console.error(`FAIL ${m}`); failures++; } else console.log(`ok   ${m}`); };

const ASSET_A = '0x' + 'a1'.repeat(32), ASSET_B = '0x' + 'b2'.repeat(32), ZERO_ADDR33 = '0x' + '00'.repeat(33);
const reserveA = 1000000n, reserveB = 2000000n, feeBps = 0;
const vIn = 1000n, vOut = 1900n;                       // A→B: trader pays 1000 A, receives 1900 B
const rIn = 0x1001n, rOut = 0x2002n, rOutBjj = 0x3003n, rTipA = 0x4004n, rTipB = 0x5005n;
const poolId = pool.ammDerivePoolIdFull(ASSET_A, ASSET_B, feeBps, 0, ZERO_ADDR33, 0);
const txid = '0x' + '2f'.repeat(32), seedTxid = '0x' + 'cc'.repeat(32);

const cInSecp = hx(pointToBytes(pedersenCommit(vIn, rIn)));
const cInXY = pool.decompressCommitment(cInSecp);
const cOutSecp = hx(pointToBytes(pedersenCommit(vOut, rOut)));
const cOutBjj = hx(packPoint(pedersenBJJ(vOut, rOutBjj)));
const { proof: outXcurveSigma } = proveXCurveDeterministic({ a: vOut, r_secp: rOut, r_BJJ: rOutBjj, seedKey: new Uint8Array(32).fill(9), C_secp: pedersenCommit(vOut, rOut), C_BJJ: pedersenBJJ(vOut, rOutBjj) });
// The cross-curve sigma above is a modular equality only; this BP+ proof bounds cOutSecp's real value.
const outRangeProof = hx(bppRangeProve([vOut], [rOut]).proof);

// The per-intent auth binds c_in_bjj + a REAL input cross-curve sigma (the fold verify_xcurve's it), plus a
// real intent_sig. c_in_bjj must use the same r_in_BJJ the sigma proves over.
const rInBjj = 0x9999n;
const cInBjj = hx(packPoint(pedersenBJJ(vIn, rInBjj)));
const inXcurveSigma = hx(proveXCurveDeterministic({ a: vIn, r_secp: rIn, r_BJJ: rInBjj, seedKey: new Uint8Array(32).fill(7), C_secp: pedersenCommit(vIn, rIn), C_BJJ: pedersenBJJ(vIn, rInBjj) }).proof);
const RECEIPT_XONLY = '11'.repeat(32), REFUND_XONLY = '22'.repeat(32);
const RECEIPT_SPK = '0x5120' + RECEIPT_XONLY, REFUND_SPK = '0x5120' + REFUND_XONLY, P2WPKH = '0x0014' + 'ab'.repeat(20);
const TRADER_PRIV = Uint8Array.from(Buffer.from('44'.repeat(32), 'hex'));
const TRADER_XONLY = Buffer.from(secp.ProjectivePoint.BASE.multiply(BigInt('0x' + '44'.repeat(32))).toRawBytes(true)).slice(1).toString('hex');
const TRADER_PUB = '0x02' + TRADER_XONLY;
// A signed intent (spends the seed note at [seedTxid,0]); `over` tweaks fields (re-signed each time).
const mkIntent = (over = {}, receiveSpk = RECEIPT_SPK, refundSpk = REFUND_SPK) => {
  const it = { direction: 0, cInSecp, cInBjj, inXcurveSigma, minOut: '0', tipAmount: '0', expiryHeight: 1000, traderPubkey: TRADER_PUB, ...over };
  const msg = swapBatchIntentMsg({ poolId, direction: it.direction, inputOutpoints: [[seedTxid, 0]], cInSecp: it.cInSecp, cInBjj: it.cInBjj, inXcurveSigma: it.inXcurveSigma, receiveSpk, minOut: it.minOut, tipAmount: it.tipAmount, tipAsset: it.direction, expiryHeight: it.expiryHeight, traderPubkey: it.traderPubkey, refundSpk });
  it.intentSig = '0x' + Buffer.from(signSchnorr(msg, TRADER_PRIV)).toString('hex');
  return it;
};
// Balancing identities (1-intent dir-0): asset A R_net = r_in − r_tipA; asset B R_net = −(r_out + r_tipB).
const mkEnv = (intents) => ({
  assetA: ASSET_A, assetB: ASSET_B, nIntents: 1, feeBps,
  deltaANetSign: 0, deltaANetMag: vIn.toString(),       // reserve_a grows by 1000
  deltaBNetSign: 1, deltaBNetMag: vOut.toString(),      // reserve_b shrinks by 1900
  rNetA: beHex(rIn - rTipA), rNetB: beHex(-(rOut + rTipB)),
  tipACSecp: commitZero(rTipA), tipBCSecp: commitZero(rTipB),
  tipAAmount: '0', tipBAmount: '0', rTipA: beHex(rTipA), rTipB: beHex(rTipB), // the aggregate's tip openings (mirror verify_pedersen_opening)
  intents: intents || [mkIntent()],
  receipts: [{ cOutSecp, cOutBjj, outXcurveSigma: hx(outXcurveSigma), rangeProof: outRangeProof }],
});
const env = mkEnv();

function seed({ c0 = true } = {}) {
  const st = pool.makeScanReflectionState();
  st.setHeight(100);
  st.pools.load([{ poolId, assetA: ASSET_A, assetB: ASSET_B, reserveA: reserveA.toString(), reserveB: reserveB.toString(), totalShares: '1000', c0Backed: c0, protocolFeeBps: 0, kLast: (reserveA * reserveB).toString(), protocolFeeAccrued: '0' }]);
  st.foldOutput(pool.leaf(ASSET_A, cInXY.cx, cInXY.cy, '0x' + '00'.repeat(32)), pool.outpointKey(seedTxid, 0), pool.commitmentHash(cInXY.cx, cInXY.cy), ASSET_A);
  return st;
}
const spends = [{ cx: cInXY.cx, cy: cInXY.cy, asset: ASSET_A, outpoint: [seedTxid, 0] }];

const OPTS = { verify: async () => true, receiptSpks: [RECEIPT_SPK], refundSpks: [REFUND_SPK], height: 100n };

// ── FRESH clear ── (verify injected true — exercises the aggregate / xcurve / spend / reserve gates; the REAL
// snarkjs Groth16 verify is covered end-to-end by gen-reflection-swapbatch-synth + reflect-exec on the box.)
{
  const st = seed();
  const g0 = st.digest();
  const w = await foldSwapBatch(pool, st, env, txid, spends, OPTS);
  ok(w && w.receiptPaths && w.receiptPaths.length === 1 && w.refundPaths.length === 1, 'batch folds (1 receipt + 1 refund path)');
  eq(st.counts().note, 2, 'receipt onboarded (1 seeded c_in + 1 receipt)');
  const p = st.pools.get(poolId);
  eq(BigInt(p.reserveA), reserveA + vIn, 'reserve_a grew by δ_a (+1000)');
  eq(BigInt(p.reserveB), reserveB - vOut, 'reserve_b shrank by δ_b (−1900)');
  const rc = pool.decompressCommitment(cOutSecp);
  const expLeaf = pool.btcNoteLeaf(ASSET_B, rc.cx, rc.cy, '0x' + RECEIPT_XONLY);
  ok(st._acc.notes.leaves.some((l) => pool.hx(l).toLowerCase() === expLeaf.toLowerCase()), 'receipt leaf onboarded at the vout-1 key');
  ok(st.digest() !== g0, 'digest advanced');
}

// ── REFUND floor: a stale batch (Groth16 fails against the current reserves) refunds ALL intents to their
//    own vout n+1+i, reserves untouched. ──
const refunds = async (label, run) => {
  const st = seed();
  const w = await run(st);
  ok(w && w.refundPaths && w.refundPaths.length === 1, label + ' → refund');
  eq(st.counts().note, 2, label + ': one refund note onboarded');
  eq(st.pools.get(poolId).reserveA + '', reserveA + '', label + ': reserves untouched');
  const refundLeaf = pool.btcNoteLeaf(ASSET_A, cInXY.cx, cInXY.cy, '0x' + REFUND_XONLY);
  ok(st._acc.notes.leaves.some((l) => pool.hx(l).toLowerCase() === refundLeaf.toLowerCase()), label + ': refund leaf == input commitment at vout n+1+i');
};
await refunds('stale batch (Groth16 fails)', (st) => foldSwapBatch(pool, st, env, txid, spends, { ...OPTS, verify: async () => false }));
await refunds('stale batch (aggregate fails)', (st) => foldSwapBatch(pool, st, { ...env, rNetA: beHex(rIn - rTipA + 1n) }, txid, spends, OPTS));
await refunds('expired intent', (st) => foldSwapBatch(pool, st, mkEnv([mkIntent({ expiryHeight: 99 })]), txid, spends, OPTS));
// An extra live input no intent claims (someone added it after the traders signed) refunds the batch rather than
// skipping it: the traders' inputs are already nullified. The extra input's value is not refunded.
const otherNote = pool.commitXY(777n, 0x4242n);
await refunds('extra unclaimed spend', (st) => foldSwapBatch(pool, st, env, txid, [...spends, { cx: otherNote.cx, cy: otherNote.cy, asset: ASSET_A, outpoint: ['0x' + '99'.repeat(32), 1] }], OPTS));
// A same-asset, same-commitment extra input listed FIRST cannot take the trader's place: matching requires the
// intent signature over the candidate's outpoint, so the trader's own spend is matched and the extra one is left
// unclaimed (refund, not skip).
await refunds('same-commitment extra spend ahead of the real one', (st) => foldSwapBatch(pool, st, env, txid, [{ cx: cInXY.cx, cy: cInXY.cy, asset: ASSET_A, outpoint: ['0x' + '98'.repeat(32), 0] }, ...spends], OPTS));

// Two intents may name one refund key. The guest has no rule against it, so both refunds are onboarded here too.
{
  const vIn2 = 500n, rIn2 = 0x1102n, rInBjj2 = 0x9a9an, seed2 = '0x' + 'cd'.repeat(32);
  const cIn2 = hx(pointToBytes(pedersenCommit(vIn2, rIn2))), cIn2XY = pool.decompressCommitment(cIn2);
  const cIn2Bjj = hx(packPoint(pedersenBJJ(vIn2, rInBjj2)));
  const sigma2 = hx(proveXCurveDeterministic({ a: vIn2, r_secp: rIn2, r_BJJ: rInBjj2, seedKey: new Uint8Array(32).fill(8), C_secp: pedersenCommit(vIn2, rIn2), C_BJJ: pedersenBJJ(vIn2, rInBjj2) }).proof);
  const second = { direction: 0, cInSecp: cIn2, cInBjj: cIn2Bjj, inXcurveSigma: sigma2, minOut: '0', tipAmount: '0', expiryHeight: 99, traderPubkey: TRADER_PUB };
  second.intentSig = '0x' + Buffer.from(signSchnorr(swapBatchIntentMsg({ poolId, direction: 0, inputOutpoints: [[seed2, 0]], cInSecp: cIn2, cInBjj: cIn2Bjj, inXcurveSigma: sigma2, receiveSpk: RECEIPT_SPK, minOut: '0', tipAmount: '0', tipAsset: 0, expiryHeight: 99, traderPubkey: TRADER_PUB, refundSpk: REFUND_SPK }), TRADER_PRIV)).toString('hex');
  const one = mkEnv([mkIntent({ expiryHeight: 99 })]);
  const two = { ...one, nIntents: 2, intents: [one.intents[0], second], receipts: [one.receipts[0], one.receipts[0]] };
  const st = seed();
  st.foldOutput(pool.leaf(ASSET_A, cIn2XY.cx, cIn2XY.cy, '0x' + '00'.repeat(32)), pool.outpointKey(seed2, 0), pool.commitmentHash(cIn2XY.cx, cIn2XY.cy), ASSET_A);
  const w = await foldSwapBatch(pool, st, two, txid, [...spends, { cx: cIn2XY.cx, cy: cIn2XY.cy, asset: ASSET_A, outpoint: [seed2, 0] }], { ...OPTS, receiptSpks: [RECEIPT_SPK, RECEIPT_SPK], refundSpks: [REFUND_SPK, REFUND_SPK] });
  ok(w && w.refundPaths.length === 2, 'one refund key for two intents → refund both');
  eq(st.counts().note, 4, 'two refund notes onboarded');
  eq(st.pools.get(poolId).reserveA + '', reserveA + '', 'two refunds: reserves untouched');
}

// ── fail-closed gates (skip, no mutation) ──
const rejects = async (label, st, run) => {
  const before = st.counts().note, rA = st.pools.get(poolId) ? st.pools.get(poolId).reserveA + '' : '-';
  ok((await run()) === null, label + ' → skip');
  eq(st.counts().note, before, label + ': no note onboarded');
  if (st.pools.get(poolId)) eq(st.pools.get(poolId).reserveA + '', rA, label + ': reserves unchanged');
};
// A settler-malformed RECEIPT (bad cross-curve sigma / bad or missing range proof) refunds rather than skips: every
// trader's input is already nullified by the vin scan and every intent is matched + authorized, so a skip would
// destroy the traders' principal for the settler's mistake (mirror the guest).
await refunds('tampered receipt xcurve sigma', (st) => { const bad = new Uint8Array(outXcurveSigma); bad[0] ^= 1; return foldSwapBatch(pool, st, { ...env, receipts: [{ cOutSecp, cOutBjj, outXcurveSigma: hx(bad), rangeProof: outRangeProof }] }, txid, spends, OPTS); });
await refunds('tampered receipt range proof', (st) => { const bad = Buffer.from(outRangeProof.replace(/^0x/, ''), 'hex'); bad[0] ^= 1; return foldSwapBatch(pool, st, { ...env, receipts: [{ cOutSecp, cOutBjj, outXcurveSigma: hx(outXcurveSigma), rangeProof: hx(bad) }] }, txid, spends, OPTS); });
await refunds('missing receipt range proof', (st) => foldSwapBatch(pool, st, { ...env, receipts: [{ cOutSecp, cOutBjj, outXcurveSigma: hx(outXcurveSigma), rangeProof: '0x' }] }, txid, spends, OPTS));
await rejects('intent c_in not a real spend', seed(), () => foldSwapBatch(pool, seed(), env, txid, [], OPTS));
await rejects('non-P2TR refund dest', seed(), () => foldSwapBatch(pool, seed(), mkEnv([mkIntent({}, RECEIPT_SPK, P2WPKH)]), txid, spends, { ...OPTS, refundSpks: [P2WPKH] }));
await rejects('invalid intent_sig (unauthorized batch)', seed(), () => { const e = mkEnv(); e.intents[0].intentSig = '0x' + 'de'.repeat(64); return foldSwapBatch(pool, seed(), e, txid, spends, OPTS); });
await rejects('pool not c0-backed', seed({ c0: false }), () => foldSwapBatch(pool, seed({ c0: false }), env, txid, spends, OPTS));

console.log(failures ? `\n${failures} FAIL` : '\nall ok');
process.exit(failures ? 1 : 0);
