import assert from 'node:assert/strict';
import { test } from 'node:test';
import { settle } from '../starfish-leader/ziren.mjs';
import { send } from '../tacit-leader/rpc.mjs';
import { encode, hexOf } from '../starfish-leader/abi.mjs';
import { keccak_256 } from '../dapp/vendor/tacit-deps.min.js';

// Regression coverage rebased against e069f924f. Production settle/send, synthetic key/RPC.
// Decode the signed transaction's nonce so same-nonce fee bumps do not look like new nonces.
function rlp(bytes, offset = 0) {
  const tag = bytes[offset];
  if (tag <= 0x7f) return [bytes.subarray(offset, offset + 1), offset + 1];
  const list = tag >= 0xc0, base = list ? 0xc0 : 0x80;
  let length = tag - base, start = offset + 1;
  if (length > 55) {
    const n = length - 55;
    length = Number(BigInt('0x' + bytes.subarray(start, start + n).toString('hex')));
    start += n;
  }
  const end = start + length;
  if (!list) return [bytes.subarray(start, end), end];
  const items = [];
  while (start < end) { const [value, next] = rlp(bytes, start); items.push(value); start = next; }
  return [items, end];
}
async function fixture(fn, { receiptAt = Infinity, errorsUntil = 0 } = {}) {
  const timer = globalThis.setTimeout;
  let ticks = 0, pending = 0, stalls = 0;
  const nonces = [], requested = [];
  globalThis.setTimeout = cb => { ticks++; queueMicrotask(cb); return 0; };
  const rpc = { call: async (method, args) => {
    if (method === 'eth_call') return hexOf(encode(['bytes'], ['0x01']));
    if (method === 'eth_getTransactionCount') {
      if (args[1] === 'latest') return '0x0'; // none of our transactions has mined
      assert.equal(args[1], 'pending'); requested.push(pending); return '0x' + pending.toString(16);
    }
    if (method === 'eth_sendRawTransaction') {
      const bytes = Buffer.from(args[0].slice(2), 'hex'); assert.equal(bytes[0], 2);
      const [fields] = rlp(bytes, 1), nonce = Number(BigInt('0x' + (fields[1].toString('hex') || '0')));
      nonces.push(nonce); pending = Math.max(pending, nonce + 1);
      return hexOf(keccak_256(bytes));
    }
    if (method === 'eth_getTransactionReceipt') {
      if (ticks < errorsUntil) throw new Error('receipt RPC unavailable');
      return ticks >= receiptAt ? { transactionHash: args[0], status: '0x1', gasUsed: '0x5208' } : null;
    }
    throw new Error('unexpected RPC ' + method);
  } };
  const progress = { outs: [], mined: 0 };
  const go = () => settle({ rpc, from: '0x' + '33'.repeat(20), verifier: '0x' + '22'.repeat(20),
    calls: [{ data: '0x1234', gas: 100000 }], progress, verified: async () => false,
    // Current leader's sendNow flags, including the default fee-bump budget and waits.
    send: (to, data, { gas }) => send(rpc, '01'.repeat(32), to, data, {
      chainId: 1, gas, tip: 1n, baseFee: 1n, giveUpWhenNonceTaken: true, keepPolling: true,
      onStall: () => { stalls++; },
    }),
  });
  try { await fn({ go, nonces, requested, progress, stalls: () => stalls }); }
  finally { globalThis.setTimeout = timer; }
}

test('short receipt outage recovers without choosing a fresh nonce', async () => {
  await fixture(async ({ go, requested, nonces, progress }) => {
    await go(); assert.deepEqual(requested, [0]); assert.deepEqual(nonces, [0]); assert.equal(progress.mined, 1);
  }, { errorsUntil: 3, receiptAt: 3 });
});
test('receipt during the late wait completes using only nonce zero and its replacements', async () => {
  await fixture(async ({ go, requested, nonces, progress }) => {
    await go(); assert.deepEqual(requested, [0]); assert.deepEqual(nonces, [0, 0, 0, 0, 0]); assert.equal(progress.mined, 1);
  }, { receiptAt: 500 });
});
test('keeps the unresolved nonce across both wait windows and subsequent attempts', async () => {
  await fixture(async ({ go, requested, nonces, stalls }) => {
    await assert.rejects(go(), /unresolved transaction/);
    assert.deepEqual(requested, [0]);
    assert.deepEqual(nonces, Array(5).fill(0));
    await assert.rejects(go(), /unresolved transaction/);
    assert.deepEqual(requested, [0]);
    assert.ok(stalls() > 0);
  });
});
test('sustained receipt errors preserve the unresolved nonce', async () => {
  await fixture(async ({ go, requested }) => {
    await assert.rejects(go(), /unresolved transaction/);
    assert.deepEqual(requested, [0]);
  }, { errorsUntil: Infinity });
});
