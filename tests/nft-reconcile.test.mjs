// A wallet's cards made right against the chain (worker/src/nft-reconcile.js): a card the index has not seen yet, one it still shows after a sale, an index that agrees
// (no log read at all), and a range the node will not give (stale, never "holds none").
//   node --test tests/nft-reconcile.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileHoldings, readMany } from '../worker/src/nft-reconcile.js';
import { MULTICALL3, encodeBatch } from '../dapp/trade/batch.js';

const ME = '0x' + 'a'.repeat(40), OTHER = '0x' + 'b'.repeat(40);
const Z = '0x000000000000765241e6295cd414deabd647a1a1', G = '0x00000000008835cef3e0d2333695f288ee6b63a6';
const sets = [{ key: 'zombi', address: Z }, { key: 'zorgz', address: G }];
const w = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0'), ta = (a) => '0x' + a.slice(2).padStart(64, '0');

// a chain: who owns what, and the Transfer logs
// (reads asked together arrive as one Multicall3 call: each is answered on its own, and one that reverts is an empty answer)
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
function callsIn(data) { const h = data.slice(10), at = (i) => Number(BigInt('0x' + h.slice(64 * i, 64 * i + 64))), n = at(1); return Array.from({ length: n }, (_, k) => { const e = 2 + at(2 + k) / 32, len = at(e + 3); return { to: '0x' + h.slice(64 * e + 24, 64 * e + 64), data: '0x' + h.slice(64 * (e + 4), 64 * (e + 4) + 2 * len) }; }); }
function answers(out) { let head = '', tail = '', off = out.length * 32; for (const o of out) { const b = (o || '0x').slice(2), t = word(o ? 1 : 0) + word(64) + word(b.length / 2) + b; head += word(off); tail += t; off += t.length / 2; } return '0x' + word(32) + word(out.length) + head + tail; }
function chain({ owners, logs = [], refuseLogs = false, mute = null }) {
  const calls = { logs: 0, balance: 0, owner: 0, sent: 0 };
  const rpc = async (method, params) => {
    if (method === 'eth_call' && params[0].to === MULTICALL3) { calls.sent++; return answers(await Promise.all(callsIn(params[0].data).map((c) => (c.to === mute ? null : rpc('eth_call', [c, 'latest']).catch(() => null))))); }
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

test('an index too far behind is not caught up with while the page waits: the newest transfers alone are searched, and the answer says it is not all', async () => {
  const owners = { [`${Z}:10`]: ME, [`${Z}:11`]: ME }, logs = [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(11)] }];
  const far = chain({ owners, logs }), r = await reconcileHoldings({ rpc: far.rpc, sets, owner: ME, h: idx([]), chunk: 100, maxChunks: 10 });      // (1,064 blocks behind, 1,000 allowed)
  assert.equal(far.calls.logs, 1); assert.deepEqual(r.cards.map((c) => c.tokenId), ['11']); assert.equal(r.stale, true);
  const near = chain({ owners, logs }); await reconcileHoldings({ rpc: near.rpc, sets, owner: ME, h: idx([]), chunk: 100, maxChunks: 11 }); assert.equal(near.calls.logs, 11, 'within reach, every range since is read');
});

test('a list as long as the collection\'s own count is complete, however it was found', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(10)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: { cards: [], blocks: {} } });
  assert.deepEqual(r.cards, [{ collection: Z, tokenId: '10' }]); assert.equal(r.stale, false, 'and a collection the index has not read at all is no reason to doubt it');
});

test('collections that disagree are searched side by side', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${G}:5`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(10)] }, { address: G, topics: ['0xddf', ta(OTHER), ta(ME), w(5)] }] });
  let now = 0, most = 0;
  const rpc = async (m, p) => { if (m !== 'eth_getLogs') return c.rpc(m, p); most = Math.max(most, ++now); await new Promise((r) => setTimeout(r, 5)); now--; return c.rpc(m, p); };
  const r = await reconcileHoldings({ rpc, sets, owner: ME, h: idx([]) });
  assert.equal(most, 2); assert.deepEqual(r.cards.map((x) => x.collection), [Z, G], 'and come in the order of the collections'); assert.equal(r.stale, false);
});

test('a wallet with hundreds of a collection keeps them all while the index is one behind', async () => {
  const ids = Array.from({ length: 720 }, (_, i) => i + 1), c = chain({ owners: Object.fromEntries(ids.map((i) => [`${Z}:${i}`, ME])), logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(720)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx(ids.slice(0, 719).map((i) => [Z, i])) });
  assert.equal(r.cards.length, 720); assert.equal(r.stale, false); assert.equal(c.calls.sent, 5, 'the count, and each of them asked who holds it, two hundred to a call');
});

test('when nobody says who holds them, what the index named stays, and the answer is not sure', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${Z}:11`]: ME, [`${Z}:12`]: ME, [`${G}:5`]: ME } });
  const rpc = async (m, p) => { if (m === 'eth_call' && callsIn(p[0].data)[0].data.startsWith('0x6352211e')) throw new Error('no node answered'); return c.rpc(m, p); };
  const r = await reconcileHoldings({ rpc, sets, owner: ME, h: idx([[Z, 10], [Z, 11], [G, 5]]) });
  assert.deepEqual(r.cards.map((x) => x.tokenId), ['10', '11', '5']); assert.equal(r.stale, true); assert.deepEqual(r.counts, { zombi: 3, zorgz: 1 });
});

test('many reads go four calls at a time at the most, and come back in the order they were asked', async () => {
  let now = 0, most = 0, sent = 0;
  const rpc = async (m, [c]) => { sent++; most = Math.max(most, ++now); const list = callsIn(c.data), n = Number(BigInt(list[0].data)); await new Promise((r) => setTimeout(r, n === 1 ? 20 : 1)); now--; return answers(list.map((x) => x.data)); };
  const calls = Array.from({ length: 47 }, (_, i) => ({ to: Z, data: w(i + 1) })), out = await readMany(rpc, calls, 5);
  assert.deepEqual(out, calls.map((c) => c.data), 'the slowest first one holds its place'); assert.equal(sent, 10); assert.equal(most, 4);
  assert.deepEqual(await readMany(rpc, []), []);
  await assert.rejects(readMany(async () => { throw new Error('no node answered'); }, calls, 5), /no node/, 'and one that fails is not taken for empty answers');
});

test('only the collection that disagrees is searched', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${G}:5`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(10)] }] });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[G, 5]]) });
  assert.equal(c.calls.logs, 1); assert.equal(r.cards.length, 2); assert.equal(r.stale, false);
});

test('every collection is counted in one call, and the counts come with the answer', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME, [`${Z}:11`]: ME, [`${G}:5`]: OTHER } });
  const r = await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[Z, 10], [Z, 11]]) });
  assert.equal(c.calls.sent, 1, 'one call to the node for both collections'); assert.equal(c.calls.balance, 2);
  assert.deepEqual(r.counts, { zombi: 2, zorgz: 0 }); assert.equal(r.stale, false);
});

test('a collection that does not say how many it holds is not taken for none', async () => {
  const c = chain({ owners: { [`${Z}:10`]: ME }, mute: G });
  await assert.rejects(reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([[Z, 10]]) }), /did not say/);
});

test('a token whose id is a 256-bit hash is found and checked like any other', async () => {
  const id = (2n ** 255n + 12345n).toString();
  const c = chain({ owners: { [`${Z}:${id}`]: ME }, logs: [{ address: Z, topics: ['0xddf', ta(OTHER), ta(ME), w(id)] }] });
  assert.deepEqual((await reconcileHoldings({ rpc: c.rpc, sets, owner: ME, h: idx([]) })).cards, [{ collection: Z, tokenId: id }]);
});

test('the mock reads what the code sends: a batch of two comes back as the same two calls', () => {
  const two = [{ to: Z, data: '0x6352211e' + word(7) }, { to: G, data: '0x70a08231' + word(9) }];
  assert.deepEqual(callsIn(encodeBatch(two)), two);
});
