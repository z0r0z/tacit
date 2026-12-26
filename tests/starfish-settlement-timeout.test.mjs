import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { heldToJson, heldFromJson } from '../starfish-leader/held-store.mjs';
import { settle } from '../starfish-leader/ziren.mjs';
import { send } from '../tacit-leader/rpc.mjs';
import { encode, hexOf } from '../starfish-leader/abi.mjs';

// Real settlement and signing code, synthetic key and in-memory RPC only.
// Skip timer delays, retaining all polling iterations. No network or actual broadcast.
const KEY = '01'.repeat(32), VERIFIER = '0x' + '22'.repeat(20);
async function fixture(fn, { mineLate = false, steps = 1 } = {}) {
  const timer = globalThis.setTimeout;
  globalThis.setTimeout = cb => { queueMicrotask(cb); return 0; };
  let nonce = 0, receiptReads = 0, receiptState = 'pending', verified = false;
  const nonces = [], broadcasts = [];
  const rpc = { call: async (method, args) => {
    if (method === 'eth_call') return hexOf(encode(['bytes'], ['0x01']));
    if (method === 'eth_getTransactionCount') { if (args[1] === 'latest') return '0x0'; assert.equal(args[1], 'pending'); nonces.push(nonce); return '0x' + nonce.toString(16); }
    if (method === 'eth_sendRawTransaction') { broadcasts.push(args[0]); nonce++; return '0x' + nonce.toString(16).padStart(64, '0'); }
    if (method === 'eth_getTransactionReceipt') {
      receiptReads++;
      if (receiptState === 'error') throw new Error('receipt RPC unavailable');
      if (receiptState === 'revert') { receiptState = 'success'; return { transactionHash: args[0], status: '0x0', gasUsed: '0x1' }; }
      return receiptState === 'success' || (mineLate && receiptReads > 360) ? { transactionHash: args[0], status: '0x1', gasUsed: '0x1' } : null;
    }
    throw new Error('unexpected RPC ' + method);
  } };
  let progress = { outs: [], mined: 0 }, saved;
  const save = () => { saved = JSON.stringify(heldToJson({ height: 1, pv: '0x', built: { lists: {}, includes: [] },
    proofs: ['0x', '0x'], passedOver: [], now: 1, calls: Array.from({ length: steps }, () => ({ data: '0x1234' })), progress })); };
  const go = () => settle({ rpc, from: '0x' + '33'.repeat(20), verifier: VERIFIER,
    calls: Array.from({ length: steps }, (_, i) => ({ data: '0x123' + i, gas: 100000 })), progress, onProgress: save, verified: async () => verified,
    send: (to, data, { gas }) => send(rpc, KEY, to, data, { chainId: 31337, gas, tip: 1n, baseFee: 1n, maxBumps: 0, keepPolling: true, giveUpWhenNonceTaken: true }),
  });
  try { await fn({ go, nonces, broadcasts, progress, saved: () => saved, restart: () => { progress = heldFromJson(saved).progress; }, receipt: state => { receiptState = state; }, verify: () => { verified = true; } }); }
  finally { globalThis.setTimeout = timer; }
}

test('an unresolved timeout does not resend a settlement call at a new nonce', async () => {
  await fixture(async ({ go, nonces }) => {
    await assert.rejects(go());
    assert.deepEqual(nonces, [0], 'only the original pending transaction should be submitted');
  });
});

test('a later settlement attempt checks the previous pending transaction before resending', async () => {
  await fixture(async ({ go, nonces }) => {
    await assert.rejects(go());
    await assert.rejects(go());
    assert.deepEqual(nonces, [0], 'pending transaction identity must survive between attempts');
  });
});

test('a receipt arriving during the late wait completes without another send', async () => {
  await fixture(async ({ go, nonces, progress }) => {
    await go();
    assert.deepEqual(nonces, [0]);
    assert.equal(progress.mined, 1);
  }, { mineLate: true });
});


test('a receipt on a later attempt resolves the original transaction without resending', async () => {
  await fixture(async ({ go, nonces, progress, receipt }) => {
    await assert.rejects(go()); receipt('success'); await go();
    assert.deepEqual(nonces, [0]); assert.equal(progress.mined, 1);
    assert.equal(progress.pending, undefined);
  });
});

test('a receipt RPC outage retains the pending hashes for the next attempt', async () => {
  await fixture(async ({ go, nonces, progress, receipt }) => {
    await assert.rejects(go()); const pending = structuredClone(progress.pending);
    receipt('error'); await assert.rejects(go(), /unresolved transaction/);
    assert.deepEqual(progress.pending, pending); assert.deepEqual(nonces, [0]);
    receipt('success'); await go(); assert.deepEqual(nonces, [0]);
  });
});

test('a confirmed revert resolves the old nonce and permits a retry', async () => {
  await fixture(async ({ go, nonces, progress, receipt }) => {
    await assert.rejects(go()); receipt('revert'); await go();
    assert.deepEqual(nonces, [0, 1]); assert.equal(progress.mined, 1);
  });
});

test('a late receipt for an intermediate step advances to the next call only', async () => {
  await fixture(async ({ go, nonces, progress, receipt }) => {
    await assert.rejects(go()); receipt('success'); await go();
    assert.deepEqual(nonces, [0, 1]); assert.equal(progress.mined, 2);
  }, { steps: 2 });
});

test('a reverted transaction overtaken by completed verification needs no retry', async () => {
  await fixture(async ({ go, nonces, receipt, verify }) => {
    await assert.rejects(go()); receipt('revert'); verify(); await go();
    assert.deepEqual(nonces, [0]);
  });
});

test('leader failure accounting keeps unresolved settlement progress beyond six attempts', () => {
  // Run the actual small failure-accounting function without starting a node or wallet.
  const source = readFileSync(new URL('../starfish-leader/leader.mjs', import.meta.url), 'utf8');
  const start = source.indexOf('function heldFailed('), end = source.indexOf('\n}\n', start) + 2;
  assert.ok(start >= 0 && end > start);
  const run = new Function('h', 'what', `let held = h; const HELD_TRIES = 6; const dropHeld = h => { if (held === h) held = null; }; const log = () => {}; const said = e => e.message;
    ${source.slice(start, end)}
    for (let i = 0; i < 7; i++) heldFailed(h, what, new Error('fixture'));
    return { held, failed: h.failed };`);
  const pending = { height: 1, failed: 0, progress: { pending: { index: 0, hashes: ['0x01'] } } };
  assert.equal(run(pending, 'settlement').held, pending);
  assert.equal(pending.failed, 0);
  assert.equal(run({ height: 1, failed: 0, progress: {} }, 'settlement').held, null);
  assert.equal(run({ height: 1, failed: 0, progress: {} }, 'landing').held, null);
});


test('checkpointed pending hashes survive held-store reload without resending', async () => {
  await fixture(async ({ go, nonces, receipt, saved, restart }) => {
    await assert.rejects(go(), /unresolved/);
    assert.equal(heldFromJson(saved()).progress.pending.index, 0);
    restart(); await assert.rejects(go(), /unresolved/); assert.deepEqual(nonces, [0]);
    receipt('success'); await go(); assert.deepEqual(nonces, [0]);
    const back = heldFromJson(saved()); assert.equal(back.progress.mined, 1); assert.equal(back.progress.pending, undefined);
  });
});

test('held-store rejects malformed pending hashes and out-of-range call indexes', async () => {
  await fixture(async ({ go, saved }) => {
    await assert.rejects(go(), /unresolved/);
    const good = JSON.parse(saved());
    for (const pending of [{ index: 1, hashes: ['0x' + '11'.repeat(32)] }, { index: -1, hashes: ['0x' + '11'.repeat(32)] },
      { index: 0, hashes: [] }, { index: 0, hashes: ['0x01'] }]) {
      assert.equal(heldFromJson(JSON.stringify({ ...good, progress: { ...good.progress, pending } })), null);
    }
  });
});

test('a recovered receipt waits for the node and a competing landing stops the next payment', async () => {
  const trace = [];
  const progress = { outs: [new Uint8Array([1])], mined: 0, pending: { index: 0, hashes: ['0xaa'] } };
  let head = 8;
  const rpc = { call: async method => {
    trace.push(method);
    if (method === 'eth_getTransactionReceipt') return { status: '0x1', transactionHash: '0xaa', blockNumber: '0xa', gasUsed: '0x1' };
    if (method === 'eth_blockNumber') return '0x' + (++head).toString(16);
    if (method === 'eth_call') return hexOf(encode(['bytes'], ['0x02']));
    throw Error(method);
  } };
  await assert.rejects(settle({
    rpc, progress, verifier: VERIFIER, from: '0x' + '33'.repeat(20), lagPollMs: 1,
    calls: [{ data: '0x1234' }, { data: '0x5678' }],
    stillOnTop: async () => { trace.push('check'); return false; },
    send: async () => { trace.push('send'); throw Error('unexpected payment'); },
  }), e => e.stale === true);
  assert.equal(progress.mined, 1);
  assert.equal(progress.pending, undefined);
  assert.deepEqual(trace, ['eth_getTransactionReceipt', 'eth_blockNumber', 'eth_blockNumber', 'eth_call', 'check']);
});
