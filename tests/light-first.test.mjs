// dapp/trade/rpc.js: cheap reads of the LATEST state are asked of a light node first (ours, or the reader's own), and nothing else is.
// Pinned: which methods are promoted; that a numbered block, a receipt, a transaction, a block or a log is NOT (a light node answers an old
// transaction with null and a caller reads null as "not there"); that a node resting after a limit goes behind the others; that the reader's
// own node (127.0.0.1:8545) is a light node too; that 'tacit-light-first'='0' turns it off; and that a node is recognised by its PUBLISHED log span.
//
// Run: node --test tests/light-first.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }, configurable: true, writable: true });
const { ETH_NODES, ETH_LOG_NODES, refuses } = await import('../dapp/eth-nodes.js');
const { hedgedRpc, nodeHealth } = await import('../dapp/trade/rpc.js');

const OURS = ETH_NODES.find((u) => u.includes('tacit-node-gw'));
const FIRST_HISTORY = ETH_NODES.find((u) => !u.includes('tacit-node-gw'));
const A = '0x' + 'ab'.repeat(20);
const firstAsked = async (method, params, hosts = ETH_NODES, extra = {}) => {
  const hits = [];
  const fetchImpl = async (u) => { hits.push(new URL(u).host + new URL(u).pathname.replace(/\/$/, '')); return { status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x1' }) }; };
  await hedgedRpc(hosts, method, params, { fetchImpl, hedgeMs: 0, ...extra });
  return hits[0];
};
const OUR_ID = new URL(OURS).host + new URL(OURS).pathname;

test('the cheap latest-state reads go to the light node first', async () => {
  assert.ok(OURS, 'our node is in the list');
  for (const [m, p] of [['eth_getBalance', [A, 'latest']], ['eth_getBalance', [A]], ['eth_call', [{ to: A, data: '0x' }, 'latest']], ['eth_blockNumber', []], ['eth_chainId', []], ['eth_getCode', [A, 'latest']], ['eth_getStorageAt', [A, '0x0', 'latest']], ['eth_getTransactionCount', [A, 'latest']], ['eth_estimateGas', [{ to: A }]], ['eth_gasPrice', []], ['eth_maxPriorityFeePerGas', []]])
    assert.equal(await firstAsked(m, p), OUR_ID, `${m} should go to the light node first`);
});

test('our node is first for everything it can answer: receipts, transactions, blocks, numbered-block state, proofs, logs within its window', async () => {
  for (const [m, p] of [['eth_getTransactionReceipt', ['0x' + '11'.repeat(32)]], ['eth_getTransactionByHash', ['0x' + '11'.repeat(32)]], ['eth_getBlockByNumber', ['latest', false]], ['eth_getBlockByHash', ['0x' + '22'.repeat(32), false]], ['eth_getProof', [A, [], 'latest']], ['eth_getBalance', [A, '0x1900000']], ['eth_call', [{ to: A, data: '0x' }, '0x1900000']]])
    assert.equal(await firstAsked(m, p), OUR_ID, `${m} is asked of our node first`);
  assert.equal(await firstAsked('eth_getLogs', [{ address: A, fromBlock: '0x' + (26_000_000).toString(16), toBlock: '0x' + (26_014_999).toString(16) }], ETH_LOG_NODES), OUR_ID, 'a log range inside its window and as wide as its span, 15,000 blocks');
});

// 15,000, not the 45,000 the node itself would serve: the gateway held a wider read for seconds each, and a shield's first read took up to 180 s (dapp/eth-nodes.js LIMITS)
test('a log range wider than 15,000 blocks, or starting before block 25,998,000, is not asked of our node while another can answer it', async () => {
  const hex = (n) => '0x' + n.toString(16);
  const wide = [{ address: A, fromBlock: hex(26_000_000), toBlock: hex(26_015_000) }];                     // 15,001 blocks
  const old = [{ address: A, fromBlock: hex(25_997_000), toBlock: hex(25_998_500) }];                      // starts before the kept history
  const early = [{ address: A, fromBlock: 'earliest', toBlock: hex(25_999_000) }];
  for (const f of [wide, old, early]) assert.notEqual(await firstAsked('eth_getLogs', f, ETH_LOG_NODES), OUR_ID, JSON.stringify(f));
  assert.equal(refuses(OURS, 'eth_getLogs', [{ fromBlock: hex(25_998_000), toBlock: hex(25_998_000 + 14_999) }]), false, '15,000 blocks from the first kept block');
  assert.equal(refuses(OURS, 'eth_getLogs', [{ fromBlock: hex(25_998_000), toBlock: hex(25_998_000 + 15_000) }]), true, 'one block more');
  assert.equal(refuses(OURS, 'eth_getLogs', [{ fromBlock: hex(25_997_999), toBlock: hex(25_998_100) }]), true, 'one block before it');
});

test('a null for a transaction or receipt from our node is passed over while another node can answer; kept only when none can', async () => {
  const H = '0x' + '11'.repeat(32), tx = { hash: H, blockNumber: '0x1000000' };
  const run = async (method, answers) => {
    const asked = [];
    const fetchImpl = async (u) => {
      const host = new URL(u).host + new URL(u).pathname.replace(/\/$/, ''); asked.push(host);
      const a = host in answers ? answers[host] : answers['*'];
      if (a === 'error') return { status: 500, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'boom' } }) };
      return { status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: a }) };
    };
    const out = await hedgedRpc(ETH_NODES, method, [H], { fetchImpl, hedgeMs: 0 });
    return { out, asked };
  };
  for (const m of ['eth_getTransactionByHash', 'eth_getTransactionReceipt']) {
    let r = await run(m, { [OUR_ID]: null, '*': tx });
    assert.deepEqual(r.out, tx, m + ': the next node had it'); assert.equal(r.asked[0], OUR_ID); assert.ok(r.asked.length >= 2);
    r = await run(m, { [OUR_ID]: tx, '*': null });
    assert.deepEqual(r.out, tx); assert.deepEqual(r.asked, [OUR_ID], 'an answer from our node is taken as it is');
    r = await run(m, { '*': null });
    assert.equal(r.out, null, m + ': every node says null, so null'); assert.deepEqual(r.asked.length, 2, 'our null is passed over; the next node keeps all of history, so its null is final');
    r = await run(m, { [OUR_ID]: null, '*': 'error' });
    assert.equal(r.out, null, m + ': our null stands when every other node fails');
  }
  const r = await run('eth_getBalance', { [OUR_ID]: null, '*': '0x5' });
  assert.equal(r.out, null, 'only a transaction or a receipt is held back: any other null is an answer');
  assert.deepEqual(r.asked, [OUR_ID]);
  const full = await (async () => { const asked = []; const fetchImpl = async (u) => { asked.push(new URL(u).host); return { status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: null }) }; }; const out = await hedgedRpc(['https://rpc.mevblocker.io', 'https://eth-mainnet.nodereal.io/x'], 'eth_getTransactionByHash', [H], { fetchImpl, hedgeMs: 0 }); return { out, asked }; })();
  assert.equal(full.out, null); assert.deepEqual(full.asked, ['rpc.mevblocker.io'], 'a node that keeps all of history: its null is the answer, nobody else is asked');
});

test('a light node resting after a limit goes behind the others, and comes back when its rest is over', async () => {
  let t = 1_000_000;
  const health = nodeHealth({ now: () => t });
  health.fail(OURS, 'down');
  assert.notEqual(await firstAsked('eth_getBalance', [A, 'latest'], ETH_NODES, { health }), OUR_ID, 'resting: asked last');
  t += 5 * 60_000;
  assert.equal(await firstAsked('eth_getBalance', [A, 'latest'], ETH_NODES, { health }), OUR_ID, 'rested: first again');
});

test("the reader's own node (127.0.0.1:8545) is a light node too: it goes ahead of the public nodes, in its list position among the light ones", async () => {
  const own = 'http://127.0.0.1:8545';
  const hosts = [own, ...ETH_NODES];
  const hits = [];
  const fetchImpl = async (u) => { hits.push(new URL(u).host); return { status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result: '0x1' }) }; };
  await hedgedRpc(hosts, 'eth_getBalance', [A, 'latest'], { fetchImpl, hedgeMs: 0 });
  assert.equal(hits[0], '127.0.0.1:8545', 'own-node.js puts it at the head of the shared list; it stays there');
  hits.length = 0; await hedgedRpc([...ETH_NODES, own], 'eth_getBalance', [A, 'latest'], { fetchImpl, hedgeMs: 0 });
  assert.equal(hits[0], '127.0.0.1:8545', 'the reader\'s own node is the light one: promoted ahead of our full node for the cheap reads, wherever it sits in the list');
  hits.length = 0; await hedgedRpc([...ETH_NODES, own], 'eth_getTransactionReceipt', ['0x' + '11'.repeat(32)], { fetchImpl, hedgeMs: 0 });
  assert.equal(hits[0], new URL(OURS).host, 'a receipt is not a cheap read: our node first, the reader\'s light node is not promoted for it');
});

test("'tacit-light-first' = '0' turns it off for that browser", async () => {
  store.set('tacit-light-first', '0');
  const own = 'http://127.0.0.1:8545';
  try { assert.equal(await firstAsked('eth_getBalance', [A, 'latest'], [...ETH_NODES, own]), OUR_ID, 'the normal list order: our node is first, the reader\'s node is not promoted'); } finally { store.delete('tacit-light-first'); }
  assert.equal(await firstAsked('eth_getBalance', [A, 'latest'], [...ETH_NODES, own]), '127.0.0.1:8545', 'on again: the reader\'s own light node goes first');
});

test('a node is recognised as light by its published log span, not by name; a host with a wide span is not promoted', async () => {
  const wide = 'https://rpc.mevblocker.io';
  assert.notEqual(await firstAsked('eth_getBalance', [A, 'latest'], [wide, 'https://ethereum-rpc.publicnode.com']), 'x');
  assert.equal(await firstAsked('eth_getBalance', [A, 'latest'], ['https://ethereum-rpc.publicnode.com', wide]), 'ethereum-rpc.publicnode.com', 'no light node in the list: the order is untouched');
});

test("the swap card's own node list and the price strip's own list (they keep their own lists, not ETH_NODES) start with our node", async () => {
  const { readFileSync } = await import('node:fs');
  const card = readFileSync(new URL('../dapp/swap/card.js', import.meta.url), 'utf8');
  const nodes = card.match(/const NODES = \[([^\]]*)\]/)?.[1] || '';
  assert.equal([...nodes.matchAll(/'([^']+)'/g)][0]?.[1], OURS, 'swap/card.js NODES starts with our node: its light() reads are the page\'s cheap reads');
  assert.ok(!(card.match(/const SCAN_NODES = \[([^\]]*)\]/)?.[1] || '').includes(new URL(OURS).host), 'SCAN_NODES (the card\'s heavy reads) is left as it was');
  const px = readFileSync(new URL('../dapp/px-strip.js', import.meta.url), 'utf8');
  const hosts = [...(px.match(/const HOSTS = \[([^\]]*)\]/)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
  assert.ok(!hosts.includes('https://ethereum-rpc.publicnode.com'), 'the price strip has no browser-403 fallback');
  assert.equal(hosts[0], OURS, 'px-strip.js HOSTS starts with our node: its one sequential multicall reads it first, the public nodes only follow when it does not answer');
});
