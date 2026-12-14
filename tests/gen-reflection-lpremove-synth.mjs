#!/usr/bin/env node
// Build a full-scan reflection input around a SYNTHETIC T_LP_REMOVE (0x2E): the LP burns one detected
// LP-share note (netting to share_amount under the share-burn kernel) and withdraws the proportional
// (delta_a, delta_b); the reflection guest onboards BOTH withdrawn notes + draws down reserves/shares, and
// MUST land on the JS assembler's newDigest — the reflect-exec guest↔JS digest-parity check for the lp_remove
// fold (canonical-pair pool lookup, multi-input share-burn kernel, two recv openings, reserve/share drawdown).
//   node tests/gen-reflection-lpremove-synth.mjs > /tmp/lpremove-reflect-input.json

import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { computeTxid, computeMerkleRoot, mineHeader, varint, cat, makeCoinbaseForEnvTx } from './btc-mini.mjs';
import { lpRemoveKernelSig } from './_swapvar-kernel.mjs';
import { assertSpendable } from './_reflection-spendable.mjs';

const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const be = (n, len = 32) => Uint8Array.from(Buffer.from(BigInt(n).toString(16).padStart(len * 2, '0'), 'hex'));
const hb = (h) => Buffer.from(h.replace(/^0x/, ''), 'hex');

const ASSET_A = '0x' + 'a1'.repeat(32), ASSET_B = '0x' + 'b2'.repeat(32), POOL_ID = '0x' + '2e'.repeat(32); // a1 < b2 → canonical (A,B)
const ZERO_OWNER = '0x' + '00'.repeat(32);
const BLOCK_HEIGHT = 314000;
// LPREMOVE_SCENARIO=wpkh-recv pays both withdrawn notes to P2WPKH outputs, as the app builds a remove (their authority is the zero key).
// LPREMOVE_SCENARIO=dust burns a share so small that a leg of the payout rounds to nothing: the shares come back at vout 2 and the pool does not move.
const SCENARIO = process.env.LPREMOVE_SCENARIO || 'accept';
const REFUND_NONP2TR = SCENARIO === 'refund-nonp2tr', WPKH_RECV = SCENARIO === 'wpkh-recv', DUST_LEG = SCENARIO === 'dust';
const reserveA = 1000000n, reserveB = 2000000n, totalShares = DUST_LEG ? 3000000n : 1000000n, shareAmount = DUST_LEG ? 1n : 100000n;
const deltaA = DUST_LEG ? 1n : (reserveA * shareAmount) / totalShares, deltaB = DUST_LEG ? 1n : (reserveB * shareAmount) / totalShares; // 100000, 200000 (declared)
const rShare = 0x5151n, rRecvA = 0xA1A1n, rRecvB = 0xB2B2n;
const seedTxid = Buffer.alloc(32, 0x2e), seedVout = 0;

const lpAsset = pool.ammDeriveLpAssetId(POOL_ID);
const shareXY = pool.commitXY(shareAmount, rShare);            // the burned LP-share note (live)
const recvA = pool.compressXY(...Object.values(pool.commitXY(deltaA, rRecvA)));
const recvB = pool.compressXY(...Object.values(pool.commitXY(deltaB, rRecvB)));
// vout-2 share-refund destination (bound into the kernel; the note is re-minted here only on the zero-leg
// branch — this fixture is an accept case, so vout 2 is present-but-unused, still P2TR + kernel-bound).
// LPREMOVE_SCENARIO=refund-nonp2tr makes vout 2 a P2WPKH output. Its authority reads as the zero key (the kernel
// signs that), and the fold declines the whole remove because a refund note there would be unspendable: the
// check runs before the accept-vs-refund branch, so the pool is untouched and no withdrawal note is onboarded.
const RECV_REFUND_XONLY = REFUND_NONP2TR ? '00'.repeat(32) : 'e2'.repeat(32);
const kernelSig = lpRemoveKernelSig({ poolIdHex: POOL_ID, shareAmount, deltaA, deltaB, recvAHex: recvA, recvBHex: recvB, lpOutpoints: [['0x' + seedTxid.toString('hex'), seedVout]], refundDestXonlyHex: '0x' + RECV_REFUND_XONLY }, rShare);

// 0x2E envelope (687 bytes): op ‖ asset_a ‖ asset_b ‖ share_amount(8) ‖ delta_a(8) ‖ delta_b(8) ‖
// recv_a_secp(33) ‖ recv_a worker fields(32+169) ‖ recv_b_secp(33) ‖ recv_b worker fields(32+169) ‖
// kernel_sig(64) ‖ r_recv_a(32) ‖ r_recv_b(32) ‖ proofLen(2)=0. The two opening blindings are ON-CHAIN
// (option a) — the guest parses them; only the fold-relevant fields are non-zero (the rest are worker range/sigma).
const envelope = cat([
  [0x2E], hb(ASSET_A), hb(ASSET_B), u64le(shareAmount), u64le(deltaA), u64le(deltaB),
  hb(recvA), Buffer.alloc(32), Buffer.alloc(169),
  hb(recvB), Buffer.alloc(32), Buffer.alloc(169),
  Buffer.from(kernelSig), be(rRecvA, 32), be(rRecvB, 32), Buffer.alloc(2),
]);
const tapscript = cat([[0x20], Buffer.alloc(32), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], [0x4d], Buffer.from([envelope.length & 0xff, (envelope.length >> 8) & 0xff]), envelope, [0x68]]);
// The envelope rides vin0's 3-item script-path witness, while the burned LP-share note is a SEPARATE key-path
// input (vin1): note_spends_bind_outputs requires every note-spend to be a single-item key-path spend
// (SIGHASH_DEFAULT = ALL), which the envelope's script-path witness can never be. Sharing one input makes the
// destination binding unsatisfiable and the fold a silent no-op.
const envTxid = Buffer.alloc(32, 0x2c);
const inEnv = cat([envTxid, u32le(0), [0x00], [0xfd, 0xff, 0xff, 0xff]]);
const inShare = cat([seedTxid, u32le(seedVout), [0x00], [0xfd, 0xff, 0xff, 0xff]]);
const witEnv = cat([[0x03], [0x40], Buffer.alloc(0x40), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]);
const witKp = cat([[0x01], [0x40], Buffer.alloc(0x40)]); // note-spend: 64-byte key-path sig (SIGHASH_DEFAULT = ALL)
// The two withdrawn notes land at recvA @vout 0, recvB @vout 1 (0x2E carries its envelope in the witness) —
// P2TR outputs so the FORMED recv notes carry real x-only spend authorities.
const RECV_A_XONLY = 'e0'.repeat(32), RECV_B_XONLY = 'e1'.repeat(32);
const p2trOut = (xonlyHex) => cat([u64le(0), [0x22], [0x51, 0x20], Buffer.from(xonlyHex, 'hex')]);
// THREE outputs: recvA @0, recvB @1, share-refund @2 (P2TR, kernel-bound; onboarded only on the zero-leg branch).
const wpkhOut = (b) => cat([u64le(0), [0x16], [0x00, 0x14], Buffer.alloc(20, b)]);
const recvOutA = WPKH_RECV ? wpkhOut(0xe0) : p2trOut(RECV_A_XONLY), recvOutB = WPKH_RECV ? wpkhOut(0xe1) : p2trOut(RECV_B_XONLY);
const RECV_A_KEY = WPKH_RECV ? '00'.repeat(32) : RECV_A_XONLY, RECV_B_KEY = WPKH_RECV ? '00'.repeat(32) : RECV_B_XONLY;
const refundOut = REFUND_NONP2TR ? cat([u64le(0), [0x16], [0x00, 0x14], Buffer.alloc(20, 0xe2)]) : p2trOut(RECV_REFUND_XONLY);
const tx = cat([[0x02, 0x00, 0x00, 0x00], [0x00, 0x01], varint(2), inEnv, inShare, [0x03], recvOutA, recvOutB, refundOut, witEnv, witKp, Buffer.alloc(4)]);
const txid = computeTxid(tx);
const { coinbaseSpec, cbTxid } = makeCoinbaseForEnvTx(tx);
const header = mineHeader(computeMerkleRoot([cbTxid, txid]));

// Seed the prior: the C0-backed pool + the LP's burned LP-share note (a live UTXO of the pool's LP-share asset).
const state = pool.makeScanReflectionState();
state.setHeight(BLOCK_HEIGHT - 1);
state.pools.load([{ poolId: POOL_ID, assetA: ASSET_A, assetB: ASSET_B, reserveA: reserveA.toString(), reserveB: reserveB.toString(), totalShares: totalShares.toString(), c0Backed: true, feeBps: 0, protocolFeeBps: 0, kLast: (reserveA * reserveB).toString(), protocolFeeAccrued: '0' }]);
const coords = new Map();
const inOutpoint = pool.outpointKey('0x' + seedTxid.toString('hex'), seedVout);
state.foldOutput(pool.leaf(lpAsset, shareXY.cx, shareXY.cy, ZERO_OWNER), inOutpoint, pool.commitmentHash(shareXY.cx, shareXY.cy), lpAsset);
coords.set(inOutpoint.toLowerCase(), { cx: shareXY.cx, cy: shareXY.cy });

const txSpec = {
  txData: '0x' + tx.toString('hex'),
  txid: '0x' + Buffer.from(txid).toString('hex'),
  vins: [{ prevTxid: '0x' + seedTxid.toString('hex'), vout: seedVout }],
  env: {
    type: 'lp_remove', assetA: ASSET_A, assetB: ASSET_B, shareAmount: shareAmount.toString(),
    deltaA: deltaA.toString(), deltaB: deltaB.toString(), recvASecp: recvA, recvBSecp: recvB,
    rRecvA: '0x' + Buffer.from(be(rRecvA, 32)).toString('hex'), rRecvB: '0x' + Buffer.from(be(rRecvB, 32)).toString('hex'),
    kernelSig: '0x' + Buffer.from(kernelSig).toString('hex'),
  },
};
const poolsRoot0 = state.pools.root(); // pre-fold pool-registry root — must change if the fold actually ran
const input = await pool.assembleReflectionScanInput(state, {
  anchorHeight: BLOCK_HEIGHT, headers: ['0x' + Buffer.from(header).toString('hex')], blocks: [{ txs: [coinbaseSpec, txSpec] }],
}, coords);

const _t1 = input.blocks[0].txs[1];
console.error('DBG openings=', JSON.stringify(_t1.openings), 'lpRemove=', JSON.stringify(_t1.lpRemove));
const lr = input.blocks[0].txs[1].lpRemove;
const p = state.pools.get(POOL_ID);
console.error(`lp_remove: share=${shareAmount} dA=${deltaA} dB=${deltaB} folded=${!!lr} reservesPost=A:${p.reserveA} B:${p.reserveB} sharesPost=${p.totalShares} newDigest=${input.newDigest}`);
if (REFUND_NONP2TR) {
  const fa0 = pool.commitXY(deltaA, rRecvA);
  const leafA0 = pool.btcNoteLeaf(ASSET_A, fa0.cx, fa0.cy, '0x' + RECV_A_XONLY);
  if (state.pools.root() !== poolsRoot0) { console.error('FATAL: a remove with a non-P2TR refund output moved the pool'); process.exit(1); }
  if (state._acc.notes.leaves.some((l) => pool.hx(l).toLowerCase() === leafA0.toLowerCase())) { console.error('FATAL: a declined remove onboarded a withdrawal note'); process.exit(1); }
} else if (DUST_LEG) {
  if (state.pools.root() !== poolsRoot0) { console.error('FATAL: a remove with a leg that pays nothing moved the pool'); process.exit(1); }
  const back = pool.commitXY(shareAmount, rRecvA);
  const leaf = pool.btcNoteLeaf(lpAsset, back.cx, back.cy, '0x' + RECV_REFUND_XONLY);
  if (!state._acc.notes.leaves.some((l) => pool.hx(l).toLowerCase() === leaf.toLowerCase())) { console.error('FATAL: the burned shares did not come back at vout 2'); process.exit(1); }
} else {
  if (!lr) { console.error('FATAL: lp_remove was not folded (a gate failed) — fixture would not validate'); process.exit(1); }
  // Anti-false-pass: a fold-object is set even on a skip path, so assert the pool registry ACTUALLY changed
  // (reserves drawn down). A both-skip would leave it unchanged and digest-match trivially.
  if (state.pools.root() === poolsRoot0 || BigInt(p.reserveA) !== reserveA - deltaA || BigInt(p.totalShares) !== totalShares - shareAmount) {
    console.error('FATAL: lp_remove did not mutate the pool as expected (fold skipped — would be a both-skip false pass)'); process.exit(1);
  }
  // Both withdrawn notes are FORMED from the recomputed payout under the on-chain blindings, at the vout-0/1 keys.
  const fa = pool.commitXY(deltaA, rRecvA), fb = pool.commitXY(deltaB, rRecvB);
  const leafA = pool.btcNoteLeaf(ASSET_A, fa.cx, fa.cy, '0x' + RECV_A_KEY), leafB = pool.btcNoteLeaf(ASSET_B, fb.cx, fb.cy, '0x' + RECV_B_KEY);
  const has = (lf) => state._acc.notes.leaves.some((l) => pool.hx(l).toLowerCase() === lf.toLowerCase());
  if (!has(leafA) || !has(leafB)) { console.error('FATAL: FORMED recv leaves not onboarded at vout 0/1'); process.exit(1); }
}
await assertSpendable({ pool, state, coords, header, tx: txSpec, height: BLOCK_HEIGHT, vouts: REFUND_NONP2TR ? [] : DUST_LEG ? [2] : [0, 1] });   // both withdrawn notes, or the shares handed back
console.log(JSON.stringify(input));
