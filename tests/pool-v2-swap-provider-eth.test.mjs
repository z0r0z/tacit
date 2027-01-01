// The swap provider's Ethereum sends: a low tip first, the full tip on a replacement, and a replacement a node accepts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeEthAccount, FIRST_TIP_WEI } from '../fastbridge-lp/v2/eth.mjs';
import { TIP_WEI } from '../dapp/pool-v2/escrow.js';

const memory = () => { const m = new Map(); return { get: async (k) => m.get(k), put: async (r) => { m.set(r.id, r); }, del: async (k) => { m.delete(k); }, list: async () => [...m.values()] }; };
test('a slow send is replaced at the full tip, same nonce', async () => {
  for (const base of [0n, 45_000_000n, 30_000_000_000n]) {
    let clock = 1000; const raws = [], store = memory();
    const rpc = async (m, p) => {
      if (m === 'eth_getBlockByNumber') return { baseFeePerGas: '0x' + base.toString(16) };
      if (m === 'eth_getTransactionCount') return '0x5';
      if (m === 'eth_getTransactionReceipt') return null;
      if (m === 'eth_sendRawTransaction') { raws.push(p[0]); return '0x'; }
      return '0x5208';
    };
    const a = makeEthAccount({ rpc, priv: new Uint8Array(32).fill(7), chainId: 1, store, now: () => clock });
    await a.send('s', { to: '0x' + '11'.repeat(20), gas: 21_000n });
    const first = await store.get('s');
    assert.equal(BigInt(first.tip), FIRST_TIP_WEI); assert.equal(BigInt(first.maxFee), 2n * base + FIRST_TIP_WEI);
    clock += 30; await a.check('s'); assert.equal((await store.get('s')).txHash, first.txHash, 'not replaced early');
    clock += 90; await a.check('s');
    const second = await store.get('s');
    assert.equal(second.nonce, first.nonce); assert.equal(second.hashes.length, 2); assert.ok(BigInt(second.tip) >= TIP_WEI);
    for (const k of ['tip', 'maxFee']) assert.ok(BigInt(second[k]) * 10n >= BigInt(first[k]) * 11n, `${k} rises by a tenth or more`);
    clock += 100; await a.check('s'); assert.ok(BigInt((await store.get('s')).tip) > BigInt(second.tip), 'and rises again');
  }
});
