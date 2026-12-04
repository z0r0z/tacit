// The follow gate for liquidity: an add the pool takes, an add that comes back (expired), and a remove, each folded by the JS reflection
// mirror (the same fold the guest proves) and then replayed by amm-follow from the attested note tree. The replay must reach the mirror's
// pool exactly, and record what the mirror onboarded: the share note, the two refund notes, the two withdrawn notes.
import { keccak_256 } from '../node_modules/@noble/hashes/sha3.js';
import * as secp from '../node_modules/@noble/secp256k1/index.js';
import { createHash } from 'node:crypto';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { computeTxid, computeMerkleRoot, mineHeader, varint, cat, makeCoinbaseForEnvTx } from './btc-mini.mjs';
import { lpAddKernelSig, lpRemoveKernelSig } from './_swapvar-kernel.mjs';
import { ammFollowReplay } from '../worker/src/amm-follow.js';

const worker = await import('../worker/src/index.js');
const sha256 = (b) => new Uint8Array(createHash('sha256').update(Buffer.from(b)).digest());
const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
let pass = 0, fail = 0;
const ok = (c, m, d = '') => { if (c) { pass++; console.log('  PASS ', m); } else { fail++; console.log('  FAIL ', m, d); } };
const u32le = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
const u64le = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n)); return b; };
const be = (n, len = 32) => Uint8Array.from(Buffer.from(BigInt(n).toString(16).padStart(len * 2, '0'), 'hex'));
const hb = (h) => Buffer.from(String(h).replace(/^0x/, ''), 'hex');
const strip = (h) => String(h).replace(/^0x/, '').toLowerCase();
const p2trOut = (x) => cat([u64le(0), [0x22], [0x51, 0x20], Buffer.from(x, 'hex')]);
const tapscriptOf = (envelope) => cat([[0x20], Buffer.alloc(32), [0xac], [0x00, 0x63], [0x05], Buffer.from('TACIT'), [0x01, 0x01], [0x4d], Buffer.from([envelope.length & 0xff, (envelope.length >> 8) & 0xff]), envelope, [0x68]]);
const witEnvOf = (envelope) => { const t = tapscriptOf(envelope); return cat([[0x03], [0x40], Buffer.alloc(0x40), varint(t.length), t, [0x21], Buffer.alloc(0x21, 0xc0)]); };
const witKp = cat([[0x01], [0x40], Buffer.alloc(0x40)]);
const inOf = (txid) => cat([txid, u32le(0), [0x00], [0xfd, 0xff, 0xff, 0xff]]);

const ASSET_A = '0x' + 'a1'.repeat(32), ASSET_B = '0x' + 'b2'.repeat(32), ZERO_OWNER = '0x' + '00'.repeat(32), PROTO = '0x' + '00'.repeat(33);
const POOL_ID = pool.ammDerivePoolIdFull(ASSET_A, ASSET_B, 0, 0, PROTO, 0), LP_ASSET = pool.ammDeriveLpAssetId(POOL_ID);
const R_A = 1_000_000n, R_B = 2_000_000n, S0 = 1_000_000n;
const decode = { swapVar: (b) => worker.decodeTSwapVarPayload(b), lpAdd: (b) => worker.decodeTLpAddPayload(b), lpRemove: (b) => worker.decodeTLpRemovePayload(b) };

function freshState(height, [ra, rb] = [R_A, R_B]) {
  const state = pool.makeScanReflectionState();
  state.setHeight(height - 1);
  state.pools.load([{ poolId: POOL_ID, assetA: ASSET_A, assetB: ASSET_B, reserveA: ra.toString(), reserveB: rb.toString(), totalShares: S0.toString(), c0Backed: true, feeBps: 0, protocolFeeBps: 0, kLast: (ra * rb).toString(), protocolFeeAccrued: '0', capabilityFlags: 0 }]);
  return state;
}
const seedLive = (state, coords, txid, asset, xy) => {
  const op = pool.outpointKey('0x' + txid.toString('hex'), 0);
  state.foldOutput(pool.leaf(asset, xy.cx, xy.cy, ZERO_OWNER), op, pool.commitmentHash(xy.cx, xy.cy), asset);
  coords.set(op.toLowerCase(), { cx: xy.cx, cy: xy.cy });
};
async function mine(state, coords, height, tx, txSpec) {
  const { coinbaseSpec, cbTxid } = makeCoinbaseForEnvTx(tx);
  const header = mineHeader(computeMerkleRoot([cbTxid, computeTxid(tx)]));
  await pool.assembleReflectionScanInput(state, { anchorHeight: height, headers: ['0x' + Buffer.from(header).toString('hex')], blocks: [{ txs: [coinbaseSpec, txSpec] }] }, coords);
}
const leavesOf = (state) => new Set(state._acc.notes.leaves.map((l) => pool.hx(l).toLowerCase()));
const replay = (state, ops, [ra, rb] = [R_A, R_B]) => {
  const after = state.pools.get(POOL_ID);
  return { after, r: ammFollowReplay({ prior: { reserveA: ra.toString(), reserveB: rb.toString(), totalShares: S0.toString(), assetA: ASSET_A, assetB: ASSET_B, feeBps: 0 }, ops, leaves: leavesOf(state), attested: after, kit: pool, decode, lpAsset: LP_ASSET }) };
};

// A variant-0 add of 10% (100,000 A + 200,000 B). `expired`: its expiry is already past at the block, so the pool gives both back.
async function lpAdd({ height, expired = false }) {
  const dA = 100000n, dB = 200000n, rA = 0xaa02n, rB = 0xbb02n, shareR = 0x5656n, rRefA = 0x4141n, rRefB = 0x4242n;
  const EXPIRY = expired ? height - 10 : height + 1000, REF_A = '31'.repeat(32), REF_B = '32'.repeat(32), SHARE_X = 'e0'.repeat(32);
  const shares = pool.lpAddShares(S0, dA, dB, R_A, R_B);
  const shareXY = pool.commitXY(shares, shareR), shareC = pool.compressXY(shareXY.cx, shareXY.cy);
  const seedA = Buffer.alloc(32, expired ? 0x3a : 0x2a), seedB = Buffer.alloc(32, expired ? 0x3b : 0x2b);
  const k = (asset, d, seed, refX, refR) => lpAddKernelSig({ variant: 0, poolIdHex: POOL_ID, assetXHex: asset, deltaX: d, shareAmount: shares, shareCsecpHex: shareC, inputs: [['0x' + seed.toString('hex'), 0]], expiryHeight: EXPIRY, refundXonlyHex: '0x' + refX, refundBlindingHex: '0x' + Buffer.from(be(refR)).toString('hex') }, d === dA ? rA : rB);
  const kA = k(ASSET_A, dA, seedA, REF_A, rRefA), kB = k(ASSET_B, dB, seedB, REF_B, rRefB);
  const envelope = cat([[0x2d], [0x00], hb(ASSET_A), hb(ASSET_B), u64le(dA), u64le(dB), u64le(shares), hb(shareC), Buffer.alloc(32), Buffer.alloc(169), Buffer.from(kA), Buffer.from(kB), be(shareR), u32le(EXPIRY), be(rRefA), be(rRefB)]);
  const tx = cat([[0x02, 0, 0, 0], [0x00, 0x01], varint(3), inOf(Buffer.alloc(32, 0x2c)), inOf(seedA), inOf(seedB), [0x03], p2trOut(SHARE_X), p2trOut(REF_A), p2trOut(REF_B), witEnvOf(envelope), witKp, witKp, Buffer.alloc(4)]);
  const state = freshState(height), coords = new Map();
  seedLive(state, coords, seedA, ASSET_A, pool.commitXY(dA, rA)); seedLive(state, coords, seedB, ASSET_B, pool.commitXY(dB, rB));
  await mine(state, coords, height, tx, {
    txData: '0x' + tx.toString('hex'), txid: '0x' + Buffer.from(computeTxid(tx)).toString('hex'),
    vins: [{ prevTxid: '0x' + seedA.toString('hex'), vout: 0 }, { prevTxid: '0x' + seedB.toString('hex'), vout: 0 }],
    env: { type: 'lp_add', variant: 0, assetA: ASSET_A, assetB: ASSET_B, deltaA: dA.toString(), deltaB: dB.toString(), shareAmount: shares.toString(), shareCsecp: shareC,
      shareR: '0x' + Buffer.from(be(shareR)).toString('hex'), kernelSigA: '0x' + Buffer.from(kA).toString('hex'), kernelSigB: '0x' + Buffer.from(kB).toString('hex'),
      feeBps: 0, capabilityFlags: 0, protocolFeeAddress: PROTO, protocolFeeBps: 0, expiryHeight: EXPIRY,
      refundABlinding: '0x' + Buffer.from(be(rRefA)).toString('hex'), refundBBlinding: '0x' + Buffer.from(be(rRefB)).toString('hex') },
  });
  const op = { txid: Buffer.from(computeTxid(tx)).toString('hex'), h: height, opcode: 0x2d, poolId: strip(POOL_ID), payload: new Uint8Array(envelope), vout: [SHARE_X, REF_A, REF_B].map((x) => '5120' + x) };
  return { state, op, shares, shareR, dA, dB };
}

// A remove of 10% of the shares (100,000 of 1,000,000): 100,000 A and 200,000 B come out.
async function lpRemove({ height, reserves }) {
  const sa = 100000n, rShare = 0x5151n, rRecvA = 0xa1a1n, rRecvB = 0xb2b2n, REF_X = 'e2'.repeat(32), RA_X = 'e0'.repeat(32), RB_X = 'e1'.repeat(32);
  const dA = (R_A * sa) / S0, dB = (R_B * sa) / S0;
  const recvA = pool.compressXY(...Object.values(pool.commitXY(dA, rRecvA))), recvB = pool.compressXY(...Object.values(pool.commitXY(dB, rRecvB)));
  const seed = Buffer.alloc(32, 0x2e);
  const kernel = lpRemoveKernelSig({ poolIdHex: POOL_ID, shareAmount: sa, deltaA: dA, deltaB: dB, recvAHex: recvA, recvBHex: recvB, lpOutpoints: [['0x' + seed.toString('hex'), 0]], refundDestXonlyHex: '0x' + REF_X }, rShare);
  const envelope = cat([[0x2e], hb(ASSET_A), hb(ASSET_B), u64le(sa), u64le(dA), u64le(dB), hb(recvA), Buffer.alloc(32), Buffer.alloc(169), hb(recvB), Buffer.alloc(32), Buffer.alloc(169), Buffer.from(kernel), be(rRecvA), be(rRecvB), Buffer.from([1, 0, 0])]);   // a one-byte stand-in where the Groth16 proof goes: the indexer's decoder wants one, the fold does not read it
  const tx = cat([[0x02, 0, 0, 0], [0x00, 0x01], varint(2), inOf(Buffer.alloc(32, 0x2c)), inOf(seed), [0x03], p2trOut(RA_X), p2trOut(RB_X), p2trOut(REF_X), witEnvOf(envelope), witKp, Buffer.alloc(4)]);
  const state = freshState(height, reserves), coords = new Map();
  seedLive(state, coords, seed, LP_ASSET, pool.commitXY(sa, rShare));
  await mine(state, coords, height, tx, {
    txData: '0x' + tx.toString('hex'), txid: '0x' + Buffer.from(computeTxid(tx)).toString('hex'),
    vins: [{ prevTxid: '0x' + seed.toString('hex'), vout: 0 }],
    env: { type: 'lp_remove', assetA: ASSET_A, assetB: ASSET_B, shareAmount: sa.toString(), deltaA: dA.toString(), deltaB: dB.toString(), recvASecp: recvA, recvBSecp: recvB,
      rRecvA: '0x' + Buffer.from(be(rRecvA)).toString('hex'), rRecvB: '0x' + Buffer.from(be(rRecvB)).toString('hex'), kernelSig: '0x' + Buffer.from(kernel).toString('hex') },
  });
  const op = { txid: Buffer.from(computeTxid(tx)).toString('hex'), h: height, opcode: 0x2e, poolId: strip(POOL_ID), payload: new Uint8Array(envelope), vout: [RA_X, RB_X, REF_X].map((x) => '5120' + x) };
  return { state, op, sa, dA, dB, rRecvA, rRecvB };
}

console.log('\nAn add the pool takes:');
{
  const { state, op, shares, shareR } = await lpAdd({ height: 316000 });
  const { after, r } = replay(state, [op]);
  ok(BigInt(after.totalShares) === S0 + shares, 'the mirror took it in', after.totalShares);
  ok(r.agrees && r.unresolved.length === 0, 'the replay reaches exactly the mirror\'s pool', JSON.stringify(r.reached));
  const rec = r.records[0];
  const want = pool.commitXY(shares, shareR);
  ok(rec.kind === 'op' && rec.rec.op === 'lp_add' && rec.rec.outputs[0].amount === shares.toString() && rec.rec.outputs[0].commitment === strip(pool.compressXY(want.cx, want.cy)), 'it records the share note the mirror minted', JSON.stringify(rec));
}

console.log('\nAn add that comes back (expired):');
{
  const { state, op, dA, dB } = await lpAdd({ height: 316100, expired: true });
  const { after, r } = replay(state, [op]);
  ok(BigInt(after.totalShares) === S0 && BigInt(after.reserveA) === R_A, 'the mirror left the pool as it was');
  ok(r.agrees && r.unresolved.length === 0, 'the replay agrees');
  const rec = r.records[0];
  ok(rec.kind === 'refund' && rec.rec.op === 'lp_add_refund' && rec.rec.outputs.map((o) => o.amount).join() === `${dA},${dB}`, 'it records both tokens coming back at their refund outputs', JSON.stringify(rec));
}

console.log('\nA remove:');
{
  const { state, op, sa, dA, dB, rRecvA, rRecvB } = await lpRemove({ height: 314000 });
  const { after, r } = replay(state, [op]);
  ok(BigInt(after.totalShares) === S0 - sa && BigInt(after.reserveA) === R_A - dA, 'the mirror paid it out');
  ok(r.agrees && r.unresolved.length === 0, 'the replay reaches exactly the mirror\'s pool', JSON.stringify(r.reached));
  const rec = r.records[0], ca = pool.commitXY(dA, rRecvA), cb = pool.commitXY(dB, rRecvB);
  ok(rec.kind === 'op' && rec.rec.op === 'lp_remove' && rec.rec.outputs.map((o) => o.commitment).join() === [ca, cb].map((c) => strip(pool.compressXY(c.cx, c.cy))).join(), 'it records the two withdrawn notes the mirror onboarded', JSON.stringify(rec));
}

console.log('\nA remove the pool had moved under (what it declares was worked out before a trade):');
{
  const moved = [R_A + 30000n, R_B - 50000n];
  const { state, op, sa, dA, dB, rRecvA, rRecvB } = await lpRemove({ height: 314050, reserves: moved });
  const { after, r } = replay(state, [op], moved);
  const paidA = (moved[0] * sa) / S0, paidB = (moved[1] * sa) / S0;
  ok(paidA !== dA && paidB !== dB && BigInt(after.reserveA) === moved[0] - paidA && BigInt(after.reserveB) === moved[1] - paidB, 'the mirror paid the share of the pool as it stands');
  ok(r.agrees && r.unresolved.length === 0, 'the replay reaches exactly the mirror\'s pool', JSON.stringify(r.reached));
  const rec = r.records[0], ca = pool.commitXY(paidA, rRecvA), cb = pool.commitXY(paidB, rRecvB);
  ok(rec.kind === 'op' && rec.rec.outputs.map((o) => o.amount).join() === `${paidA},${paidB}` && rec.rec.outputs.map((o) => o.commitment).join() === [ca, cb].map((c) => strip(pool.compressXY(c.cx, c.cy))).join(), 'the record carries the amounts paid and their notes, not the declared ones', JSON.stringify(rec));
}

console.log('\nA remove reflection did not take (its share note is not tracked):');
{
  const { op } = await lpRemove({ height: 314100 });
  const state = freshState(314100);
  const { r } = replay(state, [op]);
  ok(r.records[0].kind === 'none' && r.agrees, 'nothing is recorded and the pool stays');
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
