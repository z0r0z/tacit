// Ethereum transaction hashes in fast bridge swap records (issue #108):
//   - forward (el):  lock.txHash, lock.sentTxHash, claim.txHash, refund.txHash, refund.sentTxHash
//   - reverse (bl):  evmOffer.lockTxHash, claim.txHash, claim.sentTxHash
//   - lock scan / pool UX: scanLockLeaves lockTxHashes -> stealthLockPosition txHash, settleFromAccount onSent + err.txHash
//   node tests/fastbridge-evm-txhashes.test.mjs

import assert from 'node:assert/strict';
import { makeFastBridgeEvm, makeOwnLockFinder, sealLockMemo, lockMemoKey } from '../dapp/fastbridge-evm.js';
import { makeEthereumLocker, recordFromLockMemo } from '../dapp/fastbridge-el.js';
import { makeBitcoinLocker } from '../dapp/fastbridge-bl.js';
import { makeConfidentialLockScan } from '../dapp/confidential-lock-scan.js';
import { makeConfidentialPool } from '../dapp/confidential-pool.js';
import { makeConfidentialPoolUx } from '../dapp/confidential-pool-ux.js';
import * as X from '../dapp/adaptor-xswap.js';
import { secp, keccak_256, sha256, hmac, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
import { G, SECP_N, pedersenCommit } from '../dapp/bulletproofs.js';

const pool = makeConfidentialPool({ secp, keccak256: keccak_256, sha256 });
const lockScan = makeConfidentialLockScan({ pool });
const hmacSha256 = (k, m) => hmac(sha256, k, m);
const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const bytes32 = (h) => String(h).replace(/^0x/, '').padStart(64, '0');
const encBytes = (h) => { const b = String(h).replace(/^0x/, ''); return word(b.length / 2) + b + '0'.repeat((64 - (b.length % 64)) % 64); };
const encB32Arr = (items) => word(items.length) + items.map(bytes32).join('');
const encBytesArr = (items) => { const e = items.map(encBytes); let off = items.length * 32, head = ''; for (const x of e) { head += word(off); off += x.length / 2; } return word(items.length) + head + e.join(''); };
const sel = (sig) => hex(keccak_256(new TextEncoder().encode(sig)).slice(0, 4));
const tuple = ({ publicValues, proof, memos }) => { const a = encBytes(publicValues), b = encBytes(proof), c = encBytesArr(memos); const o1 = 96, o2 = o1 + a.length / 2, o3 = o2 + b.length / 2; return word(o1) + word(o2) + word(o3) + a + b + c; };
const settle = (call) => '0x' + sel('settle(bytes,bytes,bytes[])') + tuple(call);
function relaySettle(calls) {
  const tuples = calls.map(tuple); let pos = calls.length * 32; const heads = [];
  for (const t of tuples) { heads.push(word(pos)); pos += t.length / 2; }
  const arr = word(calls.length) + heads.join('') + tuples.join('');
  const fa = encB32Arr([]), mo = encB32Arr([]), rc = encB32Arr(['0x' + '11'.repeat(20)]), bp = encB32Arr([word(10000)]);
  const oC = 160, oF = oC + arr.length / 2, oM = oF + fa.length / 2, oR = oM + mo.length / 2, oB = oR + rc.length / 2;
  return '0x' + sel('relaySettle((bytes,bytes,bytes[])[],address[],uint256[],address[],uint256[])') + word(oC) + word(oF) + word(oM) + word(oR) + word(oB) + arr + fa + mo + rc + bp;
}
function settleWithTip({ publicValues, proof, memos }, tipTo = '0x' + '22'.repeat(20)) {
  const a = encBytes(publicValues), b = encBytes(proof), c = encBytesArr(memos);
  const o1 = 128, o2 = o1 + a.length / 2, o3 = o2 + b.length / 2;
  return '0x70b16a7d' + word(o1) + word(o2) + word(o3) + bytes32(tipTo) + a + b + c;
}
function publicValues({ leaves = [], nullifiers = [], lockLeaves = [], lockNullifiers = [], adaptorClaimS = [] } = {}) {
  const z32 = bytes32('0x' + '00'.repeat(32));
  const dyn = (enc) => ({ dyn: enc });
  const F = [
    { st: word(1) }, { st: z32 }, { st: z32 }, dyn(encB32Arr(nullifiers)), dyn(encB32Arr(leaves)), dyn(encB32Arr([])),
    dyn(word(0)), dyn(word(0)), dyn(encB32Arr([])), dyn(word(0)), dyn(encB32Arr([])),
    { st: z32 }, { st: z32 }, dyn(word(0)), dyn(word(0)), { st: word(0) }, { st: z32 },
    dyn(encB32Arr(lockLeaves)), dyn(encB32Arr(lockNullifiers)), dyn(encB32Arr(adaptorClaimS)), { st: word(0) },
  ];
  let head = '', tail = '', pos = F.length * 32;
  for (const f of F) { if (f.st != null) head += f.st; else { head += word(pos); tail += f.dyn; pos += f.dyn.length / 2; } }
  return '0x' + word(32) + head + tail;
}

const POOL = '0x000000000Ed1eabD231Be41d93b719056F7febFC';
const RELAYER = '0x000000009C28617AC88B52Eae5EFaAcdD4aC34c3';
const FORWARDER = '0x0000008353ee6Dea1236544938C546E27010416D';
const RELAYED = hex(keccak_256(new TextEncoder().encode('Relayed(address,address,uint256,uint256)')));
const ASSET = '0x' + 'f0'.repeat(32);
const TX_LOCK = '0x' + '11'.repeat(32);
const TX_LOCK_2 = '0x' + '12'.repeat(32);
const TX_CLAIM = '0x' + '22'.repeat(32);
const TX_REFUND = '0x' + '33'.repeat(32);
const TX_SENT = '0x' + '44'.repeat(32);
const TX_SENT_2 = '0x' + '55'.repeat(32);
const TX_SPOOF = '0x' + '99'.repeat(32);
const SEED = new Uint8Array(32).fill(7);
const PRIV = new Uint8Array(32).fill(9);
const PUB = G.multiply(9n).toRawBytes(true);
const XONLY = PUB.slice(1);

const tVal = 0x1234567890abcdefn % SECP_N, Tpt = G.multiply(tVal);
const sTilde = 0xabcdef0123456789n % SECP_N;
const zReal = '0x' + ((sTilde + tVal) % SECP_N).toString(16).padStart(64, '0');
const zBad = '0x' + '08'.repeat(32);
const lockNu = '0x' + 'ab'.repeat(32);
const lockLeaf = '0x' + 'cd'.repeat(32);

const tick = () => new Promise((r) => setTimeout(r, 0));
const memStore = (initial = []) => {
  const m = new Map(initial.map((r) => [r.id, JSON.stringify(r)]));
  return { get: async (id) => (m.has(id) ? JSON.parse(m.get(id)) : null), put: async (r) => { m.set(r.id, JSON.stringify(r)); }, list: async () => [...m.values()].map((v) => JSON.parse(v)) };
};

function makeFindClaimEvm(txs, { relayStatus = null, trace = undefined, quorum = null } = {}) {
  const byHash = new Map(txs.map((x) => [x.hash.toLowerCase(), x]));
  const ux = {
    pool, lockScan,
    rpc: async (m, p) => {
      if (m === 'eth_getStorageAt') return '0x' + '00'.repeat(31) + '01';
      if (m === 'eth_getTransactionByHash') { const x = byHash.get(String(p[0]).toLowerCase()); return x ? { input: x.input, to: x.to } : null; }
      if (m === 'eth_getTransactionReceipt') {
        const x = byHash.get(String(p[0]).toLowerCase());
        if (!x) return null;
        const toRelayer = x.to === RELAYER.toLowerCase(), n = toRelayer ? lockScan.decodeSettleCalls(x.input).calls.length : 0;
        return { status: '0x1', blockNumber: '0x30', logs: toRelayer ? [{ address: RELAYER, topics: ['0x' + RELAYED, '0x' + word(0), '0x' + word(0)], data: '0x' + word(n) + word(x.landed ?? n) }] : [] };
      }
      if (m === 'eth_blockNumber') return '0x100';
      if (m === 'eth_getBlockByNumber') return { timestamp: '0x' + (1_700_000_000 + (p[0] === 'latest' ? 256 : parseInt(p[0], 16)) * 12).toString(16) };
      throw new Error('stub: ' + m);
    },
    fetchEvents: async () => txs.map((x, i) => ({ type: 'NullifiersSpent', txHash: x.hash, blockNumber: 30 + i, logIndex: 1 })),
    identity: () => ({ pubHex: '0x00' }), chainBindingHex: () => '0x' + '00'.repeat(32),
    relay: { status: async () => (typeof relayStatus === 'function' ? relayStatus() : { status: relayStatus }) },
  };
  return makeFastBridgeEvm({ ux, secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL, trace, quorum });
}

const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ── 1. scanLockLeaves -> lockTxHashes -> stealthLockPosition / makeOwnLockFinder / recordFromLockMemo ──
test('scanLockLeaves records lockTxHashes across LockLeavesInserted and legacy calldata scans, and feeds makeOwnLockFinder + recordFromLockMemo', async () => {
  const leafA = '0x' + 'aa'.repeat(32), leafB = '0x' + 'bb'.repeat(32), leafC = '0x' + 'cc'.repeat(32);
  const events = [
    { type: 'LockLeavesInserted', txHash: TX_LOCK.toUpperCase(), blockNumber: 10, logIndex: 0, firstLockIndex: 0, lockLeaves: [leafA, leafB] },
    { type: 'LockLeavesInserted', txHash: TX_LOCK_2, blockNumber: 11, logIndex: 0, firstLockIndex: 2, lockLeaves: [leafC] },
  ];
  const res = await lockScan.scanLockLeaves({ events, getTxInput: async () => null });
  assert.deepEqual(res.lockTxHashes, [TX_LOCK.toUpperCase(), TX_LOCK.toUpperCase(), TX_LOCK_2]);

  // legacy fallback (LeavesInserted / NullifiersSpent without LockLeavesInserted)
  const nf = '0x' + 'dd'.repeat(32);
  const legCall = { publicValues: publicValues({ nullifiers: [nf], lockLeaves: [leafA] }), proof: '0x01', memos: ['0x1234'] };
  const legRes = await lockScan.scanLockLeaves({
    events: [{ type: 'NullifiersSpent', txHash: TX_LOCK, blockNumber: 10, logIndex: 0, nullifiers: [nf] }],
    getTxInput: async () => settle(legCall),
  });
  assert.deepEqual(legRes.lockTxHashes, [TX_LOCK]);

  // makeOwnLockFinder + recordFromLockMemo carry lock.txHash into recovered records
  const swapId = 'ab'.repeat(36), deadline = 1_800_010_000, amount = 5000n;
  const rEvmLock = X.evmLockBlinding({ seed: SEED, swapId: Uint8Array.from(swapId.match(/../g).map((x) => parseInt(x, 16))), T: Tpt });
  const rOut = '34'.repeat(32), recipient = '56'.repeat(32);
  const realLeaf = '0x' + bytesToHex(X.adaptorLockLeaf({ asset: ASSET.slice(2), L: pedersenCommit(amount, rEvmLock), T: Tpt, deadline, recipient, locker: bytesToHex(XONLY) }));
  const offer = {
    T: bytesToHex(Tpt.toRawBytes(true)),
    btc: { txid: '78'.repeat(32), vout: 0, csvBlocks: 144, value: '5000', lockerXonly: '9a'.repeat(32), rLock: 'bc'.repeat(32) },
    evm: { amount: String(amount), recipient, rOut },
  };
  const memo = sealLockMemo({ hmacSha256, key: lockMemoKey({ hmacSha256, walletPriv: PRIV }), swapId, offer, deadline });
  const ux = { scanLockSet: async () => ({ lockLeaves: [realLeaf], lockMemos: [memo], lockMemoCandidates: [[memo]], lockTxHashes: [TX_LOCK.toUpperCase()] }) };
  const found = await makeOwnLockFinder({ ux, hmacSha256, walletPriv: PRIV })();
  assert.equal(found.length, 1);
  assert.equal(found[0].txHash, TX_LOCK);
  const rec = recordFromLockMemo({ memo: found[0], seed: SEED, refundXonly: XONLY, claimerPub: PUB, btcAsset: 'f0'.repeat(32), evmAsset: ASSET.slice(2), lockNullifier: pool.nullifier, now: 1_800_000_000 });
  assert.equal(rec.lock.txHash, TX_LOCK);
});

// ── 2. Forward lock: lock.txHash (from lockPosition, jobStatus, postProven) & lock.sentTxHash (from broadcastHashes, selfSettle onSent/revert, postProven revert) ──
test('forward el: records lock.txHash from lockPosition, relay jobStatus, and own postProven', async () => {
  // 2a. lockPosition when lock already exists before building
  {
    const id = '10'.repeat(36);
    const seed = SEED, T = Tpt;
    const rEvmLock = X.evmLockBlinding({ seed, swapId: Uint8Array.from(id.match(/../g).map((x) => parseInt(x, 16))), T });
    const expected = '0x' + bytesToHex(X.adaptorLockLeaf({ asset: ASSET.slice(2), L: pedersenCommit(5000n, rEvmLock), T, deadline: 2_000_000_000, recipient: '56'.repeat(32), locker: bytesToHex(XONLY) }));
    const store = memStore([{
      v: 1, role: 'el', id, phase: 'locking', created: 1_700_000_000, deadline: 2_000_000_000,
      offer: { T: bytesToHex(T.toRawBytes(true)), btc: { asset: 'f0'.repeat(32), value: '5000', txid: '78'.repeat(32), vout: 0, csvBlocks: 144, lockerXonly: '9a'.repeat(32) }, evm: { asset: ASSET.slice(2), amount: '5000', recipient: '56'.repeat(32), rOut: '34'.repeat(32) } },
    }]);
    const el = makeEthereumLocker({
      seed, now: () => 1_700_000_100, store, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {},
      evm: { now: async () => 1_700_000_100, refundKey: async () => ({ xonly: XONLY }), lockNullifier: pool.nullifier, lockPosition: async (leaf) => (leaf === expected ? { lIndex: 0, lPath: [], lockSetRoot: '0x' + '00'.repeat(32), txHash: TX_LOCK.toUpperCase() } : null) },
    });
    const out = await el.step(await store.get(id));
    assert.equal(out.phase, 'locked');
    assert.equal(out.lock.txHash, TX_LOCK);
  }

  // 2b. relay jobStatus settled before lockPosition catches up -> records lock.txHash; then lockPosition confirms it
  {
    const id = '11'.repeat(36);
    let pos = null, lockCount = '0x0';
    const store = memStore([{
      v: 1, role: 'el', id, phase: 'locking', created: 1_700_000_000, deadline: 2_000_000_000,
      lock: { lockLeaf, lockNu, jobId: 'j-lock', op: { op: {} } },
      offer: { T: bytesToHex(Tpt.toRawBytes(true)), btc: { asset: 'f0'.repeat(32), value: '5000', txid: '78'.repeat(32), vout: 0, csvBlocks: 144, lockerXonly: '9a'.repeat(32) }, evm: { asset: ASSET.slice(2), amount: '5000', recipient: '56'.repeat(32), rOut: '34'.repeat(32) } },
    }]);
    const evm = makeFastBridgeEvm({
      ux: { pool, lockScan, rpc: async () => lockCount, stealthLockPosition: async () => pos, relay: { status: async () => ({ status: 'settled', txHash: TX_LOCK.toUpperCase() }) } },
      secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
    });
    const el = makeEthereumLocker({ seed: SEED, now: () => 1_700_000_100, store, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {}, evm: { ...evm, now: async () => 1_700_000_100 } });
    const mid = await el.step(await store.get(id));
    assert.equal(mid.phase, 'locking');
    assert.equal(mid.lock.sentTxHash, TX_LOCK, 'records job txHash as sentTxHash while waiting on lockPosition');
    assert.equal(mid.lock.txHash, undefined, 'does not claim lock.txHash before lockPosition confirms it in the pool');
    lockCount = '0x1';
    pos = { lIndex: 1, lPath: [], lockSetRoot: '0x' + '00'.repeat(32), txHash: TX_LOCK_2 };
    const done = await el.step(await store.get(id));
    assert.equal(done.phase, 'locked');
    assert.equal(done.lock.txHash, TX_LOCK_2, 'chain lockPosition txHash is recorded once confirmed in the pool');
  }

  // 2c. postProven via own account: records lock.txHash on success, lock.sentTxHash on revert/timeout
  {
    const id = '12'.repeat(36);
    const baseRec = () => ({
      v: 1, role: 'el', id, phase: 'locking', created: 1_700_000_000, deadline: 2_000_000_000,
      lock: { lockLeaf, lockNu, proveJob: 'p1', proveAt: 1_700_000_000, op: { op: {}, lockMemos: ['0x01'] } },
      offer: { T: bytesToHex(Tpt.toRawBytes(true)), btc: { asset: 'f0'.repeat(32), value: '5000', txid: '78'.repeat(32), vout: 0, csvBlocks: 144, lockerXonly: '9a'.repeat(32) }, evm: { asset: ASSET.slice(2), amount: '5000', recipient: '56'.repeat(32), rOut: '34'.repeat(32) } },
    });
    const makeUx = () => ({
      pool, lockScan,
      rpc: async (m) => (m === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : m === 'eth_gasPrice' ? '0x3b9aca00' : '0x0'),
      stealthLockPosition: async () => null,
      relay: { status: async () => ({ status: 'proven', publicValues: '0xaa', proof: '0xbb', memos: ['0x01'] }), submitOp: async () => ({ jobId: 'fallback-job' }) },
    });
    // success
    const storeOk = memStore([baseRec()]);
    const evmOk = makeFastBridgeEvm({
      ux: makeUx(), secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
      ownAccount: { address: '0x' + '11'.repeat(20) }, selfSettle: async () => ({ txHash: TX_LOCK }),
    });
    const elOk = makeEthereumLocker({ seed: SEED, now: () => 1_700_000_100, store: storeOk, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {}, evm: { ...evmOk, now: async () => 1_700_000_100 } });
    const outOk = await elOk.step(await storeOk.get(id));
    assert.equal(outOk.lock.txHash, TX_LOCK);

    // revert after broadcast (onSent fires, then throws)
    const storeBad = memStore([baseRec()]);
    const evmBad = makeFastBridgeEvm({
      ux: makeUx(), secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
      ownAccount: { address: '0x' + '11'.repeat(20) },
      selfSettle: async (x) => { x.onSent?.(TX_SENT); throw new Error('reverted'); },
    });
    const elBad = makeEthereumLocker({ seed: SEED, now: () => 1_700_000_100, store: storeBad, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {}, evm: { ...evmBad, now: async () => 1_700_000_100 } });
    const outBad = await elBad.step(await storeBad.get(id));
    assert.equal(outBad.lock.sentTxHash, TX_SENT);
    assert.equal(outBad.lock.jobId, 'fallback-job');
  }
});

test('forward el: records lock.sentTxHash from stuck selfSettle and failed relay broadcastHashes', async () => {
  // 2d. in-flight stuck selfSettle calls onSent -> recorded immediately on next poll, then replaced/paired with txHash once mined
  let t = 0, finish;
  const pendingSend = new Promise((r) => { finish = r; });
  const id = '13'.repeat(36);
  const store = memStore([{
    v: 1, role: 'el', id, phase: 'locking', created: 1_700_000_000, deadline: 2_000_000_000,
    lock: { lockLeaf, lockNu, jobId: 'own-adaptorlock-1', op: { op: {}, lockMemos: ['0x'] } },
    offer: { T: bytesToHex(Tpt.toRawBytes(true)), btc: { asset: 'f0'.repeat(32), value: '5000', txid: '78'.repeat(32), vout: 0, csvBlocks: 144, lockerXonly: '9a'.repeat(32) }, evm: { asset: ASSET.slice(2), amount: '5000', recipient: '56'.repeat(32), rOut: '34'.repeat(32) } },
  }]);
  const ux = {
    pool, lockScan,
    rpc: async (m) => (m === 'eth_getBalance' ? '0x' + (10n ** 18n).toString(16) : m === 'eth_gasPrice' ? '0x3b9aca00' : '0x0'),
    stealthLockPosition: async () => null,
    relay: { prove: async () => ({ jobId: 'p1', publicValues: '0x01', proof: '0x02', memos: ['0x'] }), landed: async () => {} },
  };
  const evm = makeFastBridgeEvm({
    ux, secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
    ownAccount: { address: '0x' + '11'.repeat(20) }, clock: () => t,
    selfSettle: async (x) => { x.onSent?.(TX_SENT); return pendingSend; },
  });
  const el = makeEthereumLocker({ seed: SEED, now: () => 1_700_000_100, store, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {}, evm: { ...evm, now: async () => 1_700_000_100 } });
  await el.step(await store.get(id)); await tick(); await tick();
  const stuck = await el.step(await store.get(id));
  assert.equal(stuck.phase, 'locking');
  assert.equal(stuck.lock.sentTxHash, TX_SENT, 'stuck in-flight self-settle hash is persisted');
  assert.equal(stuck.lock.txHash, undefined);
  finish({ txHash: TX_SENT_2 }); await tick(); await tick();
  const settled = await el.step(await store.get(id));
  assert.equal(settled.lock.sentTxHash, TX_SENT_2, 'updates sentTxHash before lockPosition confirms it');
  assert.equal(settled.lock.txHash, undefined);

  // 2e. failed relay job with broadcastHashes on maxLockFailures -> keeps lock.sentTxHash
  const id2 = '14'.repeat(36);
  const store2 = memStore([{
    v: 1, role: 'el', id: id2, phase: 'locking', lockFailures: 2, created: 1_700_000_000, deadline: 2_000_000_000,
    lock: { lockLeaf, lockNu, jobId: 'j-fail', op: { op: {} } },
    offer: { T: bytesToHex(Tpt.toRawBytes(true)), btc: { asset: 'f0'.repeat(32), value: '5000', txid: '78'.repeat(32), vout: 0, csvBlocks: 144, lockerXonly: '9a'.repeat(32) }, evm: { asset: ASSET.slice(2), amount: '5000', recipient: '56'.repeat(32), rOut: '34'.repeat(32) } },
  }]);
  const evm2 = makeFastBridgeEvm({
    ux: { pool, lockScan, rpc: async () => '0x0', stealthLockPosition: async () => null, relay: { status: async () => ({ status: 'failed', broadcastHashes: [TX_SENT, TX_SENT_2] }) } },
    secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
  });
  const el2 = makeEthereumLocker({ seed: SEED, now: () => 1_700_000_100, store: store2, policy: { minCsv: 72, minClaimSecs: 3600 }, quotes: { get: async () => null }, btc: {}, counter: {}, evm: { ...evm2, now: async () => 1_700_000_100 } });
  const failed = await el2.step(await store2.get(id2));
  assert.equal(failed.phase, 'offered');
  assert.equal(failed.noOffer, true);
  assert.equal(failed.lock.sentTxHash, TX_SENT_2);
});

// ── 3. Forward claim.txHash across direct pool, relayer (+ cache), loose calldata, trace, and lost ──
test('forward el: records claim.txHash via direct settle, relayer, loose forwarder calldata, trace, cache, and lost', async () => {
  const realClaim = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [zReal] }), proof: '0x' + 'cc'.repeat(32), memos: [] };
  const badClaim = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [zBad] }), proof: '0x' + 'cc'.repeat(32), memos: [] };
  const filler = { publicValues: publicValues({}), proof: '0x' + 'dd'.repeat(32), memos: [] };

  const runOffered = async (txs, { trace = undefined, tip = 120 } = {}) => {
    const evm = makeFindClaimEvm(txs, { trace });
    const id = '20'.repeat(36);
    const store = memStore([{
      v: 1, role: 'el', id, phase: 'offered', created: 1_700_000_000, lock: { lockLeaf, lockNu }, deadline: 4_000_000_000,
      evmOffer: { presign: { sTilde: '0x' + sTilde.toString(16).padStart(64, '0') } },
      offer: { T: hex(Tpt.toRawBytes(true)), btc: {} }, csvBlocks: 144, lockHeight: 100, lockTxid: '55'.repeat(32),
    }]);
    const el = makeEthereumLocker({
      seed: SEED, now: () => 1_700_000_100, store, policy: { minCsv: 72, refundMarginSecs: 600 }, quotes: { get: async () => null },
      btc: { status: async () => ({ confirmations: 20, height: 100 }), tip: async () => tip }, evm: { ...evm, now: async () => 1_700_000_100 }, counter: {},
    });
    const out = await el.step(await store.get(id));
    return { out, evm };
  };

  // direct pool settle + cached second findClaim call
  {
    const { out, evm } = await runOffered([{ hash: TX_CLAIM, to: POOL.toLowerCase(), input: settle(realClaim) }]);
    assert.equal(out.phase, 'taking');
    assert.equal(out.claim.txHash, TX_CLAIM);
    let cachedTx = null;
    await evm.findClaim(lockNu, { sinceSecs: 1_700_000_000, onTx: (h) => { cachedTx = h; } });
    assert.equal(cachedTx, TX_CLAIM, 'cached findClaim still reports txHash');
  }
  // relayer settle
  {
    const { out } = await runOffered([{ hash: TX_CLAIM, to: RELAYER.toLowerCase(), input: relaySettle([filler, realClaim]) }]);
    assert.equal(out.phase, 'taking');
    assert.equal(out.claim.txHash, TX_CLAIM);
  }
  // loose forwarder calldata (no trace)
  {
    const { out } = await runOffered([{ hash: TX_CLAIM, to: FORWARDER.toLowerCase(), input: settleWithTip(realClaim) }], { trace: null });
    assert.equal(out.phase, 'taking');
    assert.equal(out.claim.txHash, TX_CLAIM);
  }
  // opaque wrapper read only by trace
  {
    const custom = { hash: TX_CLAIM, to: '0x' + 'fe'.repeat(20), input: '0xdeadbeef' };
    const { out } = await runOffered([custom], { trace: async () => [{ to: POOL.toLowerCase(), input: settle(realClaim) }] });
    assert.equal(out.phase, 'taking');
    assert.equal(out.claim.txHash, TX_CLAIM);
  }
  // bad kernel near refund -> phase lost still records claim.txHash
  {
    const { out } = await runOffered([{ hash: TX_CLAIM, to: POOL.toLowerCase(), input: settle(badClaim) }], { tip: 240 });
    assert.equal(out.phase, 'lost');
    assert.equal(out.claim.txHash, TX_CLAIM);
  }
});

// ── 4. Forward refund.txHash and refund.sentTxHash (via readLock and refundStep) ──
test('forward el: records refund.txHash via readLock and refundStep, and refund.sentTxHash across retries', async () => {
  const refundCall = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [] }), proof: '0x' + 'ee'.repeat(32), memos: [] };

  // 4a. refund observed by readLock in 'refunding'
  {
    const evm = makeFindClaimEvm([{ hash: TX_REFUND, to: POOL.toLowerCase(), input: settle(refundCall) }]);
    const id = '30'.repeat(36);
    const store = memStore([{
      v: 1, role: 'el', id, phase: 'refunding', created: 1_700_000_000, lock: { lockLeaf, lockNu }, deadline: 1_700_000_050,
      refund: { jobId: 'j-ref', op: {} },
      evmOffer: { presign: { sTilde: '0x' + sTilde.toString(16).padStart(64, '0') } },
      offer: { T: hex(Tpt.toRawBytes(true)), btc: {} }, csvBlocks: 144, lockHeight: 100, lockTxid: '55'.repeat(32),
    }]);
    const el = makeEthereumLocker({ seed: SEED, now: () => 1_700_001_000, store, policy: { minCsv: 72, refundMarginSecs: 600 }, quotes: { get: async () => null }, btc: {}, evm: { ...evm, now: async () => 1_700_001_000 }, counter: {} });
    const out = await el.step(await store.get(id));
    assert.equal(out.phase, 'refunded');
    assert.equal(out.refund.txHash, TX_REFUND);
  }

  // 4b. refundStep: failed broadcast records refund.sentTxHash & keeps it on retry; settled records refund.txHash; lockPosition backfills lock.txHash
  {
    const id = '31'.repeat(36);
    let relayReply = { status: 'failed', broadcastHashes: [TX_SENT] };
    let agreed = false;
    const store = memStore([{
      v: 1, role: 'el', id, phase: 'refunding', created: 1_700_000_000, lock: { lockLeaf, lockNu }, deadline: 1_700_000_050,
      offer: { T: hex(Tpt.toRawBytes(true)), btc: {} }, csvBlocks: 144, lockHeight: 100, lockTxid: '55'.repeat(32),
    }]);
    const evmBase = makeFastBridgeEvm({
      ux: {
        pool, lockScan,
        rpc: async () => '0x0',
        stealthLockPosition: async () => ({ lIndex: 0, lPath: [], lockSetRoot: '0x' + '00'.repeat(32), txHash: TX_LOCK }),
        relay: { submitOp: async () => ({ jobId: 'j-ref' }), status: async () => relayReply },
      },
      secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
    });
    const evm = { ...evmBase, now: async () => 1_700_001_000, refundOp: async () => ({ op: {} }), spentAgreed: async () => agreed };
    const el = makeEthereumLocker({ seed: SEED, now: () => 1_700_001_000, store, policy: { minCsv: 72, refundMarginSecs: 600 }, quotes: { get: async () => null }, btc: {}, evm, counter: {} });

    // step 1: builds refund op and backfills lock.txHash from lockPosition
    const built = await el.step(await store.get(id));
    assert.equal(built.lock.txHash, TX_LOCK);
    assert.ok(built.refund && built.refund.op);

    // step 2: submits refund
    const sub = await el.step(await store.get(id));
    assert.equal(sub.refund.jobId, 'j-ref');

    // step 3: relay fails with broadcastHashes -> jobId cleared, sentTxHash kept
    const fail = await el.step(await store.get(id));
    assert.equal(fail.refund.jobId, null);
    assert.equal(fail.refund.sentTxHash, TX_SENT);

    // step 4: resubmit
    await el.step(await store.get(id));

    // step 5: relay settled with TX_REFUND, spentAgreed not yet final -> recorded as sentTxHash until finality agrees
    relayReply = { status: 'settled', txHash: TX_REFUND };
    const wait = await el.step(await store.get(id));
    assert.equal(wait.phase, 'refunding');
    assert.equal(wait.refund.sentTxHash, TX_REFUND);
    assert.equal(wait.refund.txHash, undefined);

    // step 6: spentAgreed now final -> phase refunded with refund.txHash
    agreed = true;
    const done = await el.step(await store.get(id));
    assert.equal(done.phase, 'refunded');
    assert.equal(done.refund.txHash, TX_REFUND);
  }
});

// ── 5. Reverse (bl): evmOffer.lockTxHash (ignoring spoofed wire value), claim.txHash, claim.sentTxHash ──
test('reverse bl: records chain-verified evmOffer.lockTxHash, claim.sentTxHash on retry/pending, and claim.txHash from relay, claimLanded, and claimVerdict', async () => {
  const id = '40'.repeat(36);
  const sid = Uint8Array.from(id.match(/../g).map((x) => parseInt(x, 16)));
  const sec = X.deriveSwapSecrets({ seed: SEED, swapId: sid });
  const nowSecs = 1_700_000_100, deadline = nowSecs + 7200;
  const rEvmLock = 0x12345n;
  const recipXonly = bytesToHex(XONLY);
  const evmOffer = X.makeEvmOffer({
    asset: ASSET.slice(2), amount: 5000n, rEvmLock, T: sec.T, deadline, recipient: recipXonly, locker: 'aa'.repeat(32), rOut: sec.rOut,
  });
  // Counterparty attempts to spoof lockTxHash on the wire; must be replaced by chain lockPosition.txHash
  const wireOffer = { ...evmOffer, lockTxHash: TX_SPOOF };

  // 5a. offered -> claiming (records evmOffer.lockTxHash from lockPosition) -> failed broadcast -> settled via relay
  {
    const store = memStore([{
      v: 1, role: 'bl', id, phase: 'offered', created: nowSecs - 60, offeredAt: nowSecs - 30,
      asset: 'f0'.repeat(32), amount: '5000', evmAsset: ASSET.slice(2), evmAmount: '5000',
      counterClaimPub: bytesToHex(PUB), csvBlocks: 96, lock: { txid: '66'.repeat(32), vout: 0, value: 546 },
    }]);
    let relayReply = { status: 'failed', broadcastHashes: [TX_SENT] };
    const evmBase = makeFastBridgeEvm({
      ux: {
        pool, lockScan,
        rpc: async () => '0x0',
        stealthLockPosition: async () => ({ lIndex: 2, lPath: [], lockSetRoot: '0x' + '00'.repeat(32), txHash: TX_LOCK.toUpperCase() }),
        relay: { submitOp: async () => ({ jobId: 'j-claim' }), status: async () => relayReply },
      },
      secp, keccak256: keccak_256, hmacSha256, walletPriv: PRIV, seed: SEED, asset: ASSET, poolAddress: POOL,
    });
    const evm = { ...evmBase, now: async () => nowSecs, recipient: async () => ({ xonly: XONLY, priv: 9n }), claimOp: async () => ({ op: { lockNullifier: lockNu, kernelS: zReal } }) };
    const btc = { status: async () => ({ confirmations: 1, height: 100 }), outspend: async () => null, tip: async () => 101 };
    const bl = makeBitcoinLocker({ seed: SEED, now: () => nowSecs, store, policy: { minClaimSecs: 3600, offerWaitSecs: 7200, maxEvmWindowSecs: 21600 }, btc, evm, counter: { getEvmOffer: async () => wireOffer } });

    const claiming = await bl.step(await store.get(id));
    assert.equal(claiming.phase, 'claiming');
    assert.equal(claiming.evmOffer.lockTxHash, TX_LOCK, 'uses chain lockPosition txHash, ignoring spoofed wire value');

    await bl.step(await store.get(id)); // builds claim op
    await bl.step(await store.get(id)); // submits claim
    const failed = await bl.step(await store.get(id)); // relay failed with broadcastHashes
    assert.equal(failed.claim.jobId, undefined);
    assert.equal(failed.claim.sentTxHash, TX_SENT, 'preserves sentTxHash across retry');

    await bl.step(await store.get(id)); // resubmits
    relayReply = { status: 'settled', txHash: TX_CLAIM };
    const claimed = await bl.step(await store.get(id));
    assert.equal(claimed.phase, 'claimed');
    assert.equal(claimed.claim.txHash, TX_CLAIM);
    assert.equal(claimed.claim.sentTxHash, TX_SENT);
  }

  // 5b. relay returns 'unknown' after claim landed on-chain -> claimLanded finds claim.txHash via findClaim
  {
    const ownClaim = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [zReal] }), proof: '0x' + 'cc'.repeat(32), memos: [] };
    const evm = makeFindClaimEvm([{ hash: TX_CLAIM, to: POOL.toLowerCase(), input: settle(ownClaim) }], { relayStatus: 'unknown' });
    const store = memStore([{
      v: 1, role: 'bl', id, phase: 'claiming', created: nowSecs - 60, claimStartedAt: 1_700_000_000,
      asset: 'f0'.repeat(32), amount: '5000', evmAsset: ASSET.slice(2), evmAmount: '5000',
      counterClaimPub: bytesToHex(PUB), csvBlocks: 96, lock: { txid: '66'.repeat(32), vout: 0, value: 546 },
      evmOffer, claimSent: true, claim: { op: { op: { lockNullifier: lockNu, kernelS: zReal } }, jobId: 'j-lost' },
    }]);
    const btc = { status: async () => ({ confirmations: 1, height: 100 }), outspend: async () => null, tip: async () => 101 };
    const bl = makeBitcoinLocker({ seed: SEED, now: () => nowSecs, store, policy: { minClaimSecs: 3600 }, btc, evm: { ...evm, now: async () => nowSecs, lockNullifier: () => lockNu }, counter: {} });
    const out = await bl.step(await store.get(id));
    assert.equal(out.phase, 'claimed');
    assert.equal(out.claim.txHash, TX_CLAIM, 'claimLanded propagates on-chain claim txHash');
  }

  // 5c. claimed -> done via claimVerdict backfills claim.txHash when it was not yet recorded
  {
    const ownClaim = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [zReal] }), proof: '0x' + 'cc'.repeat(32), memos: [] };
    const evm = makeFindClaimEvm([{ hash: TX_CLAIM, to: POOL.toLowerCase(), input: settle(ownClaim) }]);
    const store = memStore([{
      v: 1, role: 'bl', id, phase: 'claimed', created: nowSecs - 60, claimStartedAt: 1_700_000_000,
      asset: 'f0'.repeat(32), amount: '5000', evmAsset: ASSET.slice(2), evmAmount: '5000',
      counterClaimPub: bytesToHex(PUB), csvBlocks: 96, lock: { txid: '66'.repeat(32), vout: 0, value: 546 },
      evmOffer, claimSent: true, claim: { op: { op: { lockNullifier: lockNu, kernelS: zReal } }, jobId: 'j-old' },
    }]);
    const btc = { status: async () => ({ confirmations: 1, height: 100 }), outspend: async () => null, tip: async () => 101 };
    const bl = makeBitcoinLocker({ seed: SEED, now: () => nowSecs, store, policy: { minClaimSecs: 3600 }, btc, evm: { ...evm, now: async () => nowSecs, lockNullifier: () => lockNu }, counter: {} });
    const out = await bl.step(await store.get(id));
    assert.equal(out.phase, 'done');
    assert.equal(out.claim.txHash, TX_CLAIM, 'claimVerdict backfills claim.txHash');
  }

  // 5d. claimed -> missed (relay reported settled, chain shows refunded) -> demotes unconfirmed claim.txHash to sentTxHash
  {
    const refundCall = { publicValues: publicValues({ lockNullifiers: [lockNu], adaptorClaimS: [] }), proof: '0x' + 'ee'.repeat(32), memos: [] };
    const evm = makeFindClaimEvm([{ hash: TX_REFUND, to: POOL.toLowerCase(), input: settle(refundCall) }]);
    const store = memStore([{
      v: 1, role: 'bl', id, phase: 'claimed', created: nowSecs - 60, claimStartedAt: 1_700_000_000,
      asset: 'f0'.repeat(32), amount: '5000', evmAsset: ASSET.slice(2), evmAmount: '5000',
      counterClaimPub: bytesToHex(PUB), csvBlocks: 96, lock: { txid: '66'.repeat(32), vout: 0, value: 546 },
      evmOffer, claimSent: true, claim: { op: { op: { lockNullifier: lockNu, kernelS: zReal } }, jobId: 'j-bogus', txHash: TX_SENT },
    }]);
    const btc = { status: async () => ({ confirmations: 1, height: 100 }), outspend: async () => null, tip: async () => 101 };
    const bl = makeBitcoinLocker({ seed: SEED, now: () => nowSecs, store, policy: { minClaimSecs: 3600 }, btc, evm: { ...evm, now: async () => nowSecs, lockNullifier: () => lockNu }, counter: {} });
    const out = await bl.step(await store.get(id));
    assert.equal(out.phase, 'refund-wait');
    assert.equal(out.claim.txHash, undefined, 'clears unconfirmed claim.txHash when pool shows claim missed');
    assert.equal(out.claim.sentTxHash, TX_SENT, 'keeps the hash as sentTxHash for operator inspection');
  }
});

// ── 6. confidential-pool-ux stealthLockPosition & settleFromAccount ──
test('confidential-pool-ux: stealthLockPosition returns txHash and settleFromAccount notifies onSent + attaches err.txHash on revert', async () => {
  const sentSeen = [];
  const leaf = '0x' + 'ee'.repeat(32);
  const tree = new pool.Tree();
  tree.insert(leaf);
  const lockRoot = tree.root();
  const rpcAnswer = (method, params) => {
    if (method === 'eth_blockNumber') return '0x10';
    if (method === 'eth_getStorageAt' && params[1] === '0x54') return '0x1';
    if (method === 'eth_getStorageAt' && params[1] === '0x55') return lockRoot;
    if (method === 'eth_getTransactionByHash') return null;
    if (method === 'eth_estimateGas') return '0x100000';
    if (method === 'eth_getTransactionCount') return '0x1';
    if (method === 'eth_gasPrice') return '0x3b9aca00';
    if (method === 'eth_getBalance') return '0x' + (10n ** 18n).toString(16);
    if (method === 'eth_getBlockByNumber') return { baseFeePerGas: '0x3b9aca00' };
    if (method === 'eth_maxPriorityFeePerGas') return '0x3b9aca00';
    if (method === 'eth_call') return '0x';
    if (method === 'eth_sendRawTransaction') return TX_SENT;
    if (method === 'eth_getTransactionReceipt') return { blockNumber: '0x10', status: '0x0' };
    throw new Error('unexpected rpc: ' + method);
  };
  const ux = makeConfidentialPoolUx({
    secp, keccak256: keccak_256, sha256,
    network: 'mainnet',
    fetchImpl: async (_url, opts) => {
      const body = JSON.parse(opts.body);
      const reply = (req) => ({ jsonrpc: '2.0', id: req.id, result: rpcAnswer(req.method, req.params || []) });
      const data = Array.isArray(body) ? body.map(reply) : reply(body);
      return { ok: true, status: 200, json: async () => data, text: async () => JSON.stringify(data) };
    },
  });
  const pos = await ux.stealthLockPosition({
    lockLeaf: leaf,
    opts: { events: [{ type: 'LockLeavesInserted', txHash: TX_LOCK.toUpperCase(), blockNumber: 10, logIndex: 0, firstLockIndex: 0, lockLeaves: [leaf] }] },
  });
  assert.equal(pos.lIndex, 0);
  assert.equal(pos.txHash, TX_LOCK);

  let caught = null;
  try {
    await ux.settleFromAccount({ settlerPriv: PRIV, publicValues: '0x01', proof: '0x02', memos: [], onSent: (h) => sentSeen.push(h) });
  } catch (e) { caught = e; }
  assert.ok(caught && caught.reverted, 'reverted receipt throws');
  assert.equal(caught.txHash, TX_SENT, 'reverted error carries txHash');
  assert.deepEqual(sentSeen, [TX_SENT], 'onSent fired right after eth_sendRawTransaction');
});

let passed = 0, ran = 0;
for (const [name, fn] of tests) {
  ran++;
  try { await fn(); passed++; console.log(`  ok - ${name}`); }
  catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; }
}
console.log(`\n${passed}/${ran} evm txHash checks passed`);
process.exit(process.exitCode || 0);
