// Pool v2 wallet (dapp/pool-v2/): the memo is V2's byte for byte (V2's own fixed vectors), keys and addresses, memo round trips and
// tampering, the scan over events, input selection, and the escrow window the wallet enforces because SwapEscrow cannot.
//   node tests/pool-v2-wallet.test.mjs
import assert from 'node:assert/strict';
import { secp, sha256, bytesToHex, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { seal, open, prf, prf64, scalar, rhoOf, MEMO_LEN } from '../dapp/pool-v2/memo.js';
import { poolKeys, seedFromRoot, decodeAddress, matchesShort, ADDRESS_LEN } from '../dapp/pool-v2/keys.js';
import { Scanner, GAP, WIDE_GAP, LOG_STEP, readLogs } from '../dapp/pool-v2/scan.js';
import { pickInputs } from '../dapp/pool-v2/spend.js';
import {
  escrowLockExit, claimAllowed, pointAddress, MIN_CLAIM_SECS, CLAIM_SLACK_SECS, MIN_CSV, SLOW_BLOCK_SECS, LOCK_WITHIN_BLOCKS,
  ETH_FIRST_ANSWER_SECS, ETH_FIRST_MIN_SECS, ETH_FIRST_MAX_SECS, ethFirstLockExit, btcLockReasons, claimSignReasons, btcClaimReasons, btcClaimAllowed, btcRefundMinableBy,
} from '../dapp/pool-v2/exits.js';
import { encodeTx, exitData, TOPIC, decodeLog } from '../dapp/pool-v2/abi.js';
import { innerOf, leafOf, R } from '../dapp/pool-v2/model.js';

let n = 0;
const t = (name, f) => { f(); n++; };
const G = secp.ProjectivePoint.BASE;

// ── V2's memo, from V2's fixed vectors (contracts/starfish/wallet/src/tests.rs `fixed_vectors`, contracts/starfish/wallet/vectors.mjs) ──
t('memo: V2 fixed vectors', () => {
  const seed = new Uint8Array(32).fill(7);
  const scanPriv = scalar(prf64(seed, 'tacit-v2-scan'));
  const scan = G.multiply(scanPriv).toRawBytes(true);
  const kem = ml_kem768.keygen(prf64(seed, 'tacit-v2-kem'));
  assert.equal(bytesToHex(scan), '0349aeef329bbc7c14fdc0196e7bd03e5cc7091ad57e667b7e551a41e033e0f7e0');
  assert.equal(bytesToHex(sha256(kem.publicKey)), 'c8d24b2ecc93fd0d604580a1dd786ab3f2b2a2189ec587c6ab65ec93b11bf4be');
  const { memo, s } = seal({ scan, ek: kem.publicKey }, 123456789n, new Uint8Array(32).fill(9));
  assert.equal(memo.length, MEMO_LEN);
  assert.equal(bytesToHex(sha256(memo)), 'ba94c79957943bc37deda2b52029fcd42af850324c1b90ca8ae4e65d0da66cb6');
  assert.equal(bytesToHex(s), 'b489e3b979e4169bb799880add27c00db7b7eb95d9386156a639ea50de07481d');
  const o = open({ scanPriv, scan, decaps: (ct) => ml_kem768.decapsulate(ct, kem.secretKey) }, memo);
  assert.equal(o.value, 123456789n);
  assert.equal(bytesToHex(o.s), bytesToHex(s));
});

// ── keys and addresses ──
const rootA = new Uint8Array(32).fill(0xa1), rootB = new Uint8Array(32).fill(0xb0);
const A = poolKeys(rootA), B = poolKeys(rootB);
t('keys: one root, V2 seed, own labels', () => {
  assert.equal(bytesToHex(seedFromRoot(rootA)), bytesToHex(prf(rootA, 'tacit-v2-seed')));
  const again = poolKeys(rootA);
  assert.equal(again.address, A.address);
  assert.equal(again.nk, A.nk);
  assert.notEqual(A.nk, B.nk);
  assert.ok(A.nk > 0n && A.nk < R);
  // pool v2's scan key is not V2's for the same seed
  const v2scan = G.multiply(scalar(prf64(seedFromRoot(rootA), 'tacit-v2-scan'))).toRawBytes(true);
  assert.notEqual(bytesToHex(A.scan), bytesToHex(v2scan));
  assert.notEqual(A.depositInner(0), A.depositInner(1));
  assert.equal(A.depositInner(3), innerOf(A.npk, A.depositRho(3)));
});
t('address: round trip, checksum, short form', () => {
  assert.ok(A.address.startsWith('tacitp2:'));
  assert.equal(A.address.length, 'tacitp2:'.length + 2 * ADDRESS_LEN);
  const d = decodeAddress(A.address.toUpperCase().replace('TACITP2:', 'tacitp2:'));
  assert.equal(d.npk, A.npk);
  assert.equal(bytesToHex(d.scan), bytesToHex(A.scan));
  assert.equal(bytesToHex(d.ek), bytesToHex(A.ek));
  assert.equal(d.short, A.short);
  assert.ok(matchesShort(A.address, A.short));
  assert.ok(!matchesShort(A.address, B.short));
  const flip = (s, i) => s.slice(0, i) + (s[i] === '0' ? '1' : '0') + s.slice(i + 1);
  assert.throws(() => decodeAddress(flip(A.address, 20)), /checksum/);
  assert.throws(() => decodeAddress(A.short), /short address/);
  assert.throws(() => decodeAddress('tacit2:' + A.address.slice(8)), /starts with/);
  assert.throws(() => decodeAddress(A.address.slice(0, -2)), /1,254 bytes/);
});

// ── memos between wallets ──
const asTo = (k) => ({ npk: k.npk, scan: k.scan, ek: k.ek });
t('memo: only the recipient opens it; any changed byte fails', () => {
  const { memo, s } = seal(asTo(B), 600000n, new Uint8Array(32).fill(3));
  const o = open(B, memo);
  assert.equal(o.value, 600000n);
  assert.equal(rhoOf(o.s), rhoOf(s));
  assert.ok(rhoOf(s) < R);
  assert.equal(open(A, memo), null);
  for (const i of [0, 1087, 1088, 1120, 1121, 1128, 1129, 1144, 1145, 1151]) {
    const m = memo.slice(); m[i] ^= 1;
    assert.equal(open(B, m), null, `byte ${i}`);
  }
  assert.equal(open(B, memo.slice(0, 1151)), null);
});

// ── scan over events (no chain) ──
const empty = new Uint8Array();
t('scan: deposits by number, outputs by memo, spends by nullifier, window grows', () => {
  const sc = new Scanner(A);
  let index = 0n;
  const shield = (inner, units, memo = empty, asset = 1n) => sc.apply({ kind: 'Shielded', asset, leaf: leafOf(asset, units, inner), index: (index += 2n) - 2n, units, inner, memo });
  shield(A.depositInner(0), 100n);
  shield(B.depositInner(0), 50n); // someone else's
  shield(A.depositInner(GAP - 1), 7n); // the far end of the window
  shield(A.depositInner(GAP + 5), 9n); // found only because the last one widened the window
  assert.equal(sc.nextDeposit, GAP + 6);
  assert.equal(sc.balance(1n), 116n);
  // a shield whose memo opens to the wallet (a box intent made with a memo) counts by the event's units
  const { s } = seal(asTo(A), 0n, new Uint8Array(32).fill(4));
  const viaMemo = innerOf(A.npk, rhoOf(s));
  shield(viaMemo, 11n, seal(asTo(A), 0n, new Uint8Array(32).fill(4)).memo, 5n);
  assert.equal(sc.balance(5n), 11n);
  // a transfer: one output to A, one to B; it spends A's deposit 0
  const m0 = seal(asTo(A), 30n, new Uint8Array(32).fill(5)), m1 = seal(asTo(B), 70n, new Uint8Array(32).fill(6));
  const out0 = leafOf(1n, 30n, innerOf(A.npk, rhoOf(m0.s))), out1 = leafOf(1n, 70n, innerOf(B.npk, rhoOf(m1.s)));
  const nfSpent = sc.notes[0].nf;
  sc.apply({ kind: 'Transacted', asset: 1n, nf: [nfSpent, 0n], out: [out0, out1], index, memos: [m0.memo, m1.memo] });
  index += 2n;
  assert.equal(sc.balance(1n), 116n - 100n + 30n);
  assert.equal(sc.notes.at(-1).index, index - 2n);
  // a memo that opens to A but names a different leaf is ignored
  sc.apply({ kind: 'Transacted', asset: 1n, nf: [123n, 0n], out: [out0 + 1n, 0n], index, memos: [m0.memo, empty] });
  assert.equal(sc.balance(1n), 46n);
  assert.throws(() => sc.apply({ kind: 'Shielded', asset: 1n, leaf: 1n, index: 0n, units: 1n, inner: 1n, memo: empty }), /expected/);
  assert.equal(sc.tree.next, index + 2n);
});

t('scan: a deposit past the gap is found only by the wider look', () => {
  const events = [{ inner: A.depositInner(2), units: 5n }, { inner: A.depositInner(2 + GAP + 1), units: 8n }]; // numbers 3 .. 22 left unused
  const run = (gap) => {
    const sc = new Scanner(A, { gap });
    events.forEach((e, i) => sc.apply({ kind: 'Shielded', asset: 1n, leaf: leafOf(1n, e.units, e.inner), index: BigInt(2 * i), units: e.units, inner: e.inner, memo: empty }));
    return sc;
  };
  assert.equal(run().balance(1n), 5n, 'the usual window stops 20 past number 2');
  assert.equal(run(WIDE_GAP).balance(1n), 13n, 'the wider look finds number 23');
  assert.equal(run(WIDE_GAP).nextDeposit, 2 + GAP + 2);
  assert.equal(new Scanner(A, { gap: 3 }).gap, GAP, 'never narrower than the usual window');
});
// a route that will not read 50,000 blocks at once: the scan goes on 5,000 at a time
{
  const asked = [];
  const rpc = async (m, [f]) => {
    const span = BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n;
    asked.push(span);
    if (span > LOG_STEP) throw new Error('eth_getLogs covers at most 5000 blocks');
    return [];
  };
  await readLogs(rpc, '0x' + '11'.repeat(20), 1n, 12_000n, 50_000n);
  assert.deepEqual(asked, [12_000n, 5_000n, 5_000n, 2_000n]);
  asked.length = 0;
  await readLogs(async (m, [f]) => { asked.push(BigInt(f.toBlock) - BigInt(f.fromBlock) + 1n); return []; }, '0x' + '11'.repeat(20), 1n, 120_000n, 50_000n);
  assert.deepEqual(asked, [50_000n, 50_000n, 20_000n], 'a route that takes the wide step');
  n++;
}
// a node a block behind the one that gave the height (a public node answers from several machines): the scan keeps what it read, stops,
// and the next sync goes on from there; any other error is still an error
{
  const P0 = '0x' + '11'.repeat(20);
  let head = 10_999n;
  const lagging = async (m, [f]) => {
    if (BigInt(f.toBlock) > head) throw new Error(`block range extends beyond current head block: requested ${BigInt(f.toBlock)}, head ${head}`);
    return [];
  };
  const r = await readLogs(lagging, P0, 1n, 12_000n);
  assert.equal(r.upTo, 10_000n);
  assert.equal((await readLogs(lagging, P0, 1n, 9_000n)).upTo, 9_000n);
  const s = new Scanner(poolKeys(seedFromRoot(new Uint8Array(32).fill(3))), { fromBlock: 1n });
  await s.sync(lagging, P0, 12_000n);
  assert.equal(s.block, 10_000n);
  head = 12_000n;
  await s.sync(lagging, P0, 12_000n);
  assert.equal(s.block, 12_000n);
  await assert.rejects(readLogs(async () => { throw new Error('rate limited'); }, P0, 1n, 10n), /rate limited/);
  n++;
}

t('inputs: one note if it covers, else the tightest pair', () => {
  const ns = [5n, 9n, 20n, 3n].map((v, i) => ({ v, nf: BigInt(i) }));
  assert.deepEqual(pickInputs(ns, 8n).map((x) => x.v), [9n]);
  assert.deepEqual(pickInputs(ns, 25n).map((x) => x.v), [20n, 5n]);
  assert.deepEqual(pickInputs(ns, 29n).map((x) => x.v), [20n, 9n]);
  assert.equal(pickInputs(ns, 30n), null);
});

// ── the escrow window (SwapEscrow cannot see the Bitcoin lock) ──
const tPriv = 0x1234567890abcdefn;
const T = G.multiply(tPriv).toRawBytes(true);
const base = {
  asset: 1n, units: 1000n, T, claimInner: 7n, claimMemoHash: '0x' + bytesToHex(keccak_256(empty)), claimFallback: '0x00000000000000000000000000000000000000c1',
  refundInner: 8n, refundMemoHash: '0x' + bytesToHex(keccak_256(empty)), refundFallback: '0x00000000000000000000000000000000000000f1',
};
const now = 1_800_000_000;
// a lock mined at the tip with a 144-block refund: the refund opens no earlier than now + 143 · 300 s
const btc = { lockHeight: 900_000, tipHeight: 900_000, csvBlocks: 144, confs: 1 };
const opens = now + 143 * 300;
t('escrow: the wallet locks only inside the window', () => {
  const ok = escrowLockExit({ ...base, deadline: opens - CLAIM_SLACK_SECS, btc, nowSecs: now });
  assert.equal(ok.exitData.length, 352);
  assert.equal(ok.terms.adaptor, pointAddress(T));
  const late = () => escrowLockExit({ ...base, deadline: opens - CLAIM_SLACK_SECS + 1, btc, nowSecs: now });
  assert.throws(late, /refunded too soon/);
  assert.throws(() => escrowLockExit({ ...base, deadline: now + MIN_CLAIM_SECS - 1, btc, nowSecs: now }), /too little time to claim/);
  assert.throws(() => escrowLockExit({ ...base, deadline: opens - CLAIM_SLACK_SECS, btc: { ...btc, confs: 0 }, nowSecs: now }), /not confirmed/);
  assert.throws(() => escrowLockExit({ ...base, deadline: now + 3600, btc: { ...btc, csvBlocks: 71 }, nowSecs: now }), /under 72 blocks/);
  // blocks mined since the lock count against the window
  assert.throws(() => escrowLockExit({ ...base, deadline: opens - CLAIM_SLACK_SECS, btc: { ...btc, tipHeight: btc.tipHeight + 1 }, nowSecs: now }), /refunded too soon/);
  assert.ok(claimAllowed({ deadline: now + MIN_CLAIM_SECS, nowSecs: now }));
  assert.ok(!claimAllowed({ deadline: now + MIN_CLAIM_SECS - 1, nowSecs: now }));
});
t('escrow: the adaptor address is the Ethereum address of t·G', () => {
  assert.equal(pointAddress(G.toRawBytes(true)).toLowerCase(), '0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'); // t = 1
});

// ETH -> BTC with the user locking first: claim side = the provider (claim* of base), refund side = the user (refund* of base)
const expect = { asset: base.asset, units: base.units, T, claimInner: base.claimInner, claimMemoHash: base.claimMemoHash, claimFallback: base.claimFallback };
const D = now + ETH_FIRST_MIN_SECS;
const ethLock = ethFirstLockExit({ ...base, deadline: D, nowSecs: now });
const tip0 = 900_000;
t('escrow, ETH first: the user locks only with the longer deadline, and not for ever', () => {
  assert.equal(ETH_FIRST_MIN_SECS, 3600 + 75 * 1200 + 7200 + 1800);
  assert.equal(ethLock.exitData.length, 352);
  assert.equal(ethLock.terms.adaptor, pointAddress(T));
  assert.equal(ethLock.terms.claimInner, base.claimInner);
  assert.throws(() => ethFirstLockExit({ ...base, deadline: D - 1, nowSecs: now }), /too little time to lock sats/);
  ethFirstLockExit({ ...base, deadline: now + ETH_FIRST_MAX_SECS, nowSecs: now });
  assert.throws(() => ethFirstLockExit({ ...base, deadline: now + ETH_FIRST_MAX_SECS + 1, nowSecs: now }), /too long/);
  // the two orders' windows do not meet: a BTC -> ETH lock against a 144-block refund must end hours before this one may
  assert.throws(() => escrowLockExit({ ...base, deadline: D, btc, nowSecs: now }), /refunded too soon/);
});
t('escrow, ETH first: the provider locks sats only against the agreed lock, with room before the deadline', () => {
  const at = now + ETH_FIRST_ANSWER_SECS;
  const ask = (o = {}) => btcLockReasons({ terms: ethLock.terms, expect, eth: { locked: true, confs: 1 }, csvBlocks: MIN_CSV, tipHeight: tip0, nowSecs: at, ...o }).join('; ');
  assert.equal(ask(), ''); // exactly at the edge: (3 + 72) · 1,200 + 7,200 + 1,800 = D - at
  assert.match(ask({ nowSecs: at + 1 }), /too close to the ETH deadline/);
  assert.match(ask({ csvBlocks: MIN_CSV + 1 }), /too close to the ETH deadline/); // a longer refund timelock needs a later deadline
  assert.match(ask({ csvBlocks: MIN_CSV - 1 }), /under 72 blocks/);
  assert.match(ask({ eth: { locked: true, confs: 0 } }), /not confirmed/);
  assert.match(ask({ eth: { locked: false, confs: 9 } }), /not open/);
  assert.match(ask({ eth: undefined }), /not open/);
  // a lock whose claim side is not the provider's, or to another point, is never answered
  assert.match(ask({ expect: { ...expect, claimInner: base.refundInner } }), /terms differ: claimInner/);
  assert.match(ask({ expect: { ...expect, claimFallback: base.refundFallback } }), /terms differ: claimFallback/);
  assert.match(ask({ expect: { ...expect, claimMemoHash: '0x' + '00'.repeat(32) } }), /terms differ: claimMemoHash/);
  assert.match(ask({ expect: { ...expect, T: G.multiply(tPriv + 1n).toRawBytes(true) } }), /terms differ: adaptor/);
  assert.match(ask({ expect: { ...expect, units: base.units + 1n } }), /terms differ: units/);
  assert.match(ask({ expect: { ...expect, asset: 5n } }), /terms differ: asset/);
});
t('escrow, ETH first: the provider signs its half only with its lock\'s real height and a final ETH lock', () => {
  const h = tip0 + 1;
  const edge = D - (MIN_CSV * SLOW_BLOCK_SECS + CLAIM_SLACK_SECS + MIN_CLAIM_SECS); // the last second it may sign
  const sign = (o = {}) => claimSignReasons({ terms: ethLock.terms, expect, eth: { locked: true, finalized: true }, btc: { lockHeight: h, tipHeight: h, csvBlocks: MIN_CSV, confs: 1 }, nowSecs: edge, ...o }).join('; ');
  assert.equal(sign(), '');
  // a lock mined later than step 2 allowed for (3 slow blocks after the answer) is never signed for: both sides refund, t stays secret
  assert.equal(edge, now + ETH_FIRST_ANSWER_SECS + LOCK_WITHIN_BLOCKS * SLOW_BLOCK_SECS);
  assert.match(sign({ nowSecs: edge + 1 }), /too close to the ETH deadline/);
  // blocks since the lock count against the window: one block more is one slow block less
  assert.equal(sign({ btc: { lockHeight: h, tipHeight: h + 1, csvBlocks: MIN_CSV, confs: 2 }, nowSecs: edge + SLOW_BLOCK_SECS }), '');
  assert.match(sign({ eth: { locked: true, finalized: false } }), /not final/);
  assert.match(sign({ eth: { locked: false, finalized: true } }), /not open/);
  assert.match(sign({ btc: { lockHeight: h, tipHeight: h, csvBlocks: MIN_CSV, confs: 0 } }), /Bitcoin lock is not confirmed/);
  assert.match(sign({ expect: { ...expect, claimInner: base.refundInner } }), /terms differ/);
});
t('escrow, ETH first: the user claims sats only while its claim beats the refund and leaves the provider its margin', () => {
  const h = tip0 + 1;
  const lock = { lockHeight: h, csvBlocks: MIN_CSV, confs: 1 };
  // refund opens no earlier than now + (h + 72 - 1 - tip) · 300 s: the claim needs 7,200 s of that, so tip <= h + 47
  const far = D - 50_000;
  assert.deepEqual(btcClaimReasons({ deadline: D, btc: { ...lock, tipHeight: h + 47 }, nowSecs: far }), []);
  assert.match(btcClaimReasons({ deadline: D, btc: { ...lock, tipHeight: h + 48 }, nowSecs: far }).join(), /refund could be mined before this claim/);
  // the provider needs m_slack to see the claim mined and m_claim to land its own claim on Ethereum
  assert.ok(btcClaimAllowed({ deadline: D, btc: { ...lock, tipHeight: h }, nowSecs: D - CLAIM_SLACK_SECS - MIN_CLAIM_SECS }));
  assert.match(btcClaimReasons({ deadline: D, btc: { ...lock, tipHeight: h }, nowSecs: D - CLAIM_SLACK_SECS - MIN_CLAIM_SECS + 1 }).join(), /too close to the ETH deadline/);
  assert.match(btcClaimReasons({ deadline: D, btc: { ...lock, tipHeight: h, confs: 0 }, nowSecs: far }).join(), /not confirmed/);
  assert.ok(!btcClaimAllowed({ deadline: D, btc: undefined, nowSecs: far }));
});
t('escrow, ETH first: one timeline passes every step, and a walk-away costs the griefer the longer wait', () => {
  // step 1 at now; step 2 an hour later; the lock mined 10 min after that; step 2b and step 3 10 min apart
  const t2 = now + ETH_FIRST_ANSWER_SECS, h = tip0 + 1, t2b = t2 + 600, t3 = t2b + 600;
  assert.deepEqual(btcLockReasons({ terms: ethLock.terms, expect, eth: { locked: true, confs: 3 }, csvBlocks: MIN_CSV, tipHeight: tip0, nowSecs: t2 }), []);
  const btcLock = { lockHeight: h, csvBlocks: MIN_CSV, tipHeight: h, confs: 1 };
  assert.deepEqual(claimSignReasons({ terms: ethLock.terms, expect, eth: { locked: true, finalized: true }, btc: btcLock, nowSecs: t2b }), []);
  assert.deepEqual(btcClaimReasons({ deadline: D, btc: { ...btcLock, tipHeight: h + 1, confs: 2 }, nowSecs: t3 }), []);
  // the user walks away: the provider's sats are back (its refund mined) by R_slow + m_slack, at least m_claim before the user's
  // own ETH can come back at D, so the griefer waits longest; and a claim sent at the last moment still leaves the provider m_claim
  const refundMined = btcRefundMinableBy({ lockHeight: h, csvBlocks: MIN_CSV, tipHeight: h, nowSecs: t2b }) + CLAIM_SLACK_SECS;
  assert.ok(refundMined + MIN_CLAIM_SECS <= D);
});

// ── ABI ──
t('abi: the Transaction tuple and exitData layouts', () => {
  const tx = { proof: new Uint8Array(512).fill(1), root: 2n, asset: 1n, nf: [3n, 0n], out: [4n, 5n], recipient: '0x' + '11'.repeat(20), exit: 6n, relayer: '0x' + '22'.repeat(20), fee: 7n, caller: '0x' + '00'.repeat(20), memo0: new Uint8Array(1152).fill(8), memo1: new Uint8Array(1152).fill(9), exitData: exitData.none() };
  const h = encodeTx(tx);
  assert.equal(h.length / 2, 15 * 32 + (32 + 512) + 2 * (32 + 1152) + 32);
  assert.equal(BigInt('0x' + h.slice(0, 64)), 480n);
  assert.equal(exitData.v2Deposit({ v2Asset: '0x' + '00'.repeat(31) + '01', shareCount: 1n, amount: 2n, body: '0x' + 'ab'.repeat(32), refund: '0x' + '33'.repeat(20) }).length, 192);
  const memo = new Uint8Array(1152).fill(0xee);
  const log = { topics: [TOPIC.Shielded, '0x' + '0'.repeat(63) + '5', '0x' + '0'.repeat(24) + '44'.repeat(20)], blockNumber: '0x10', logIndex: '0x2', transactionHash: '0x00',
    data: '0x' + [9n, 10n, 11n, 12n, 160n, 1152n].map((x) => x.toString(16).padStart(64, '0')).join('') + bytesToHex(memo) };
  const e = decodeLog(log);
  assert.equal(e.kind, 'Shielded');
  assert.equal(e.asset, 5n); assert.equal(e.leaf, 9n); assert.equal(e.index, 10n); assert.equal(e.units, 11n); assert.equal(e.inner, 12n);
  assert.equal(e.from, '0x' + '44'.repeat(20));
  assert.equal(bytesToHex(e.memo), bytesToHex(memo));
});

// the card's shield puts the wallet on the pool's chain first: the pool's address on any other chain is empty, so ETH sent there is lost
{
  const { onPoolChain, chainName } = await import('../dapp/pool-v2/card.js');
  const wallet = (chain, { switches = true } = {}) => {
    const asked = [];
    return { asked, chain: () => chain, request: async ({ method, params }) => {
      asked.push(method);
      if (method === 'eth_chainId') return '0x' + chain.toString(16);
      if (method === 'wallet_switchEthereumChain') {
        if (!switches) throw Object.assign(new Error('User rejected the request.'), { code: 4001 });
        chain = Number(BigInt(params[0].chainId));
        return null;
      }
      throw new Error(`unexpected ${method}`);
    } };
  };
  const on = wallet(11155111);
  await onPoolChain(on, '11155111');
  assert.deepEqual(on.asked, ['eth_chainId'], 'on the right chain: nothing asked');
  const mainnet = wallet(1);
  await onPoolChain(mainnet, '11155111');
  assert.deepEqual(mainnet.asked, ['eth_chainId', 'wallet_switchEthereumChain', 'eth_chainId']);
  assert.equal(mainnet.chain(), 11155111, 'switched to Sepolia');
  await assert.rejects(onPoolChain(wallet(1, { switches: false }), '11155111'), /Switch your wallet to Sepolia: pool v2 is on Sepolia/);
  await assert.rejects(onPoolChain(wallet(8453, { switches: false }), 11155111n), /Sepolia/);
  // a wallet that says it switched and did not is still refused
  const liar = { request: async ({ method }) => (method === 'eth_chainId' ? '0x1' : null) };
  await assert.rejects(onPoolChain(liar, '11155111'), /Switch your wallet to Sepolia/);
  assert.equal(chainName(1), 'Ethereum');
  assert.equal(chainName(31337), 'chain 31337');
  n++;
}

// a quote is checked before anything is proven: the relayer, the chain, the time and the fee against the wallet's own ceiling; then the person
{
  const { checkAddress, checkQuote, feeCeilingWei, CEILING_GAS, MAX_TIP_WEI, createPoolV2Wallet } = await import('../dapp/pool-v2/wallet.js');
  // EIP-55's own examples; one letter's case changed fails; one case throughout has no checksum to check
  for (const a of ['0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed', '0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359', '0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB', '0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb']) assert.ok(checkAddress(a), a);
  assert.ok(!checkAddress('0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD'));
  assert.ok(checkAddress('0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed') && checkAddress('0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED'));
  assert.ok(!checkAddress('0x' + '00'.repeat(20)) && !checkAddress('0x1234'));
  const R1 = '0xD086fAf73a018E567a139264d2eaDa2207BE5E85';
  const q = { relayer: R1.toLowerCase(), fee: '1000', chainId: '11155111', until: 2e12 };
  assert.equal(checkQuote(q, { chainId: 11155111n, relayers: [R1], maxFee: 1000n, now: 1e12 }), 1000n);
  assert.throws(() => checkQuote(q, { chainId: 11155111n, relayers: [R1], maxFee: 999n, now: 1e12 }), /more than this wallet will pay/);
  assert.throws(() => checkQuote({ ...q, relayer: '0x' + '22'.repeat(20) }, { chainId: 11155111n, relayers: [R1], now: 1e12 }), /not a relayer this page knows/);
  assert.throws(() => checkQuote(q, { chainId: 1n, now: 1e12 }), /another chain/);
  assert.throws(() => checkQuote(q, { chainId: 11155111n, now: 3e12 }), /run out/);
  // the ceiling: 1.5M gas at four base fees and a 2 gwei tip, plus a quarter. An honest quote (the relayer's 1.15M gas at twice the base
  // fee and its tip, capped at 2 gwei, plus its quarter) is under it at any base fee; a tip of 10 gwei at a low base fee is not
  const honest = (base, tip) => (1_150_000n * (2n * base + tip) * 12_500n) / 10_000n;
  for (const base of [10n ** 7n, 10n ** 9n, 3n * 10n ** 10n, 5n * 10n ** 11n]) assert.ok(honest(base, MAX_TIP_WEI) < feeCeilingWei(base, CEILING_GAS.transact), String(base));
  assert.ok(honest(10n ** 8n, 10n * 10n ** 9n) > feeCeilingWei(10n ** 8n, CEILING_GAS.transact));

  // a spend: the quote is checked and the person asked before any proof; a "no" or a bad quote proves nothing and sends nothing
  const chain = { '0x10': null };
  const rpc = async (m) => ({ eth_blockNumber: '0x10', eth_getLogs: [], eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' } })[m] ?? chain[m];
  let proved = 0, submitted = 0, quote = { ...q, fee: '400000', until: Date.now() + 60e3 };
  const relay = { quote: async () => quote, submit: async () => { submitted++; return { id: '0x01', state: 'queued' }; } };
  const asked = [];
  let answer = false;
  const w = createPoolV2Wallet({ root: new Uint8Array(32).fill(3), chainId: 11155111n, pool: '0x' + '77'.repeat(20), rpc, relay, prove: async () => { proved++; throw new Error('not here'); },
    relayers: [R1], confirm: async (c) => { asked.push(c); return answer; } });
  await assert.rejects(w.withdraw({ recipient: R1, asset: 1n, units: 5_000_000n }), (e) => e.cancelled === true);
  assert.equal(asked.length, 1); assert.equal(asked[0].fee, 400000n); assert.equal(asked[0].relayer, R1.toLowerCase()); assert.equal(asked[0].amount, 5_000_000n);
  // at a 1 gwei base fee the ceiling is 1.5M x 6 gwei x 1.25 = 0.01125 ETH, 1,125,000 units
  quote = { ...quote, fee: '1125001' };
  await assert.rejects(w.withdraw({ recipient: R1, asset: 1n, units: 5_000_000n }), /more than this wallet will pay/);
  quote = { ...quote, fee: '400000', relayer: '0x' + '22'.repeat(20) };
  await assert.rejects(w.withdraw({ recipient: R1, asset: 1n, units: 5_000_000n }), /not a relayer this page knows/);
  await assert.rejects(w.withdraw({ recipient: R1, asset: 5n, units: 5_000n }), /maxFee/);
  assert.throws(() => w.withdraw({ recipient: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD', asset: 1n, units: 1n }), /checksum/);
  assert.equal(asked.length, 1); assert.equal(proved, 0); assert.equal(submitted, 0);
  n++;
}

// a spend's state is polled with a longer wait while the reads fail (the private route down), and the relay's own refusal ends it
{
  const { makeRelay } = await import('../dapp/pool-v2/relay.js');
  const waits = [];
  let calls = 0;
  const answers = [() => { throw new Error('route down'); }, () => { throw new Error('route down'); }, () => ({ id: '0x1', state: 'sent' }), () => ({ id: '0x1', state: 'landed', txHash: '0xab' })];
  const fetchImpl = async () => { const a = answers[Math.min(calls++, answers.length - 1)](); return new Response(JSON.stringify(a), { status: 200 }); };
  const relay = makeRelay({ api: 'https://api.test', chainId: 1, fetchImpl, sleep: async (ms) => { waits.push(ms); } });
  const st = await relay.wait('0x1', { everyMs: 2000 });
  assert.equal(st.state, 'landed');
  assert.deepEqual(waits, [4000, 8000, 2000]);
  const gone = makeRelay({ api: 'https://api.test', chainId: 1, fetchImpl: async () => new Response('{"error":"no such job"}', { status: 404 }), sleep: async () => {} });
  await assert.rejects(gone.wait('0x1'), (e) => e.status === 404 && e.rejected);
  n++;
}

console.log(`pool-v2 wallet: ${n} checks passed`);
