// Pool v2 wallet (dapp/pool-v2/): the memo is V2's byte for byte (V2's own fixed vectors), keys and addresses, memo round trips and
// tampering, the scan over events, input selection, and the escrow window the wallet enforces because SwapEscrow cannot.
//   node tests/pool-v2-wallet.test.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secp, sha256, bytesToHex, keccak_256 } from '../dapp/vendor/tacit-deps.min.js';
import { ml_kem768 } from '../dapp/vendor/tacit-pq.min.js';
import { seal, open, prf, prf64, scalar, rhoOf, MEMO_LEN } from '../dapp/pool-v2/memo.js';
import { poolKeys, seedFromRoot, decodeAddress, matchesShort, ADDRESS_LEN } from '../dapp/pool-v2/keys.js';
import { Scanner, GAP, WIDE_GAP, LOG_STEP, readLogs } from '../dapp/pool-v2/scan.js';
import { pickInputs, memoEntropy, shapeOf } from '../dapp/pool-v2/spend.js';
import {
  escrowLockExit, claimAllowed, pointAddress, MIN_CLAIM_SECS, CLAIM_SLACK_SECS, MIN_CSV, SLOW_BLOCK_SECS, LOCK_WITHIN_BLOCKS,
  ETH_FIRST_ANSWER_SECS, ETH_FIRST_MIN_SECS, ETH_FIRST_MAX_SECS, ethFirstLockExit, btcLockReasons, claimSignReasons, btcClaimReasons, btcClaimAllowed, btcRefundMinableBy,
} from '../dapp/pool-v2/exits.js';
import { encodeTx, exitData, TOPIC, decodeLog, SEL, escrowTerms } from '../dapp/pool-v2/abi.js';
const SEL_ROOT = SEL.root;
import { innerOf, leafOf, R, ASSET, v1TokenId, tokenAssetId } from '../dapp/pool-v2/model.js';
import { ETH_ASSET } from '../worker/src/pool-v2-relay.js';
const ETH = ASSET.ETH;


// rootA's deposit 0 in AT (Sepolia, pool 0x2222…22): a change to the derivation changes this
const DEPOSIT0_VECTOR = '0x6928e785518a96bfcb700b8ccb5060e57550840e7677a86984ee1135c839b02d';
let n = 0;
const t = (name, f) => { f(); n++; };
const G = secp.ProjectivePoint.BASE;

// pool v2's ETH asset id is v1's tETH id, written in several places (this wallet, the relayer, the contracts, their tests): they must all agree with
// what v1's deployment records (contracts/deployments/1.json, checked against the live pool's TETH_BITCOIN_LINK by tools/verify-live.mjs)
t('ETH asset id: the wallet, the relayer and the contracts all carry v1\'s tETH id, below R; txBTC is 5', () => {
  const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
  const v1 = JSON.parse(read('contracts/deployments/1.json')).tethBitcoinId;
  assert.match(v1, /^0x[0-9a-f]{64}$/);
  assert.equal(read('contracts/deployments/launch-v1-final.env').match(/^export TETH_BITCOIN_ID=(0x[0-9a-f]{64})$/m)[1], v1);
  assert.equal(ASSET.ETH, BigInt(v1)); assert.ok(ASSET.ETH < R); assert.equal(ASSET.TXBTC, 5n);
  assert.equal(ETH_ASSET, String(BigInt(v1)));
  const lit = (f) => [...read(f).matchAll(/0x[0-9a-fA-F]{64}\b/g)].map((m) => m[0].toLowerCase());
  for (const f of ['contracts/poolv2/src/V2DepositRouter.sol', 'contracts/poolv2/script/DeployPoolV2.s.sol', 'contracts/poolv2/script/PoolV2Scenario.s.sol']) assert.ok(lit(f).includes(v1), f);
  for (const f of ['contracts/poolv2/test/V2DepositRouter.t.sol', 'contracts/poolv2/test/ShieldedPoolV2.t.sol', 'contracts/poolv2/test/PraxisAdapter.t.sol']) assert.ok(lit(f).includes(v1), f);
});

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
const AT = { chainId: 11155111n, pool: '0x' + '22'.repeat(20) };
const A = poolKeys(rootA, AT), B = poolKeys(rootB, AT);
t('keys: one root, V2 seed, own labels', () => {
  assert.equal(bytesToHex(seedFromRoot(rootA)), bytesToHex(prf(rootA, 'tacit-v2-seed')));
  const again = poolKeys(rootA, AT);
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
t('keys: deposits are numbered in one pool; another chain or pool shares no inner', () => {
  // the derivation, by hand: at = prf(prf(seed, deposit), at-label ‖ chain id (32 bytes) ‖ pool (20 bytes)); rho = prf64(at, rho-label ‖ BE32(k)) mod r
  const at = prf(prf(seedFromRoot(rootA), 'tacit-pool-v2-deposit'), 'tacit-pool-v2-deposit-at',
    new Uint8Array([...new Uint8Array(24), 0, 0, 0, 0, 0, 0xaa, 0x36, 0xa7]), new Uint8Array(20).fill(0x22));
  const rho0 = BigInt('0x' + bytesToHex(prf64(at, 'tacit-pool-v2-deposit-rho', Uint8Array.of(0, 0, 0, 0)))) % R;
  assert.equal(A.depositRho(0), rho0);
  assert.equal('0x' + A.depositInner(0).toString(16).padStart(64, '0'), DEPOSIT0_VECTOR);
  const others = [{ chainId: 1n, pool: AT.pool }, { chainId: AT.chainId, pool: '0x' + '23'.repeat(20) }, { chainId: AT.chainId, pool: AT.pool.toUpperCase().replace('0X', '0x') }];
  const [main, nextPool, sameButCase] = others.map((at2) => poolKeys(rootA, at2));
  for (const o of [main, nextPool]) {
    assert.equal(o.address, A.address, 'one address everywhere');
    assert.equal(o.nk, A.nk);
    const mine = new Set(Array.from({ length: 50 }, (_, k) => A.depositInner(k)));
    for (let k = 0; k < 50; k++) assert.ok(!mine.has(o.depositInner(k)), `deposit ${k} differs between pools`);
  }
  assert.equal(sameButCase.depositInner(7), A.depositInner(7), 'the pool address is read without its case');
  assert.throws(() => poolKeys(rootA).depositInner(0), /numbered in one pool/);
  assert.throws(() => poolKeys(rootA, { chainId: 0n, pool: AT.pool }), /deployment/);
  assert.throws(() => poolKeys(rootA, { chainId: 1n, pool: '0x22' }), /deployment/);
  assert.equal(poolKeys(rootA).address, A.address, 'the address needs no pool');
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
  const shield = (inner, units, memo = empty, asset = ETH) => sc.apply({ kind: 'Shielded', asset, leaf: leafOf(asset, units, inner), index: (index += 2n) - 2n, units, inner, memo });
  shield(A.depositInner(0), 100n);
  shield(B.depositInner(0), 50n); // someone else's
  shield(A.depositInner(GAP - 1), 7n); // the far end of the window
  shield(A.depositInner(GAP + 5), 9n); // found only because the last one widened the window
  assert.equal(sc.nextDeposit, GAP + 6);
  assert.equal(sc.balance(ETH), 116n);
  // a shield whose memo opens to the wallet (a box intent made with a memo) counts by the event's units
  const { s } = seal(asTo(A), 0n, new Uint8Array(32).fill(4));
  const viaMemo = innerOf(A.npk, rhoOf(s));
  shield(viaMemo, 11n, seal(asTo(A), 0n, new Uint8Array(32).fill(4)).memo, 5n);
  assert.equal(sc.balance(5n), 11n);
  // a transfer: one output to A, one to B; it spends A's deposit 0
  const m0 = seal(asTo(A), 30n, new Uint8Array(32).fill(5)), m1 = seal(asTo(B), 70n, new Uint8Array(32).fill(6));
  const out0 = leafOf(ETH, 30n, innerOf(A.npk, rhoOf(m0.s))), out1 = leafOf(ETH, 70n, innerOf(B.npk, rhoOf(m1.s)));
  const nfSpent = sc.notes[0].nf;
  sc.apply({ kind: 'Transacted', asset: ETH, nf: [nfSpent, 0n], out: [out0, out1], index, memos: [m0.memo, m1.memo] });
  index += 2n;
  assert.equal(sc.balance(ETH), 116n - 100n + 30n);
  assert.equal(sc.notes.at(-1).index, index - 2n);
  // a memo that opens to A but names a different leaf is ignored
  sc.apply({ kind: 'Transacted', asset: ETH, nf: [123n, 0n], out: [out0 + 1n, 0n], index, memos: [m0.memo, empty] });
  assert.equal(sc.balance(ETH), 46n);
  assert.throws(() => sc.apply({ kind: 'Shielded', asset: ETH, leaf: 1n, index: 0n, units: 1n, inner: 1n, memo: empty }), /expected/);
  assert.equal(sc.tree.next, index + 2n);
});

t('scan: a deposit past the gap is found only by the wider look', () => {
  const events = [{ inner: A.depositInner(2), units: 5n }, { inner: A.depositInner(2 + GAP + 1), units: 8n }]; // numbers 3 .. 22 left unused
  const run = (gap) => {
    const sc = new Scanner(A, { gap });
    events.forEach((e, i) => sc.apply({ kind: 'Shielded', asset: ETH, leaf: leafOf(ETH, e.units, e.inner), index: BigInt(2 * i), units: e.units, inner: e.inner, memo: empty }));
    return sc;
  };
  assert.equal(run().balance(ETH), 5n, 'the usual window stops 20 past number 2');
  assert.equal(run(WIDE_GAP).balance(ETH), 13n, 'the wider look finds number 23');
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
  const s = new Scanner(poolKeys(new Uint8Array(32).fill(3), AT), { fromBlock: 1n });
  await s.sync(lagging, P0, 12_000n);
  assert.equal(s.block, 10_000n);
  head = 12_000n;
  await s.sync(lagging, P0, 12_000n);
  assert.equal(s.block, 12_000n);
  await assert.rejects(readLogs(async () => { throw new Error('rate limited'); }, P0, 1n, 10n), /rate limited/);
  n++;
}

t('fee by shape: no change note when the notes cover the spend and that fee exactly; else one more note out', () => {
  const sc = new Scanner(A);
  sc.apply({ kind: 'Shielded', asset: ETH, leaf: leafOf(ETH, 1000n, A.depositInner(0)), index: 0n, units: 1000n, inner: A.depositInner(0), memo: empty });
  const fees = [100n, 300n, 400n];
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, exit: 900n, fees }), { outs: 0, fee: 100n }, 'a withdrawal of everything');
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, exit: 800n, fees }), { outs: 1, fee: 300n }, 'change');
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, pay: [{ v: 700n }], fees }), { outs: 1, fee: 300n }, 'a payment of everything');
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, pay: [{ v: 600n }], fees }), { outs: 2, fee: 400n });
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, pay: [{ v: 1n }, { v: 1n }], fees }), { outs: 2, fee: 400n });
  assert.deepEqual(shapeOf({ scanner: sc, asset: ETH, exit: 900n, fees, exclude: new Set([sc.notes[0].nf]) }), { outs: 1, fee: 300n }, 'a held note is not counted');
});

t('memo entropy: the same spend gives the same bytes; any change to the spend gives fresh ones', () => {
  const base = {
    nf: [11n, 0n], slot: 0, asset: ETH, v: 500n, to: asTo(B), chainId: 11155111n, pool: AT.pool, exit: 0n, fee: 900n,
    recipient: '0x' + '00'.repeat(20), relayer: '0x' + '33'.repeat(20), caller: '0x' + '00'.repeat(20), exitData: new Uint8Array(),
  };
  const e0 = bytesToHex(memoEntropy(A, base));
  assert.equal(bytesToHex(memoEntropy(A, { ...base })), e0, 'a retry rebuilds the same memo');
  assert.equal(bytesToHex(memoEntropy(A, { ...base, relayer: base.relayer.toUpperCase().replace('0X', '0x') })), e0, 'address case is not a change');
  assert.equal(bytesToHex(memoEntropy(A, { ...base, exitData: '0x' })), e0, 'exitData as hex or bytes');
  const changes = {
    nf: [11n, 12n], slot: 1, asset: 5n, v: 501n, to: asTo(A), chainId: 1n, pool: '0x' + '23'.repeat(20), exit: 1n, fee: 901n,
    recipient: '0x' + '44'.repeat(20), relayer: '0x' + '34'.repeat(20), caller: '0x' + '55'.repeat(20), exitData: Uint8Array.of(4),
  };
  const seen = new Set([e0]);
  for (const [k, v] of Object.entries(changes)) {
    const e = bytesToHex(memoEntropy(A, { ...base, [k]: v }));
    assert.ok(!seen.has(e), `a change of ${k} gives fresh entropy`);
    seen.add(e);
  }
  assert.notEqual(bytesToHex(memoEntropy(B, base)), e0, 'another wallet, other entropy');
});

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
  asset: ETH, units: 1000n, T, claimInner: 7n, claimMemoHash: '0x' + bytesToHex(keccak_256(empty)), claimFallback: '0x00000000000000000000000000000000000000c1',
  refundInner: 8n, refundMemoHash: '0x' + bytesToHex(keccak_256(empty)), refundFallback: '0x00000000000000000000000000000000000000f1',
};
const now = 1_800_000_000;
// a lock mined at the tip with a 144-block refund: the refund opens no earlier than now + 143 · 300 s
const btc = { lockHeight: 900_000, tipHeight: 900_000, csvBlocks: 144, confs: 1 };
const opens = now + 143 * 300;
t('escrow: the wallet locks only inside the window', () => {
  const ok = escrowLockExit({ ...base, deadline: opens - CLAIM_SLACK_SECS, btc, nowSecs: now });
  assert.equal(ok.exitData.length, 416);
  assert.deepEqual({ x: ok.terms.adaptorX, odd: ok.terms.adaptorOdd }, { x: secp.ProjectivePoint.fromHex(T).toAffine().x, odd: Number(secp.ProjectivePoint.fromHex(T).toAffine().y & 1n) });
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
t('escrow terms: 12 words, the hash lock is zero for an adaptor lock and carried for a hash lock', () => {
  const base2 = { asset: 1n, units: 5n, deadline: 9n, claimInner: 7n, claimMemoHash: 0n, claimFallback: '0x' + '11'.repeat(20), refundInner: 8n, refundMemoHash: 0n, refundFallback: '0x' + '22'.repeat(20) };
  const a = escrowTerms({ ...base2, adaptorX: BigInt('0x' + 'aa'.repeat(32)), adaptorOdd: 1 });
  assert.equal(a.length, 12 * 64);
  assert.equal(a.slice(2 * 64, 3 * 64), 'aa'.repeat(32)); // the whole x
  assert.equal(BigInt('0x' + a.slice(3 * 64, 4 * 64)), 1n); // y parity
  assert.equal(a.slice(4 * 64, 5 * 64), '0'.repeat(64)); // hashlock word is zero
  const h = escrowTerms({ ...base2, hashlock: BigInt('0x' + 'bb'.repeat(32)) });
  assert.equal(h.slice(2 * 64, 4 * 64), '0'.repeat(128)); // adaptor words are zero
  assert.equal(h.slice(4 * 64, 5 * 64), 'bb'.repeat(32));
});
t('escrow, ETH first: the user locks only with the longer deadline, and not for ever', () => {
  assert.equal(ETH_FIRST_MIN_SECS, 3600 + 75 * 1200 + 7200 + 1800);
  assert.equal(ethLock.exitData.length, 416);
  assert.equal(ethLock.terms.adaptorX, secp.ProjectivePoint.fromHex(T).toAffine().x);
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
  // the same x with the other y parity is the point -T: its secret is N - t, so it is another lock
  assert.match(ask({ expect: { ...expect, T: G.multiply(tPriv).negate().toRawBytes(true) } }), /terms differ: adaptor/);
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
  const tx = { proof: new Uint8Array(512).fill(1), root: 2n, asset: ETH, nf: [3n, 0n], out: [4n, 5n], recipient: '0x' + '11'.repeat(20), exit: 6n, relayer: '0x' + '22'.repeat(20), fee: 7n, caller: '0x' + '00'.repeat(20), memo0: new Uint8Array(1152).fill(8), memo1: new Uint8Array(1152).fill(9), exitData: exitData.none() };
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
  const { checkAddress, checkQuote, quoteFees, feeCeilingWei, CEILING_GAS, MAX_TIP_WEI, createPoolV2Wallet } = await import('../dapp/pool-v2/wallet.js');
  const { gasOf, limitOf, pricesOf } = await import('../worker/src/pool-v2-relay.js');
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
  // the ceiling: 1.5M gas (2.4M through a router) at four base fees and a 2 gwei tip, plus a quarter. An honest quote (the relayer's gas
  // limit for the largest shape at its quote price, b x 1.125^3 + its tip capped at 2 gwei, plus its quarter) is under it at any base fee;
  // a tip of 10 gwei at a low base fee is not
  const honest = (kind, base, tip) => (limitOf(gasOf(null, kind, 2)) * pricesOf(base, tip).gasPriceWei * 12_500n) / 10_000n;
  for (const base of [0n, 10n ** 7n, 10n ** 9n, 3n * 10n ** 10n, 5n * 10n ** 11n]) {
    assert.ok(honest('pool', base, MAX_TIP_WEI) < feeCeilingWei(base, CEILING_GAS.transact), String(base));
    for (const kind of ['escrow', 'v2Router', 'swapRouter', 'adapter']) assert.ok(honest(kind, base, MAX_TIP_WEI) < feeCeilingWei(base, CEILING_GAS.other), `${kind} ${base}`);
  }
  assert.ok(honest('pool', 10n ** 8n, 10n * 10n ** 9n) > feeCeilingWei(10n ** 8n, CEILING_GAS.transact));
  // a quote's fees by shape, or its one fee for every shape
  assert.deepEqual(quoteFees({ fee: '9', fees: ['3', '7', '9'] }), [3n, 7n, 9n]);
  assert.deepEqual(quoteFees({ fee: '9' }), [9n, 9n, 9n]);
  assert.deepEqual(quoteFees({ fee: '9', fees: ['3', 'x', '9'] }), [9n, 9n, 9n]);

  // a spend: the quote is checked and the person asked before any proof; a "no" or a bad quote proves nothing and sends nothing
  const chain = { '0x10': null };
  const rpc = async (m) => ({ eth_blockNumber: '0x10', eth_getLogs: [], eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' } })[m] ?? chain[m];
  let proved = 0, submitted = 0, quote = { ...q, fee: '400000', until: Date.now() + 60e3 };
  const relay = { quote: async () => quote, submit: async () => { submitted++; return { id: '0x01', state: 'queued' }; } };
  const asked = [];
  let answer = false;
  const w = createPoolV2Wallet({ root: new Uint8Array(32).fill(3), chainId: 11155111n, pool: '0x' + '77'.repeat(20), rpc, relay, prove: async () => { proved++; throw new Error('not here'); },
    relayers: [R1], confirm: async (c) => { asked.push(c); return answer; } });
  await assert.rejects(w.withdraw({ recipient: R1, asset: ETH, units: 5_000_000n }), (e) => e.cancelled === true);
  assert.equal(asked.length, 1); assert.equal(asked[0].fee, 400000n); assert.equal(asked[0].relayer, R1.toLowerCase()); assert.equal(asked[0].amount, 5_000_000n);
  // at a 1 gwei base fee the ceiling is 1.5M x 6 gwei x 1.25 = 0.01125 ETH, 1,125,000 units
  quote = { ...quote, fee: '1125001' };
  await assert.rejects(w.withdraw({ recipient: R1, asset: ETH, units: 5_000_000n }), /more than this wallet will pay/);
  quote = { ...quote, fee: '400000', relayer: '0x' + '22'.repeat(20) };
  await assert.rejects(w.withdraw({ recipient: R1, asset: ETH, units: 5_000_000n }), /not a relayer this page knows/);
  await assert.rejects(w.withdraw({ recipient: R1, asset: 5n, units: 5_000n }), /maxFee/);
  assert.throws(() => w.withdraw({ recipient: '0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD', asset: ETH, units: 1n }), /checksum/);
  assert.equal(asked.length, 1); assert.equal(proved, 0); assert.equal(submitted, 0);
  n++;
}

// the three client issues the circuit-device review found: a spend can be sent from the person's own wallet (no relayer), a deposit
// number whose transaction was never sent goes back, and a non-dev deployment must be pinned and cannot be overridden from the page
{
  const { createPoolV2Wallet } = await import('../dapp/pool-v2/wallet.js');
  const { pinProblems, deploymentConfig } = await import('../dapp/pool-v2/deployments.js');
  const { poolV2Config } = await import('../dapp/pool-v2/card.js');
  const R1 = '0xD086fAf73a018E567a139264d2eaDa2207BE5E85';
  const rpc = async (m) => ({ eth_blockNumber: '0x10', eth_getLogs: [], eth_getBlockByNumber: { baseFeePerGas: '0x3b9aca00' } })[m] ?? null;
  let touched = 0, proved = 0, asked = 0;
  const relay = { quote: async () => { touched++; throw new Error('relay'); }, submit: async () => { touched++; throw new Error('relay'); } };
  const mem = new Map(), store = { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v) };
  const w = createPoolV2Wallet({ root: new Uint8Array(32).fill(5), chainId: 11155111n, pool: '0x' + '77'.repeat(20), rpc, relay, store,
    prove: async () => { proved++; throw new Error('not here'); }, confirm: async () => { asked++; return true; } });
  // M-1: asking to send it yourself never reaches the relayer or asks for a fee; it needs an Ethereum account, and with no note it stops before any proof
  await assert.rejects(w.withdraw({ recipient: R1, asset: ETH, units: 5n, self: { from: '0x1234' } }), /your Ethereum account/);
  await assert.rejects(w.withdraw({ recipient: R1, asset: ETH, units: 5n, self: { from: R1 } }), /Not enough in this pool/);
  await assert.rejects(w.send({ to: w.address, asset: ETH, units: 5n, self: { from: R1 } }), /Not enough in this pool/);
  assert.equal(touched, 0); assert.equal(asked, 0); assert.equal(proved, 0);
  // M-3: a deposit number whose wallet prompt was refused goes back, but only the newest one
  const c0 = w.shieldCall(ETH, 5n, 10n ** 10n);
  assert.equal(c0.deposit, 0); assert.equal(w.nextDeposit(), 1);
  w.releaseDeposit(c0.deposit);
  assert.equal(w.nextDeposit(), 0);
  const a = w.shieldCall(ETH, 5n, 10n ** 10n), b = w.shieldCall(ETH, 5n, 10n ** 10n);
  assert.deepEqual([a.deposit, b.deposit], [0, 1]);
  w.releaseDeposit(a.deposit); // not the newest: stays reserved
  assert.equal(w.nextDeposit(), 2);
  w.releaseDeposit(b.deposit);
  assert.equal(w.nextDeposit(), 1);
  // M-2: a non-dev entry needs both sha256 pins and a relayer list, or the card refuses it
  const sha = 'ab'.repeat(32);
  const entry = (over = {}) => ({ chainId: 1, deployBlock: 1, verifier: 'ceremony', contracts: { pool: '0x' + '77'.repeat(20) }, rpc: 'r', api: 'a', relayers: [R1], wasm: 'w', wasmSha256: sha, zkey: 'z', zkeySha256: sha, ...over });
  assert.deepEqual(pinProblems(entry()), []);
  assert.deepEqual(pinProblems(entry({ wasmSha256: undefined })), ['wasmSha256']);
  assert.deepEqual(pinProblems(entry({ zkeySha256: 'xyz' })), ['zkeySha256']);
  assert.deepEqual(pinProblems(entry({ relayers: [] })), ['relayers']);
  assert.deepEqual(pinProblems(entry({ relayers: null, wasmSha256: '' })), ['wasmSha256', 'relayers']);
  assert.deepEqual(pinProblems(entry({ verifier: 'dev', wasmSha256: undefined, zkeySha256: undefined, relayers: null })), []);
  assert.equal(deploymentConfig(1, { 1: entry({ zkeySha256: undefined }) }), null);
  assert.equal(deploymentConfig(1, { 1: entry() }).pool, '0x' + '77'.repeat(20));
  // the page's own config (global or localStorage) replaces a dev preview or a local setup, but never a pinned deployment on its chain
  const keep = { g: globalThis.__tacitPoolV2, l: globalThis.localStorage };
  const evil = { pool: '0x' + '66'.repeat(20), chainId: '1', relayers: null, wasm: 'http://evil/w', zkey: 'http://evil/z' };
  try {
    globalThis.__tacitPoolV2 = { ...evil, chainId: '31337' };
    assert.equal(poolV2Config().pool, evil.pool); // a local chain: the override stands
    globalThis.__tacitPoolV2 = { ...evil, chainId: '11155111' };
    assert.equal(poolV2Config().pool, evil.pool); // Sepolia is a dev preview today: the override stands
    delete globalThis.__tacitPoolV2;
    globalThis.localStorage = { getItem: () => JSON.stringify({ ...evil, chainId: '11155111' }) };
    assert.equal(poolV2Config().pool, evil.pool);
    // a pinned, non-dev deployment on that chain: the override is ignored, in both places, and the deployed entry runs
    const live = { 1: entry() };
    globalThis.__tacitPoolV2 = { ...evil, chainId: '1' };
    assert.equal(poolV2Config(live).pool, '0x' + '77'.repeat(20));
    delete globalThis.__tacitPoolV2;
    globalThis.localStorage = { getItem: () => JSON.stringify({ ...evil, chainId: '1' }) };
    assert.equal(poolV2Config(live).pool, '0x' + '77'.repeat(20));
    // an unpinned non-dev entry is not "pinned": the override stands rather than running unpinned files
    assert.equal(poolV2Config({ 1: entry({ zkeySha256: undefined }) }).pool, evil.pool);
  } finally { globalThis.__tacitPoolV2 = keep.g; if (keep.l === undefined) delete globalThis.localStorage; else globalThis.localStorage = keep.l; }
  n++;
}

// the tree hashed once per batch: the same root and paths as one pair at a time, in one batch or several
{
  const { Tree } = await import('../dapp/pool-v2/model.js');
  const one = new Tree(), batch = new Tree(), parts = new Tree();
  const pairs = Array.from({ length: 37 }, (_, i) => [BigInt(i * 7 + 1), i % 3 ? BigInt(i * 11 + 2) : 0n]);
  pairs.forEach(([l, r]) => one.insertPair(l, r));
  pairs.forEach(([l, r]) => batch.placePair(l, r));
  pairs.forEach(([l, r], i) => { parts.placePair(l, r); if (i % 5 === 0) parts.settle(); });
  for (const tr of [batch, parts]) {
    assert.equal(tr.root(), one.root());
    for (const i of [0n, 1n, 17n, 40n, 73n]) assert.deepEqual(tr.path(i), one.path(i));
  }
  assert.equal(new Tree().root(), (await import('../dapp/pool-v2/model.js')).ZEROS[32]);
  n++;
}

// a scan follows the pool, or starts over: a batch that does not follow the tree changes nothing; a chain reorganised under the scan, or a
// node whose logs give another root than the pool's own, starts a fresh scan, and a second miss is an error before anything is spent
{
  const { createPoolV2Wallet } = await import('../dapp/pool-v2/wallet.js');
  const { Tree } = await import('../dapp/pool-v2/model.js');
  const P = '0x' + '77'.repeat(20), DEPLOY = 3n, root = new Uint8Array(32).fill(3);
  const me = poolKeys(root, { chainId: 11155111n, pool: P });
  const w32 = (x) => BigInt(x).toString(16).padStart(64, '0');
  const shieldLog = (block, index, units, inner, asset = ETH) => ({ block, index, leaf: leafOf(asset, units, inner),
    raw: { topics: [TOPIC.Shielded, '0x' + w32(asset), '0x' + '0'.repeat(24) + '44'.repeat(20)], blockNumber: '0x' + block.toString(16), logIndex: '0x0', transactionHash: '0x00',
      data: '0x' + [leafOf(asset, units, inner), index, units, inner, 160n, 0n].map(w32).join('') } });
  // the chain: logs by block; root() at a block is the tree of the logs up to it (or what a lying node says)
  let logs = [], head = 10n, lie = null, behind = false;
  const rootAt = (b) => { const tr = new Tree(); for (const l of logs) if (l.block <= b) tr.insertPair(l.leaf, 0n); return tr.root(); };
  const reads = [];
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') { reads.push([BigInt(p[0].fromBlock), BigInt(p[0].toBlock)]); return logs.filter((l) => l.block >= BigInt(p[0].fromBlock) && l.block <= BigInt(p[0].toBlock)).map((l) => l.raw); }
    if (m === 'eth_call') { assert.equal(p[0].data, '0x' + SEL_ROOT); if (behind) throw new Error('header not found'); return '0x' + w32(lie ?? rootAt(BigInt(p[1]))); }
    throw new Error(m);
  };
  const w = createPoolV2Wallet({ root, chainId: 11155111n, pool: P, deployBlock: DEPLOY, rpc, relay: {}, prove: async () => { throw new Error('no'); } });
  logs = [shieldLog(5n, 0n, 100n, me.depositInner(0)), shieldLog(7n, 2n, 40n, me.depositInner(1))];
  await w.sync();
  assert.equal(w.balance(ETH), 140n); assert.equal(w.block, 10n);
  // block 7 is reorganised away and its deposit mined again in block 11 at the same index, with a third in 12: the new logs do not follow the
  // tree (index 2 again), so the scan starts over and finds both deposits once
  logs = [logs[0], { ...shieldLog(11n, 2n, 40n, me.depositInner(1)) }, shieldLog(12n, 4n, 5n, me.depositInner(2))];
  head = 12n; reads.length = 0;
  await w.sync();
  assert.equal(w.balance(ETH), 145n);
  assert.deepEqual(reads, [[11n, 12n], [DEPLOY, 12n]], 'the batch that did not follow, then a fresh scan from the deploy block');
  // a reorganised block with as many insertions: block 12's deposit becomes someone else's. Nothing after it fails to follow, but the root
  // at the next block is not the scan's: a fresh scan drops the note that is no longer there
  logs = [logs[0], logs[1], shieldLog(12n, 4n, 5n, B.depositInner(0)), shieldLog(13n, 6n, 1n, me.depositInner(3))];
  head = 13n; reads.length = 0;
  await w.sync();
  assert.equal(w.balance(ETH), 141n);
  assert.deepEqual(reads, [[13n, 13n], [DEPLOY, 13n]]);
  // a node whose root is not the logs' twice over: an error, and a spend proves nothing
  lie = 12345n;
  await assert.rejects(w.sync(), /do not match the pool/);
  await assert.rejects(w.withdraw({ recipient: '0x' + '55'.repeat(20), asset: ETH, units: 1n, maxFee: 1n }), /do not match the pool/);
  // a node that cannot answer for the block leaves the check to the next sync
  lie = null; behind = true; head = 14n; reads.length = 0;
  await w.sync();
  assert.equal(w.balance(ETH), 141n); assert.equal(w.block, 14n);
  assert.deepEqual(reads, [[14n, 14n]]);
  behind = false;
  await w.sync();
  // the scanner itself: a batch whose second log does not follow applies nothing, and stays readable
  const sc = new Scanner(me, { fromBlock: DEPLOY });
  logs = [shieldLog(5n, 0n, 100n, me.depositInner(0)), shieldLog(6n, 4n, 9n, me.depositInner(1))];
  await assert.rejects(sc.sync(rpc, P, 6n), (e) => e.diverged === true);
  assert.equal(sc.tree.next, 0n); assert.equal(sc.balance(ETH), 0n); assert.equal(sc.block, DEPLOY - 1n);
  n++;
}

// the scan kept between visits: sealed, opened by the same wallet only, goes on from its block, and a copy that does not open or match is dropped
{
  const { createPoolV2Wallet } = await import('../dapp/pool-v2/wallet.js');
  const { Tree } = await import('../dapp/pool-v2/model.js');
  const P = '0x' + '78'.repeat(20), DEPLOY = 3n, root = new Uint8Array(32).fill(4);
  const me = poolKeys(root, { chainId: 11155111n, pool: P });
  const w32 = (x) => BigInt(x).toString(16).padStart(64, '0');
  const shieldLog = (block, index, units, inner) => ({ block, leaf: leafOf(ETH, units, inner),
    raw: { topics: [TOPIC.Shielded, '0x' + w32(ETH), '0x' + '0'.repeat(24) + '44'.repeat(20)], blockNumber: '0x' + block.toString(16), logIndex: '0x0', transactionHash: '0x00',
      data: '0x' + [leafOf(ETH, units, inner), index, units, inner, 160n, 0n].map(w32).join('') } });
  let logs = [shieldLog(5n, 0n, 100n, me.depositInner(0)), shieldLog(6n, 2n, 7n, B.depositInner(0)), shieldLog(8n, 4n, 40n, me.depositInner(1))], head = 10n;
  const reads = [];
  const rpc = async (m, p) => {
    if (m === 'eth_blockNumber') return '0x' + head.toString(16);
    if (m === 'eth_getLogs') { reads.push(BigInt(p[0].fromBlock)); return logs.filter((l) => l.block >= BigInt(p[0].fromBlock) && l.block <= BigInt(p[0].toBlock)).map((l) => l.raw); }
    if (m === 'eth_call') { const tr = new Tree(); for (const l of logs) if (l.block <= BigInt(p[1])) tr.insertPair(l.leaf, 0n); return '0x' + w32(tr.root()); }
    throw new Error(m);
  };
  const disk = new Map();
  const scanStore = { get: async (k) => disk.get(k) ?? null, set: async (k, v) => { disk.set(k, v); } };
  const open = (r = root, st = scanStore) => createPoolV2Wallet({ root: r, chainId: 11155111n, pool: P, deployBlock: DEPLOY, rpc, relay: {}, prove: async () => { throw new Error('no'); }, scanStore: st });
  await open().sync();
  assert.equal(disk.size, 1);
  const [[name, sealed]] = [...disk];
  const text = new TextDecoder('latin1').decode(sealed);
  assert.ok(!text.includes(logs[0].leaf.toString(16)) && !name.includes(me.short.slice(8, 24)), 'the store holds nothing it can read: no leaf, no address');
  // the next visit goes on from block 10, and finds a new deposit
  logs.push(shieldLog(12n, 6n, 3n, me.depositInner(2))); head = 13n; reads.length = 0;
  const again = open();
  await again.sync();
  assert.deepEqual(reads, [11n]);
  assert.equal(again.balance(ETH), 143n); assert.equal(again.nextDeposit(), 3);
  // another wallet in the same store: a copy of its own, none of the first's
  reads.length = 0;
  const other = open(new Uint8Array(32).fill(5));
  await other.sync();
  assert.deepEqual(reads, [DEPLOY]); assert.equal(disk.size, 2);
  // a copy changed on disk does not open: a scan from the deploy block
  const good = disk.get(name), bad = good.slice(); bad[40] ^= 1; disk.set(name, bad);
  reads.length = 0;
  const w3 = open();
  await w3.sync();
  assert.deepEqual(reads, [DEPLOY]); assert.equal(w3.balance(ETH), 143n);
  // a kept copy from a chain since reorganised (block 12's deposit is someone else's now): its root is not the pool's, so a fresh scan
  logs[3] = shieldLog(12n, 6n, 3n, B.depositInner(1)); head = 14n; reads.length = 0;
  const w4 = open();
  await w4.sync();
  assert.deepEqual(reads, [14n, DEPLOY]); assert.equal(w4.balance(ETH), 140n);
  // a kept copy no node can check yet (a chain begun again, or a node behind it): a fresh scan, not the kept notes
  const was = head; head = 9n; reads.length = 0;
  const behind = async (m, p) => (m === 'eth_call' && BigInt(p[1]) > head ? Promise.reject(new Error('header not found')) : rpc(m, p));
  const w6 = createPoolV2Wallet({ root, chainId: 11155111n, pool: P, deployBlock: DEPLOY, rpc: behind, relay: {}, prove: async () => { throw new Error('no'); }, scanStore });
  await w6.sync();
  assert.deepEqual(reads, [DEPLOY]); assert.equal(w6.balance(ETH), 140n); assert.equal(w6.block, 9n);
  head = was;
  // "Look further" scans from the deploy block whatever is kept
  reads.length = 0;
  const w5 = open();
  await w5.rescan({ gap: WIDE_GAP });
  assert.deepEqual(reads, [DEPLOY]);
  // and a kept snapshot holds the same tree and notes as the scan it came from
  const sc = new Scanner(me, { fromBlock: DEPLOY });
  await sc.sync(rpc, P, 14n);
  const back = Scanner.restore(me, JSON.parse(JSON.stringify(sc.snapshot())), { fromBlock: DEPLOY });
  assert.equal(back.tree.root(), sc.tree.root()); assert.equal(back.block, sc.block); assert.equal(back.balance(ETH), sc.balance(ETH));
  assert.deepEqual(back.notes.map((x) => x.nf), sc.notes.map((x) => x.nf));
  const snap = sc.snapshot(); snap.notes[0].leaf = '1';
  assert.throws(() => Scanner.restore(me, snap), /not in the kept tree/);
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

// An ERC-20's id: v1 hashes (tag, chain, token) with sha256; pool v2 lists that hash mod R. The vectors are the three tokens that have
// crossed out of the live v1 pool, pinned as literals and also pinned in contracts/poolv2/test/PoolV2Registry.t.sol (the Solidity side).
{
  const v = [
    ['0xdAC17F958D2ee523a2206206994597C13D831ec7', 0xc50e8dd9666f64a23e5457d686382901f08aaea3554328fc4ac25d2f9fac6c00n], // USDT
    ['0xE0f63A424a4439cBE457D80E4f4b51aD25b2c56C', 0x45addc633189749428e8fc36ea4ca067fcb4b0c7abc186a095360db10dbe0b48n], // SPX
    ['0xE7C3D8C9a439feDe00D2600032D5dB0Be71C3c29', 0xf85dba0b0a3fbc4f69bbf8683f911635eba366f0c9c32a8d4cdc9ef132b4a248n], // JPYC
  ];
  for (const [token, hash] of v) {
    assert.equal(v1TokenId(1, token), hash);
    assert.equal(v1TokenId(1, token.toLowerCase()), hash); // case-insensitive address
    assert.equal(tokenAssetId(1, token), hash % R);
    assert.ok(tokenAssetId(1, token) < R);
  }
  assert.ok(v1TokenId(1, v[0][0]) >= R && tokenAssetId(1, v[0][0]) !== v1TokenId(1, v[0][0])); // USDT is above R: the two ids differ
  assert.equal(tokenAssetId(1, v[1][0]), v1TokenId(1, v[1][0])); // SPX is below R: equal
  assert.notEqual(v1TokenId(11155111, v[0][0]), v1TokenId(1, v[0][0])); // the chain is part of the id
  assert.throws(() => v1TokenId(1, '0x1234')); // not a 20-byte address
  n++;
}

console.log(`pool-v2 wallet: ${n} checks passed`);
