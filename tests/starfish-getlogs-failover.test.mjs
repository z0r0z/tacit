// The main site's leader-free exit reads the landing contract's `Published` logs through dapp/json-rpc.js (dapp/starfish/wallet/page.js, `getLogs`): our
// gateway first, MEV Blocker next, a node that has not answered in its time is passed over, and a read fails only when both fail. The page's module needs a
// browser to load, so the first test pins its source and the others run the same reader with the same two hosts (and so the same request lanes), the same
// windows of 9,500 blocks and the same per-node time, against nodes that stall.
//   node --test tests/starfish-getlogs-failover.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { jsonRpc, forgetRests } from '../dapp/json-rpc.js';

const GW = 'https://tacit-node-gw.onrender.com/eth', MEV = 'https://rpc.mevblocker.io';
const CORE = '0x000000000000001a8f86d612db457d7c0252a282', BORN = 26_645_808n, HEAD = 26_689_194n;   // 43,386 blocks: five windows

test('the main site reads the contract\'s logs through the gateway and then MEV Blocker, in windows of 9,500 blocks, with a time for each node', () => {
  const page = readFileSync(new URL('../dapp/starfish/wallet/page.js', import.meta.url), 'utf8');
  const at = page.indexOf('getLogs: async (filter)');
  assert.ok(at > 0, 'the page has its own getLogs');
  const body = page.slice(at, page.indexOf('sendTx,', at));
  assert.match(body, /jsonRpc\(\[\s*'https:\/\/tacit-node-gw\.onrender\.com\/eth',\s*'https:\/\/rpc\.mevblocker\.io'\s*\],\s*logsRoute,\s*\{\s*timeoutMs:\s*8_?000\s*\}\)/, 'both nodes, one after the other, 8 s for each');
  assert.match(body, /9500n/, 'windows of 9,500 blocks');
  assert.doesNotMatch(body, /\bfetch\(/, 'no read of its own beside the reader');
});

// the nodes: `stall` names the methods a node never answers (to the end of its time), the others are answered at once
const world = (stalls) => {
  const asked = [];
  const fetchImpl = (url, init) => {
    const body = JSON.parse(init.body);
    asked.push([url, body.method]);
    if (stalls[url]?.includes(body.method)) {
      // AbortSignal.timeout's own timer does not keep Node's event loop alive, so a stub that only waits for it would be dropped as "never settles"
      return new Promise((_, no) => { const keep = setInterval(() => {}, 25); init.signal.addEventListener('abort', () => { clearInterval(keep); no(init.signal.reason); }, { once: true }); });
    }
    const result = body.method === 'eth_blockNumber' ? '0x' + HEAD.toString(16) : [{ address: CORE, blockNumber: body.params[0].fromBlock, topics: [], data: '0x' }];
    return Promise.resolve({ status: 200, json: async () => ({ jsonrpc: '2.0', id: body.id, result }) });
  };
  const count = (url, method) => asked.filter(([u, m]) => u === url && (!method || m === method)).length;
  return { asked, fetchImpl, count };
};
// what the page's getLogs does, call for call
const getLogs = async (node) => {
  const head = BigInt(await node('eth_blockNumber', [])), asks = [];
  for (let a = BORN; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ address: CORE, topics: [], fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : 'latest' }]));
  return (await Promise.all(asks)).flat();
};
const ALL = ['eth_blockNumber', 'eth_getLogs'];

for (const [what, stalls] of [['answers nothing', { [GW]: ALL }], ['answers the block number and then stalls on every eth_getLogs', { [GW]: ['eth_getLogs'] }]]) {
  test(`when the gateway ${what}, all five windows come from MEV Blocker, within about one node time, and the next read does not ask the gateway first`, async () => {
    forgetRests();
    const w = world(stalls), node = jsonRpc([GW, MEV], w.fetchImpl, { timeoutMs: 150 });
    const t0 = Date.now(), logs = await getLogs(node);
    assert.equal(logs.length, 5, 'one log from each window');
    assert.deepEqual(logs.map((l) => BigInt(l.blockNumber)), [0, 1, 2, 3, 4].map((i) => BORN + BigInt(i) * 9500n), 'each window answered for its own blocks');
    assert.ok(w.count(GW) > 0, 'the gateway was asked first');
    assert.equal(node.node, MEV, 'the answers came from MEV Blocker');
    assert.ok(Date.now() - t0 < 2000, `read in ${Date.now() - t0} ms`);
    const before = w.count(GW);
    assert.equal((await getLogs(node)).length, 5);
    assert.equal(w.count(GW), before, 'the nodes are asked from the one that answered, so the gateway is not waited on again');
  });
}

test('when the first node stalls and the second does not, the read waits only once for the first, however many windows there are', async () => {
  forgetRests();
  const w = world({ [GW]: ALL }), node = jsonRpc([GW, MEV], w.fetchImpl, { timeoutMs: 400 });
  const t0 = Date.now();
  await getLogs(node);
  const took = Date.now() - t0;
  assert.ok(took < 1300, `five windows in ${took} ms (one node time is 400)`);
});

test('when both nodes stall, the read fails and says which nodes did not answer, with nothing taken', async () => {
  forgetRests();
  const w = world({ [GW]: ALL, [MEV]: ALL }), node = jsonRpc([GW, MEV], w.fetchImpl, { timeoutMs: 100 });
  await assert.rejects(getLogs(node), (e) => { assert.equal(e.all?.length, 2, 'both nodes are named in the error'); return true; });
});

test('when the gateway answers and MEV Blocker would not, MEV Blocker is never asked', async () => {
  forgetRests();
  const w = world({ [MEV]: ALL }), node = jsonRpc([GW, MEV], w.fetchImpl, { timeoutMs: 150 });
  assert.equal((await getLogs(node)).length, 5);
  assert.equal(w.count(MEV), 0);
});
