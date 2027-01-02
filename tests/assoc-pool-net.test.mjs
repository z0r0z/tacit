// dapp/assoc-pool-net.js against stand-in services: the approval service's lists and review status, the node's logs
// (ranges, a depositor filter, an empty answer, a log that arrives without its data), the entrypoint's terms,
// the relayer's fee and the margin put on it, and what a refusal looks like. No network.
//   node tests/assoc-pool-net.test.mjs
import assert from 'node:assert';
import { makeAssocNet, MAX_RELAY_BPS, LOG_STEP } from '../dapp/assoc-pool-net.js';
import { ETH_POOL, NATIVE, SEL, TOPIC } from '../dapp/assoc-pool.js';

let n = 0;
const ok = (s) => { console.log('  ok -', s); n++; };
const w32 = (x) => BigInt(x).toString(16).padStart(64, '0');
const pad = (a) => '0x' + a.toLowerCase().replace(/^0x/, '').padStart(64, '0');
const DEPOSITOR = '0x1111111111111111111111111111111111111111';
const FIRST = ETH_POOL.accounts.from;   // the first block an account derived from a Tacit key can have an event in
const hexBlock = (b) => '0x' + b.toString(16);
const depositLog = (i, { block = 100 + i, logIndex = 1, depositor = DEPOSITOR, broken = false } = {}) => ({
  address: ETH_POOL.pool, topics: [TOPIC.deposited, pad(depositor)], data: broken ? '' : '0x' + [1000 + i, 2000 + i, 5, 3000 + i].map(w32).join(''),
  blockNumber: hexBlock(block), logIndex: hexBlock(logIndex), transactionHash: '0x' + w32(9000 + i),
});
const withdrawLog = (i, { block = 200 + i, logIndex = 2 } = {}) => ({
  address: ETH_POOL.pool, topics: [TOPIC.withdrawn, pad(ETH_POOL.entrypoint)], data: '0x' + [7, 4000 + i, 5000 + i].map(w32).join(''),
  blockNumber: hexBlock(block), logIndex: hexBlock(logIndex), transactionHash: '0x' + w32(9500 + i),
});
const res = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => { if (body === undefined) throw new Error('not json'); return body; } });

// A stand-in node for eth_getLogs: answers from `rows` by address, topics and block range; `maxRange` refuses wider ranges
// the way public nodes do, and every query is recorded.
const logNode = (rows, { head = 30_000_000, maxRange = Infinity, extra = async () => { throw new Error('unexpected'); } } = {}) => {
  const asked = [];
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return hexBlock(head);
    if (method !== 'eth_getLogs') return extra(method, params);
    const f = params[0], from = Number(BigInt(f.fromBlock)), to = Number(BigInt(f.toBlock));
    asked.push({ ...f, from, to });
    if (to - from + 1 > maxRange) throw Object.assign(new Error('query exceeds max block range 100000'), { rpc: { code: -32005 } });
    return rows.filter((l) => l.address.toLowerCase() === f.address.toLowerCase() && f.topics.every((t, i) => t == null || [].concat(t).includes(l.topics[i]))
      && Number(BigInt(l.blockNumber)) >= from && Number(BigInt(l.blockNumber)) <= to);
  };
  return { rpc, asked };
};
const noFetch = async (url) => { throw new Error('no web request expected: ' + url); };

// ── the approval service ──
{
  const seen = [];
  const net = makeAssocNet({ rpc: async () => '0x', fetchImpl: async (url, init) => {
    seen.push({ url, h: init?.headers });
    if (url.endsWith('/mt-leaves')) return res({ aspLeaves: ['1', '22', '333'], stateTreeLeaves: ['4', '5'] });
    throw new Error('unexpected ' + url);
  } });
  const l = await net.leaves();
  assert.deepEqual(l.aspLeaves, [1n, 22n, 333n]);
  assert.deepEqual(l.stateLeaves, [4n, 5n]);
  assert.equal(seen[0].h['X-Pool-Scope'], String(ETH_POOL.scope));
  assert.ok(seen[0].url.startsWith('https://api.0xbow.io/1/public/'));
  const r = await net.reviews([22n, 7n, 8n]);
  assert.equal(r.get(22n), 'approved');
  assert.equal(r.get(7n), 'pending');
  assert.equal(r.get(8n), 'pending');
  assert.ok(seen[1].url.endsWith('/mt-leaves'));
  for (const x of seen) { assert.equal(x.h['X-Labels'], undefined); assert.ok(!/22|,7|8$/.test(x.url.split('/public/')[1])); }
  assert.equal((await net.reviews([])).size, 0);
  assert.equal(seen.length, 2);
  ok('the lists are read with the pool scope; review status comes from the public list, with no label sent');

  const bad = makeAssocNet({ rpc: async () => '0x', fetchImpl: async () => res({ aspLeaves: ['1', 'x'], stateTreeLeaves: [] }) });
  await assert.rejects(() => bad.leaves(), /malformed approval list/);
  const bad2 = makeAssocNet({ rpc: async () => '0x', fetchImpl: async () => res({ aspLeaves: ['1'], stateTreeLeaves: [12] }) });
  await assert.rejects(() => bad2.leaves(), /malformed commitment list/);
  ok('a list with anything but decimal strings in it is refused');
}

// ── events: through the RPC, ranges, the depositor filter, an empty answer, a log without data ──
{
  const all = Array.from({ length: 7 }, (_, i) => depositLog(i, { block: FIRST + 10 + i * 150_000 }));
  const { rpc, asked } = logNode(all, { head: FIRST + 5_000_000 });
  const net = makeAssocNet({ rpc, fetchImpl: noFetch });
  const raw = await net.logs({ topic0: TOPIC.deposited });
  assert.equal(raw.length, 7);
  const walked = [...asked].sort((a, b) => a.from - b.from);
  assert.equal(walked[0].from, FIRST);
  assert.equal(walked[walked.length - 1].to, FIRST + 5_000_000);
  for (let i = 1; i < walked.length; i++) assert.equal(walked[i].from, walked[i - 1].to + 1);
  assert.equal(asked[0].address, ETH_POOL.pool);
  assert.deepEqual(asked[0].topics, [TOPIC.deposited]);
  ok('logs are read with eth_getLogs over the page\'s RPC, in contiguous ranges from the first block an account can be in to the head');

  // a long range is walked in parts side by side, never more than six reads at once; one that fails stops the rest
  let out = 0, most = 0, reads = 0;
  const busyNode = (fail) => makeAssocNet({ fetchImpl: noFetch, rpc: async (m, p) => {
    if (m === 'eth_blockNumber') return hexBlock(FIRST + 600_000);
    reads++; most = Math.max(most, ++out); await new Promise((r) => setTimeout(r, 1)); out--;
    if (fail && Number(BigInt(p[0].fromBlock)) === FIRST) throw new Error('execution aborted');
    return [];
  } });
  assert.deepEqual(await busyNode(false).logs({ topic0: TOPIC.deposited }), []);
  assert.equal(reads, 121); assert.equal(most, 6);
  reads = 0;
  await assert.rejects(() => busyNode(true).logs({ topic0: TOPIC.deposited }), /execution aborted/);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(reads <= 12, `${reads} reads after a failure`);
  ok('a long range is read six parts at a time, and a failure ends them all');

  // a node that stalls once is asked again, and the read goes on from there
  let stalls = 0;
  const stalling = makeAssocNet({ fetchImpl: noFetch, rpc: async (m, p) => {
    if (m === 'eth_blockNumber') return hexBlock(FIRST + 9_000);
    if (Number(BigInt(p[0].fromBlock)) === FIRST + 5_000 && !stalls++) throw Object.assign(new Error('signal timed out'), { all: [new Error('signal timed out'), new Error('http 503')] });
    return all.filter((l) => Number(BigInt(l.blockNumber)) >= Number(BigInt(p[0].fromBlock)) && Number(BigInt(l.blockNumber)) <= Number(BigInt(p[0].toBlock)));
  } });
  assert.equal((await stalling.deposits({ depositor: DEPOSITOR })).length, 1);
  assert.equal(stalls, 2);
  ok('a read that stalls is made again');

  asked.length = 0;
  const mine = await net.deposits({ depositor: DEPOSITOR });
  assert.equal(mine.length, 7);
  assert.deepEqual(asked[0].topics, [TOPIC.deposited, pad(DEPOSITOR)]);
  assert.deepEqual(mine[0], { depositor: DEPOSITOR, commitment: 1000n, label: 2000n, value: 5n, precommitment: 3000n, block: FIRST + 10, logIndex: 1, tx: '0x' + w32(9000) });
  const none = await net.deposits({ depositor: '0x2222222222222222222222222222222222222222' });
  assert.deepEqual(none, []);
  ok('a depositor filter is a topic of the query and decodes each deposit; an account with none gets an empty list');

  const narrow = logNode(all, { head: FIRST + 5_000_000, maxRange: 100_000 });
  const got = await makeAssocNet({ rpc: narrow.rpc, fetchImpl: noFetch }).deposits({});
  assert.equal(got.length, 7);
  assert.ok(narrow.asked.filter((q) => q.to - q.from + 1 <= 100_000).length >= 50);
  ok('a node that refuses a wide range is asked again in the range it names');

  // every range fits the keeper's /rpc (5000 blocks), so the reader never sends a depositor query to a public node; a
  // second read of the same query starts where the settled part of the first ended
  assert.ok(LOG_STEP <= 5000);
  const kept = logNode(all, { head: FIRST + 20_000 });
  const keptNet = makeAssocNet({ rpc: kept.rpc, fetchImpl: noFetch });
  assert.equal((await keptNet.deposits({ depositor: DEPOSITOR })).length, 1);
  assert.ok(kept.asked.every((q) => q.to - q.from + 1 <= 5000));
  kept.asked.length = 0;
  assert.equal((await keptNet.deposits({ depositor: DEPOSITOR })).length, 1);
  assert.deepEqual(kept.asked.map((q) => [q.from, q.to]), [[FIRST + 20_000 - 63, FIRST + 20_000]]);
  ok('each log range fits the keeper\'s limit, and a repeated read asks only for the blocks near the head');

  // one log without its data: repaired from its receipt
  const withBroken = [...all.slice(0, 3), depositLog(3, { block: all[3] && Number(BigInt(all[3].blockNumber)), broken: true }), ...all.slice(4)];
  const rc = (logs) => async (method) => { if (method === 'eth_getTransactionReceipt') return logs ? { logs } : null; throw new Error('unexpected ' + method); };
  const net2 = makeAssocNet({ rpc: logNode(withBroken, { extra: rc([{ ...all[3], logIndex: '0x5' }]) }).rpc, fetchImpl: noFetch });
  const fixed = await net2.deposits({});
  assert.equal(fixed.length, 7);
  assert.equal(fixed.find((d) => d.label === 2003n).logIndex, 5);
  // a broken log nobody can repair is dropped, not decoded into undefined fields
  assert.equal((await makeAssocNet({ rpc: logNode(withBroken, { extra: rc(null) }).rpc, fetchImpl: noFetch }).deposits({})).length, 6);
  // the same log listed twice is one; a removed log is not counted
  assert.equal((await makeAssocNet({ rpc: logNode([all[0], all[0], all[1], { ...all[2], removed: true }]).rpc, fetchImpl: noFetch }).deposits({})).length, 2);
  ok('a log that arrives without data is read again from its receipt, dropped if it cannot be, and a repeated or removed one is not counted twice');

  const failing = makeAssocNet({ rpc: async (m) => { if (m === 'eth_blockNumber') return '0x2000000'; throw new Error('execution aborted'); }, fetchImpl: noFetch });
  await assert.rejects(() => failing.deposits({}), /execution aborted/);
  const odd = makeAssocNet({ rpc: async (m) => (m === 'eth_blockNumber' ? '0x2000000' : { result: 'nope' }), fetchImpl: noFetch });
  await assert.rejects(() => odd.deposits({}), /did not answer/);
  ok('a failing node is an error, not an empty history');
}

// ── the chain: roots, counters, terms, spent ──
{
  const roots = Array.from({ length: 64 }, (_, i) => BigInt(1000 + i));
  const rpc = async (method, params) => {
    if (method === 'eth_blockNumber') return '0x64';
    if (method === 'eth_getTransactionReceipt') return null;
    const { to, data } = params[0];
    if (data.startsWith(SEL.currentRoot)) return '0x' + w32(777);
    if (data.startsWith(SEL.latestRoot)) return '0x' + w32(888);
    if (data.startsWith(SEL.nonce)) return '0x' + w32(6350);
    if (data.startsWith(SEL.currentTreeSize)) return '0x' + w32(13763);
    if (data.startsWith(SEL.roots)) return '0x' + w32(roots[parseInt(data.slice(10), 16)] ?? 0);
    if (data.startsWith(SEL.nullifierHashes)) return '0x' + w32(BigInt('0x' + data.slice(10)) === 55n ? 1 : 0);
    if (data.startsWith(SEL.assetConfig)) { assert.equal(to, ETH_POOL.entrypoint); assert.equal(data.slice(10), pad(NATIVE).slice(2)); return '0x' + [ETH_POOL.pool, 4_000_000_000_000_000n, 25, 500].map(w32).join(''); }
    throw new Error('unexpected call ' + data.slice(0, 10));
  };
  const net = makeAssocNet({ rpc, fetchImpl: async () => res({}) });
  assert.deepEqual(await net.head(), { stateRoot: 777n, aspRoot: 888n, nonce: 6350n, treeSize: 13763n, block: 100 });
  assert.equal(await net.stateRootKnown(777n), true);
  assert.equal(await net.stateRootKnown(1030n), true);
  assert.equal(await net.stateRootKnown(5n), false);
  assert.equal(await net.spent(55n), true);
  assert.equal(await net.spent(56n), false);
  ok('the head, a known state root (the current one or one of the last 64), and a spent nullifier are read from the chain');
  assert.deepEqual(await net.config(), { minDeposit: 4_000_000_000_000_000n, vettingBps: 25n, maxRelayBps: 500n });
  const down = makeAssocNet({ rpc: async () => { throw new Error('down'); }, fetchImpl: async () => res({}) });
  assert.deepEqual(await down.config(), { minDeposit: 10n ** 16n, vettingBps: 50n, maxRelayBps: BigInt(MAX_RELAY_BPS) });
  ok('the entrypoint\'s terms are read for ETH; the constants stand in when the read fails');
}

// ── a relayer: the fee, the margin on it, the cap, and a refusal ──
{
  const relayerFetch = (quoteBps, { feeReceiverAddress = '0xEC15c20015e72748F03065ed80c41cb882E3fB66', ok: up = true } = {}) => async (url, init) => {
    if (!up) throw new Error('unreachable');
    if (url.includes('/relayer/details')) return res({ feeBPS: '10', feeReceiverAddress, chainId: 1, assetAddress: NATIVE, minWithdrawAmount: '0', maxGasPrice: '40000000000' });
    if (url.endsWith('/relayer/quote')) { assert.deepEqual(JSON.parse(init.body), { chainId: 1, amount: '20000000000000000', asset: NATIVE }); return res({ baseFeeBPS: '10', feeBPS: String(quoteBps), gasPrice: '59375698', detail: {} }); }
    throw new Error('unexpected ' + url);
  };
  const rpc = async () => '0x' + [ETH_POOL.pool, 10n ** 16n, 50, 1000].map(w32).join('');
  const amount = 20_000_000_000_000_000n;
  const pick = (bps, o) => makeAssocNet({ rpc, fetchImpl: relayerFetch(bps, o) }).pickRelayer(amount);
  assert.equal((await pick(10)).bps, 12n);
  assert.equal((await pick(29)).bps, 35n);
  assert.equal((await pick(29)).quotedBps, 29n);
  assert.equal((await pick(900)).bps, 1000n);          // a fifth more would pass the cap: ask the cap itself
  assert.equal((await pick(1000)).bps, 1000n);
  assert.equal((await pick(1001)).bps, null);          // too small to relay at this gas
  const r = await pick(29);
  assert.equal(r.feeReceiver, '0xEC15c20015e72748F03065ed80c41cb882E3fB66');
  assert.equal(r.gasPrice, 59375698n);
  assert.equal(r.capBps, 1000n);
  await assert.rejects(() => pick(10, { feeReceiverAddress: 'nope' }), /no relayer answered: no fee address/);
  await assert.rejects(() => pick(10, { ok: false }), /no relayer answered: unreachable/);
  ok('a relayer\'s quote gets a fifth added within the entrypoint\'s cap, an amount over the cap is marked too small, a bad answer is skipped');

  const sent = [];
  const reqNet = (reply) => makeAssocNet({ rpc, fetchImpl: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return reply; }, relayers: ['https://relay.example'] }).relayerOf('https://relay.example');
  const body = { withdrawal: { processooor: ETH_POOL.entrypoint, data: '0x00' }, proof: { pi_a: ['1', '2', '1'] }, publicSignals: [1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n], scope: ETH_POOL.scope };
  const done = await reqNet(res({ success: true, txHash: '0xabc', requestId: 'r' })).request(body);
  assert.equal(done.txHash, '0xabc');
  assert.deepEqual(Object.keys(sent[0].body).sort(), ['chainId', 'proof', 'publicSignals', 'scope', 'withdrawal']);
  assert.deepEqual(sent[0].body.publicSignals, ['1', '2', '3', '4', '5', '6', '7', '8']);
  assert.equal(sent[0].body.scope, String(ETH_POOL.scope));
  assert.equal(sent[0].body.chainId, 1);
  assert.equal(sent[0].url, 'https://relay.example/relayer/request');
  await assert.rejects(() => reqNet(res({ message: 'Failed to parse request payload' }, 400)).request(body), /Failed to parse request payload/);
  await assert.rejects(() => reqNet(res({ success: false, error: 'the relay reverted' })).request(body), /the relay reverted/);
  await assert.rejects(() => reqNet(res(undefined, 500)).request(body), /refused \(HTTP 500\)/);
  ok('a withdrawal request is exactly the relayer\'s schema, with every number a string; its refusals come back as errors with its words');
}

// ── completeness against the pool's counters ──
{
  const evs = Array.from({ length: 5 }, (_, i) => depositLog(i, { block: FIRST + 100 + i }));
  const wds = [0, 1, 2].map((i) => withdrawLog(i, { block: FIRST + 200 + i }));
  const counters = (nonce, size) => async (method, params) => {
    const data = params[0].data;
    if (data.startsWith(SEL.nonce)) return '0x' + w32(ETH_POOL.accounts.deposits + BigInt(nonce));          // (since the first block read: the pool counts from its own beginning)
    if (data.startsWith(SEL.currentTreeSize)) return '0x' + w32(ETH_POOL.accounts.leaves + BigInt(size));
    return '0x' + w32(1);
  };
  const mk = (nonce, size) => makeAssocNet({ rpc: logNode([...evs, ...wds], { head: FIRST + 1000, extra: counters(nonce, size) }).rpc, fetchImpl: noFetch });
  const whole = mk(5, 8);
  const d = await whole.allDeposits();
  assert.equal(d.complete, true);
  assert.equal(d.expected, 5n);
  assert.equal(d.events.length, 5);
  const wd = await whole.allWithdrawals();
  assert.equal(wd.complete, true);                                          // 5 deposits + 3 withdrawals = 8 leaves
  assert.equal(wd.events[0].spentNullifier, 4000n);
  const short = mk(6, 9);
  assert.equal((await short.allDeposits()).complete, false);
  assert.equal((await short.allWithdrawals()).complete, true);
  assert.equal((await mk(5, 9).allWithdrawals()).complete, false);
  assert.equal((await whole.allWithdrawals({ from: FIRST + 10 })).complete, null);          // a partial range cannot be counted
  ok('the deposit and withdrawal lists are checked against the pool\'s nonce and tree size, and a partial range says it cannot be checked');

  const node = logNode([...evs, ...wds], { head: FIRST + 1000 });
  const hist = await makeAssocNet({ rpc: node.rpc, fetchImpl: noFetch }).historyOf(DEPOSITOR);
  assert.equal(hist.deposits.length, 5);
  assert.equal(hist.withdrawals.length, 3);
  assert.deepEqual(hist.ragequits, []);
  const wq = node.asked.find((q) => q.topics[0] === TOPIC.withdrawn), oq = node.asked.filter((q) => q !== wq);
  assert.equal(wq.from, FIRST + 100);
  assert.deepEqual(oq.map((q) => q.topics), [[[TOPIC.deposited, TOPIC.ragequit], pad(DEPOSITOR)]]);   // (one query for both of what carries the account's address)
  const exit = { address: ETH_POOL.pool, topics: [TOPIC.ragequit, pad(DEPOSITOR)], data: '0x' + [1000, 2000, 5].map(w32).join(''), blockNumber: hexBlock(FIRST + 300), logIndex: '0x3', transactionHash: '0x' + w32(9700) };
  const left = await makeAssocNet({ rpc: logNode([...evs, ...wds, exit], { head: FIRST + 1000 }).rpc, fetchImpl: noFetch }).historyOf(DEPOSITOR);
  assert.deepEqual([left.deposits.length, left.ragequits.length, left.ragequits[0].label, left.ragequits[0].ragequitter], [5, 1, 2000n, DEPOSITOR]);
  ok('an account\'s history is its deposits, the withdrawals since the first of them, and its exits, all read from the node');
}

console.log(`\n${n} groups passed`);
