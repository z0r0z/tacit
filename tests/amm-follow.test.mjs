// The follow gate: a scripted run of swaps on one pool through the JS reflection mirror (the same fold the guest proves), then the same
// transactions through amm-follow's replay. The record must reach exactly the mirror's pool, and each swap's outcome must be the one the
// mirror onboarded: filled both ways, a swap the pool returns, and a swap whose input reflection does not track (nothing comes back).
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { signSchnorr } from '../dapp/bulletproofs.js';
import { bppRangeProve } from '../dapp/bulletproofs-plus.js';
import { computeTxid, computeMerkleRoot, mineHeader, varint, cat, makeCoinbaseForEnvTx } from './btc-mini.mjs';
import { swapVarKernelSig } from './_swapvar-kernel.mjs';
import { ammFollowReplay, ammFollowMatch, ammFollowCheck } from '../worker/src/amm-follow.js';

const worker = await import('../worker/src/index.js');
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
let pass = 0, fail = 0;
const ok = (c, m, d = '') => { if (c) { pass++; console.log('  PASS ', m); } else { fail++; console.log('  FAIL ', m, d); } };

const be = (n, len = 32) => Uint8Array.from(Buffer.from(BigInt(n).toString(16).padStart(len * 2, '0'), 'hex'));
const u16le = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xffff); return b; };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const hb = (h) => Buffer.from(String(h).replace(/^0x/, ''), 'hex');
const p2trOut = (x) => cat([u64le(0), [0x22], [0x51, 0x20], hb(x)]);
const ZERO_OWNER = '0x' + '00'.repeat(32);

const ASSET_A = 'a1'.repeat(32), ASSET_B = 'b2'.repeat(32), POOL_ID = '99'.repeat(32), FEE = 30;
const SEED_A = 1_000_000n, SEED_B = 2_000_000n, SHARES = 1_414_213n;
const state = pool.makeScanReflectionState();
let height = 400000;
state.setHeight(height - 1);
state.pools.load([{ poolId: '0x' + POOL_ID, assetA: '0x' + ASSET_A, assetB: '0x' + ASSET_B, reserveA: SEED_A.toString(), reserveB: SEED_B.toString(), totalShares: SHARES.toString(), c0Backed: true, feeBps: FEE, protocolFeeBps: 0, kLast: (SEED_A * SEED_B).toString(), protocolFeeAccrued: '0', capabilityFlags: 0 }]);
const coords = new Map();

// One trader swap, mined in its own block and folded by the mirror. `live`: whether the input note is one reflection tracks.
async function swap({ n, direction, deltaIn, minOut = 0n, live = true }) {
  const assetIn = direction === 0 ? ASSET_A : ASSET_B;
  const rIn = 0x1000n + BigInt(n), rReceipt = 0x2000n + BigInt(n);
  const seedTxid = Buffer.alloc(32, 0x40 + n), seedVout = 0;
  const cInXY = pool.commitXY(deltaIn, rIn), cIn = pool.compressXY(cInXY.cx, cInXY.cy);
  if (live) {
    const op = pool.outpointKey('0x' + seedTxid.toString('hex'), seedVout);
    state.foldOutput(pool.leaf('0x' + assetIn, cInXY.cx, cInXY.cy, ZERO_OWNER), op, pool.commitmentHash(cInXY.cx, cInXY.cy), '0x' + assetIn);
    coords.set(op.toLowerCase(), { cx: cInXY.cx, cy: cInXY.cy });
  }
  const RX = (0xc0 + n).toString(16).repeat(32), CX = (0xd0 + n).toString(16).repeat(32), FX = (0xe0 + n).toString(16).repeat(32), V0 = 'f0'.repeat(32), TX4 = 'f4'.repeat(32);
  const expiry = height + 1000, cChangeHex = '0x' + '00'.repeat(33), sentinel = Buffer.alloc(33);
  const kernelSig = swapVarKernelSig({ assetHex: '0x' + assetIn, txidHex: '0x' + seedTxid.toString('hex'), vout: seedVout, cChangeBytes: sentinel, deltaInTotal: deltaIn, rIn });
  const PRIV = (0x50 + n).toString(16).repeat(32);
  const X = Buffer.from(secp.ProjectivePoint.BASE.multiply(BigInt('0x' + PRIV)).toRawBytes(true)).slice(1).toString('hex');
  const TRADER = '0x02' + X;
  const intentMsg = pool.swapVarIntentMsg({
    poolId: '0x' + POOL_ID, direction, deltaIn, deltaInMin: 0, deltaInMax: 0, minOut, tipAmount: 0n, tipAsset: direction,
    expiryHeight: expiry, traderPubkey: TRADER, inputTxid: '0x' + seedTxid.toString('hex'), inputVout: seedVout,
    receiveSpk: '0x5120' + RX, rReceipt: '0x' + Buffer.from(be(rReceipt)).toString('hex'), cChangeOrSentinel: cChangeHex,
    changeSpk: new Uint8Array(0), refundSpk: '0x5120' + FX,
  });
  const intentSig = signSchnorr(intentMsg, Uint8Array.from(Buffer.from(PRIV, 'hex')));
  const rangeProof = Buffer.from(bppRangeProve([0n], [0n]).proof);
  const declared = pool.getAmountOut(deltaIn, direction === 0 ? SEED_A : SEED_B, direction === 0 ? SEED_B : SEED_A, FEE);
  const cR = pool.commitXY(declared, rReceipt);
  const payload = cat([
    [0x32], hb(POOL_ID), [direction], u64le(SEED_A), u64le(SEED_B), u64le(deltaIn), u64le(0), u64le(0), u64le(declared), u64le(minOut),
    u64le(0), [direction], u32le(expiry), hb(TRADER), hb(cIn), sentinel, hb(pool.compressXY(cR.cx, cR.cy)), be(rReceipt),
    u16le(rangeProof.length), rangeProof, Buffer.from(kernelSig), Buffer.from(intentSig),
  ]);
  const tapscript = cat([[0x20], Buffer.alloc(32), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], [0x4d], Buffer.from([payload.length & 0xff, (payload.length >> 8) & 0xff]), payload, [0x68]]);
  const inputs = cat([seedTxid, u32le(seedVout), [0x00], [0xfd, 0xff, 0xff, 0xff]]);
  const outScripts = [V0, RX, CX, FX, TX4].map((x) => '5120' + x);
  const outputs = cat([V0, RX, CX, FX, TX4].map(p2trOut));
  const wit0 = cat([[0x03], [0x40], Buffer.alloc(0x40), varint(tapscript.length), tapscript, [0x21], Buffer.alloc(0x21, 0xc0)]);
  const tx = cat([[0x02, 0, 0, 0], [0x00, 0x01], varint(1), inputs, [0x05], outputs, wit0, Buffer.alloc(4)]);
  const txid = computeTxid(tx);
  const { coinbaseSpec, cbTxid } = makeCoinbaseForEnvTx(tx);
  const header = mineHeader(computeMerkleRoot([cbTxid, txid]));
  const sv = worker.decodeTSwapVarPayload(new Uint8Array(payload));
  const txSpec = {
    txData: '0x' + tx.toString('hex'), txid: '0x' + Buffer.from(txid).toString('hex'),
    vins: [{ prevTxid: '0x' + seedTxid.toString('hex'), vout: seedVout }],
    env: {
      type: 'swap_var', poolId: '0x' + POOL_ID, direction, rAPre: SEED_A.toString(), rBPre: SEED_B.toString(),
      deltaIn: deltaIn.toString(), deltaInMin: 0, deltaInMax: 0, tipAmount: '0', tipAsset: direction, deltaOut: declared.toString(),
      minOut: minOut.toString(), expiryHeight: expiry, traderPubkey: TRADER, cIn, cChangeOrSentinel: cChangeHex,
      cReceipt: pool.compressXY(cR.cx, cR.cy), rReceipt: '0x' + Buffer.from(be(rReceipt)).toString('hex'), rangeProof: '0x' + rangeProof.toString('hex'),
      kernelSig: '0x' + Buffer.from(kernelSig).toString('hex'), intentSig: '0x' + Buffer.from(intentSig).toString('hex'),
    },
  };
  await pool.assembleReflectionScanInput(state, { anchorHeight: height, headers: ['0x' + Buffer.from(header).toString('hex')], blocks: [{ txs: [coinbaseSpec, txSpec] }] }, coords);
  const op = { txid: Buffer.from(txid).toString('hex'), h: height, opcode: 0x32, poolId: POOL_ID, payload: new Uint8Array(payload), vout: outScripts, sv };
  height++;
  return op;
}

console.log('\nThe scripted run through the reflection mirror:');
const before = { ...state.pools.get('0x' + POOL_ID) };
const ops = [
  await swap({ n: 1, direction: 0, deltaIn: 10_000n }),                 // A in, filled
  await swap({ n: 2, direction: 1, deltaIn: 15_000n }),                 // B in, filled
  await swap({ n: 3, direction: 0, deltaIn: 5_000n, minOut: 10n ** 12n }), // floor no pool meets: returned
  await swap({ n: 4, direction: 0, deltaIn: 7_000n, live: false }),     // input reflection does not track: nothing comes back
];
const after = state.pools.get('0x' + POOL_ID);
ok(BigInt(after.reserveA) !== BigInt(before.reserveA), 'the mirror moved the pool', `${before.reserveA}->${after.reserveA}`);
const leaves = new Set(state._acc.notes.leaves.map((l) => pool.hx(l).toLowerCase()));

console.log('\nThe same transactions through the follow replay:');
const decode = { swapVar: (b) => worker.decodeTSwapVarPayload(b), lpAdd: (b) => worker.decodeTLpAddPayload(b) };
const r = ammFollowReplay({ prior: { reserveA: before.reserveA, reserveB: before.reserveB, totalShares: before.totalShares, assetA: ASSET_A, assetB: ASSET_B, feeBps: FEE }, ops, leaves, attested: after, kit: pool, decode, lpAsset: 'cc'.repeat(32) });
ok(r.agrees, 'the replay reaches exactly the mirror\'s pool (reserves and shares)', `${JSON.stringify(r.reached)} vs ${after.reserveA}/${after.reserveB}/${after.totalShares}`);
const outs = r.records.map((x) => x.rec.outcome).join(',');
ok(outs === 'execute,execute,passthrough,skipped', 'outcomes: filled A in, filled B in, returned, nothing back for an untracked input', outs);
const fill1 = r.records[0].rec, want1 = pool.getAmountOut(10_000n, BigInt(before.reserveA), BigInt(before.reserveB), FEE);
ok(fill1.delta_out_actual === want1.toString(), 'the first fill pays what the guest\'s curve pays at the pool\'s own reserves', `${fill1.delta_out_actual} vs ${want1}`);
const rc = pool.commitXY(want1, 0x2001n);
ok(fill1.receipt.commitment === pool.compressXY(rc.cx, rc.cy).replace(/^0x/, ''), 'its receipt commitment is the note the mirror onboarded');
ok(r.records[2].rec.refund_amount === '5000', 'the returned swap gives back its whole input');
ok(r.unresolved.length === 0, 'every op was decided');

console.log('\nA replay that disagrees is reported:');
const off = ammFollowReplay({ prior: { reserveA: before.reserveA, reserveB: before.reserveB, totalShares: before.totalShares, assetA: ASSET_A, assetB: ASSET_B, feeBps: FEE }, ops: ops.slice(0, 1), leaves, attested: after, kit: pool, decode, lpAsset: 'cc'.repeat(32) });
ok(!off.agrees, 'leaving an op out does not reach the mirror\'s pool, and says so');

console.log('\nThe scan notes only ops on a followed pool:');
const pools = [{ id: POOL_ID, a: ASSET_A, b: ASSET_B }];
ok(ammFollowMatch(0x32, ops[0].payload, pools) === POOL_ID, 'a swap naming the pool is noted');
ok(ammFollowMatch(0x22, ops[0].payload, pools) === null, 'a transfer is not');
ok(ammFollowMatch(0x32, new Uint8Array(200), pools) === null, 'a swap on another pool is not');

console.log('\nThe check:');
const snap = { height: 500, pools: [{ poolId: '0x' + POOL_ID, reserveA: '10', reserveB: '20', totalShares: '5' }] };
ok(ammFollowCheck([{ pool_id: POOL_ID, reserve_a: '10', reserve_b: '20', lp_total_shares: '5', init_height: 1 }], snap, new Set()).length === 0, 'a pool that agrees with reflection is left alone');
ok(ammFollowCheck([{ pool_id: POOL_ID, reserve_a: '11', reserve_b: '20', lp_total_shares: '5', init_height: 1 }], snap, new Set()).length === 1, 'a pool that does not is reported (and joins the followed set)');
ok(ammFollowCheck([{ pool_id: 'ab'.repeat(32), reserve_a: '1', reserve_b: '1', lp_total_shares: '1', init_height: 1 }], snap, new Set()).length === 1, 'a pool reflection does not hold is reported');
ok(ammFollowCheck([{ pool_id: POOL_ID, reserve_a: '11', reserve_b: '20', lp_total_shares: '5', last_swap_height: 600 }], snap, new Set()).length === 0, 'a pool with ops past the attested height waits until reflection covers them');
ok(ammFollowCheck([{ pool_id: POOL_ID, reserve_a: '11', reserve_b: '20', lp_total_shares: '5', init_height: 1 }], snap, new Set([POOL_ID])).length === 0, 'a followed pool is not reported again');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
