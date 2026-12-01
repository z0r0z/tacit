// A wallet's cards made right against the chain (worker/src/nft-reconcile.js): a card the index has not seen yet, one it still shows after a sale, an index that agrees
// (no log read at all), and a range the node will not give (stale, never "holds none").
//   node --test tests/nft-reconcile.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileHoldings } from '../worker/src/nft-reconcile.js';

const ME = '0x' + 'a'.repeat(40), OTHER = '0x' + 'b'.repeat(40);
const Z = '0x000000000000765241e6295cd414deabd647a1a1', G = '0x00000000008835cef3e0d2333695f288ee6b63a6';
const sets = [{ key: 'zombi', address: Z }, { key: 'zorgz', address: G }];
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).padStart(64, '0');

// a chain: who owns what, and the Transfer logs
function chain({ owners, logs = [], refuseLogs = false }) {
  const calls = { logs: 0, balance: 0, owner: 0 };
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x2710';
    if (method === 'eth_call') {
      const { to, data } = params[0];
      if (data.startsWith('0x70a08231')) { calls.balance++; const who = '0x' + data.slice(-40); return w(Object.entries(owners).filter(([k, o]) => k.startsWith(to) && o === who).length); }
      if (data.startsWith('0x6352211e')) { calls.owner++; const o = owners[`${to}:${BigInt('0x' + data.slice(10)).toString()}`]; if (!o) throw new Error('nonexistent'); return '0x' + o.slice(2).padStart(64, '0'); }
    }
    if (method === 'eth_getLogs') { calls.logs++; if (refuseLogs) throw new Error('range too wide'); return logs.filter((l) => l.address === params[0].address && l.topics[2] === params[0].topics[2]); }
    throw new Error('no ' + method);
  };
  return { rpc, calls };
}
const idx = (cards) => ({ cards: cards.map(([collection, tokenId]) => ({ collection, tokenId: String(tokenId) })), blocks: { zombi: 9000, zorgz: 9000 } });

test('an index that agrees with the chain is returned as it is, with no log read', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${G}:5`]: ME } });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[Z, 10], [G, 5]]) });
  assert.equal(r.stale, false); assert.equal(r.cards.length, 2); assert.equal(c.calls.logs, 0); assert.equal(c.calls.owner, 0);
});

test('a card just received that the index has not seen is found from the transfers to the wallet', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(10)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([]) });
  assert.deepEqual(r.cards, [{ collection: Z, tokenId: '10' }]); assert.equal(r.stale, false);
});

test('a card the index still shows after it moved away is dropped, and the one that replaced it is added', async () => {
  const c = chain({ owners: { [`${Z}:10`]: OTHER, [`${Z}:12`]: OTHER, [`${Z}:11`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(11)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[Z, 10], [Z, 12]]) });
  assert.deepEqual(r.cards.map((x) => x.tokenId), ['11']); assert.equal(r.stale, false);
});

test('a log range the node will not give leaves the answer stale, not empty-and-sure', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME }, refuseLogs: true });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([]) });
  assert.equal(r.stale, true); assert.deepEqual(r.cards, [], 'nothing could be found, and the page is told it is not sure');
});

test('only the collection that disagrees is searched', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${G}:5`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(10)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[G, 5]]) });
  assert.equal(c.calls.logs, 1); assert.equal(r.cards.length, 2); assert.equal(r.stale, false);
});
