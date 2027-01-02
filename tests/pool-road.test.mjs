// The private road of the pool wallets on the front page and the swap card (dapp/pool-road.js): a relay is asked through a forwarder or not at all, a read that names something of the
// person's own never reaches a node in the open, and what is the same for everyone is read as before. The module runs as shipped, over the real private-route.js.
//   node --test tests/pool-road.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
globalThis.WebSocket = class { constructor() { setTimeout(() => this.onerror?.(), 0); } send() {} close() {} };
// every request that leaves in the open; no forwarder answers
const open = [];
globalThis.fetch = async (url, init = {}) => {
  const u = String(url);
  if (/\/f\/[a-z]|\/health$/.test(u)) throw new TypeError('no forwarder answers');
  open.push([u, typeof init.body === 'string' ? init.body : '']);
  const b = init.body ? JSON.parse(init.body) : null;
  return new Response(JSON.stringify(b ? { jsonrpc: '2.0', id: b.id, result: '0x2a' } : { fee: '5' }), { status: 200, headers: { 'content-type': 'application/json' } });
};
const road = await import('../dapp/pool-road.js'), { keeperFetch, ROUTE } = await import('../dapp/private-route.js'), { jsonRpc } = await import('../dapp/json-rpc.js');
const KEEPER = 'https://tacit-evm-pool-keepers.onrender.com/1/evm-pool/keeper', NODE = 'https://node.test', H = '0x' + 'ab'.repeat(32), POOL = '0x' + '0c'.repeat(20);

test('the page ships with a road, or none of this means anything', () => { assert.ok(ROUTE.gateway && ROUTE.forwarders.length && ROUTE.rpc.gateway); });

test('a relay out on the network is asked through a forwarder, and with none up it is not asked at all', async () => {
  assert.equal(road.relayFetchOf(KEEPER), keeperFetch);
  open.length = 0;
  await assert.rejects(road.relayFetchOf(KEEPER)(`${KEEPER}/quote?gas=700000`));
  assert.deepEqual(open, [], 'the relay never hears of it in the open');
});
test('a relay on this machine (a developer’s, a test’s) is asked directly: no forwarder can reach it', async () => {
  for (const u of ['http://127.0.0.1:8787/1/evm-pool/keeper', 'http://localhost:8787', 'http://[::1]:9']) {
    open.length = 0; await road.relayFetchOf(u)(u + '/quote'); assert.equal(open.length, 1, u);
  }
  for (const u of ['https://localhost.evil.test/x', 'https://127.0.0.1.evil.test/x', 'not a url', undefined]) assert.equal(road.relayFetchOf(u), keeperFetch, String(u));
});

const rpc = jsonRpc([NODE], road.poolReads(1));
test('what is the same for everyone goes to the nodes as before: the head, a block, a contract’s own events', async () => {
  open.length = 0;
  await rpc('eth_blockNumber', []); await rpc('eth_getBlockByNumber', ['latest', false]);
  await rpc('eth_getLogs', [{ address: POOL, topics: ['0x' + '11'.repeat(32)], fromBlock: '0x1', toBlock: '0x2' }]);
  await rpc('eth_getLogs', [{ address: POOL, topics: [['0x' + '11'.repeat(32), '0x' + '12'.repeat(32)], null], fromBlock: '0x1', toBlock: '0x2' }]);
  assert.equal(open.length, 4); assert.ok(open.every(([u]) => u === NODE));
});
test('what names a payment is never asked of a node in the open, the road being down: its receipt, its transaction, its notes, its escrow’s own event and balance', async () => {
  const own = [
    ['eth_getTransactionReceipt', [H]], ['eth_getTransactionByHash', [H]],
    ['eth_call', [{ to: POOL, data: '0x360b378b' + '00'.repeat(64) }, 'latest']], ['eth_call', [{ to: POOL, input: '0x360B378B' + '00'.repeat(64) }, 'latest']],
    ['eth_getLogs', [{ address: POOL, topics: ['0x' + '11'.repeat(32), '0x' + '22'.repeat(32)], fromBlock: '0x1', toBlock: '0x2' }]],
    // an address that is used once (a swap's escrow, a receive box): what it holds, in ether or a token, and how often it was paid
    ['eth_getBalance', [POOL, 'latest']], ['eth_call', [{ to: H.slice(0, 42), data: '0x70a08231' + '00'.repeat(12) + POOL.slice(2) }, 'latest']], ['eth_call', [{ to: POOL, data: '0xcc09cecd' + '00'.repeat(12) + POOL.slice(2) }, 'latest']],
  ];
  for (const [m, p] of own) {
    open.length = 0;
    assert.equal(road.namesPayment(JSON.stringify({ method: m, params: p })), true, m);
    await assert.rejects(rpc(m, p), (e) => e.routeDown === true, `${m}: it fails, and is not taken for "none"`);
    assert.deepEqual(open, [], m);
  }
  // one of them in a batch holds the whole batch back
  open.length = 0;
  await rpc.batch([{ method: 'eth_blockNumber' }, { method: 'eth_getTransactionReceipt', params: [H] }]).catch(() => {});
  assert.deepEqual(open, []);
});
test('a read that names nothing of the kind still gets an answer with the road down', async () => {
  open.length = 0;
  assert.equal(await rpc('eth_call', [{ to: POOL, data: '0xfc7e9c6f' }, 'latest']), '0x2a');
  assert.equal(open.length, 1);
});

test('onRoad: a pool wallet’s relay is asked by the road, one given a fetch of its own keeps it, and its chain reader is the one above', async () => {
  const made = [], read = [], wm = { makeEvmPoolWallet: (o) => { made.push(o); return o; }, jsonRpc: (urls, f) => { read.push([urls, f]); return 'reader'; } };
  const m = road.onRoad(wm), mine = () => {};
  m.makeEvmPoolWallet({ keeper: KEEPER, store: 1 }); m.makeEvmPoolWallet({ keeper: 'http://127.0.0.1:1/k' }); m.makeEvmPoolWallet({ keeper: KEEPER, fetchImpl: mine });
  assert.equal(made[0].fetchImpl, keeperFetch); assert.equal(made[0].fetchImpl.sealed, true, 'the wallet module sees a sealed road'); assert.equal(made[0].store, 1);
  assert.notEqual(made[1].fetchImpl, keeperFetch); assert.equal(made[2].fetchImpl, mine);
  assert.equal(m.poolRpc({ chainId: 1, rpc: [NODE] }), 'reader'); assert.deepEqual(read[0][0], [NODE]);
  open.length = 0; await assert.rejects(read[0][1](NODE, { method: 'POST', body: JSON.stringify({ id: 1, method: 'eth_getTransactionReceipt', params: [H] }) })); assert.deepEqual(open, []);
});

// Every pool wallet these pages make, and every chain reader they give one, comes through here: none is made with the module's own.
test('no page code makes a pool wallet or its reader around the road', () => {
  const at = (f) => readFileSync(new URL('../dapp/' + f, import.meta.url), 'utf8');
  for (const f of ['front/main.js', 'front/sheets.js', 'swap/later.js']) {
    const s = at(f);
    assert.ok(!/(rpc|l2Rpc): [^,]*\bjsonRpc\(|rpc \|\|= [^;]*\bjsonRpc\(/.test(s), `${f}: a reader for a pool wallet is m.poolRpc(chain)`);
    assert.ok(!/fetch\(`\$\{[^`]*keeper[^`]*`/i.test(s.replace(/relayFetchOf\(keeper\)\)\(`/g, '').replace(/keeperFetch\(`/g, '')), `${f}: a relay is never fetched directly`);
  }
  assert.match(at('front/main.js'), /\.\.\.road\.onRoad\(wm\)/); assert.match(at('swap/later.js'), /wm: \{ \.\.\.wm, \.\.\.onRoad\(wm\) \}/);
});
