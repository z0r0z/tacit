#!/usr/bin/env node
// The wallet-read gateway (src/evm-pool-rpc-gateway.js): sealed to its own key, reads only, public nodes, and nothing of the relay's. Run: node worker-relay/tests/evm-pool-rpc-gateway.test.mjs
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { makeSealedFetch, newGatewayKey, gatewayKeys } from '../../dapp/sealed-request.js';
import { makeRpcGateway, makeNodeRequest, nodesOf, voiceNodes } from '../src/evm-pool-rpc-gateway.js';

let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };

await check('node lists are validated', () => {
  assert.deepEqual([...nodesOf('{"1":["https://a.test","https://b.test"],"8453":["https://c.test"]}').keys()], [1, 8453]);
  assert.throws(() => nodesOf('nope'), /not JSON/);
  assert.throws(() => nodesOf('{"1":["http://plain.test"]}'), /https/);
  assert.throws(() => nodesOf('{"x":["https://a.test"]}'), /list of urls/);
  assert.throws(() => nodesOf('{"1":[]}'), /list of urls/);
});

await check('a node that fails is skipped, the one that answered goes first next time, and a node\'s own error is final', async () => {
  const hits = [];
  const fetchImpl = async (url, init) => {
    hits.push(url); const b = JSON.parse(init.body);
    if (url === 'https://down.test') throw new Error('refused');
    if (url === 'https://busy.test') return new Response('{}', { status: 429 });
    if (b.method === 'eth_call') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } }));
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: b.method === 'eth_getTransactionReceipt' ? undefined : '0x10' }));
  };
  const req = makeNodeRequest(['https://down.test', 'https://busy.test', 'https://ok.test'], { fetchImpl });
  assert.equal(await req('eth_getBalance', ['0xaa', 'latest']), '0x10');
  assert.deepEqual(hits, ['https://down.test', 'https://busy.test', 'https://ok.test']);
  hits.length = 0; await req('eth_blockNumber');
  assert.deepEqual(hits, ['https://ok.test'], 'starts at the node that answered');
  hits.length = 0;
  await assert.rejects(req('eth_call', [{}, 'latest']), (e) => e.code === 3 && /revert/.test(e.message));
  assert.deepEqual(hits, ['https://ok.test'], 'a revert is not asked of another node');
  assert.equal(await req('eth_getTransactionReceipt', ['0x1']), null, 'no result is null');
  await assert.rejects(makeNodeRequest(['https://down.test'], { fetchImpl })('eth_blockNumber'), /refused/);
});

await check('our own node leads: a log read another node had to answer moves nobody, and a node that was down leads again after its rest', async () => {
  let hits = [], down = false, clock = 1e12;
  const OURS_URL = 'https://node.tacit.finance/eth';
  const fetchImpl = async (url, init) => {
    hits.push(new URL(url).hostname); const b = JSON.parse(init.body);
    if (url === OURS_URL && down) throw new Error('refused');
    if (url === OURS_URL && b.method === 'eth_getLogs') return new Response(JSON.stringify({ id: b.id, error: { code: -32602, message: 'history on this node starts at block 25998000' } }));
    return new Response(JSON.stringify({ id: b.id, result: b.method === 'eth_getLogs' ? [] : '0x1' }));
  };
  const req = makeNodeRequest([OURS_URL, 'https://b.test'], { fetchImpl, now: () => clock });
  const asked = async (m) => { hits = []; await req(m, [{}]); return hits; };
  assert.deepEqual(await asked('eth_getLogs'), ['node.tacit.finance', 'b.test']);
  assert.deepEqual(await asked('eth_getBalance'), ['node.tacit.finance']);
  down = true;
  assert.deepEqual(await asked('eth_getBalance'), ['node.tacit.finance', 'b.test']);
  assert.deepEqual(await asked('eth_getBalance'), ['b.test'], 'it is not waited on while it rests');
  down = false; clock += 31_000;
  assert.deepEqual(await asked('eth_getBalance'), ['node.tacit.finance']);
});

await check('a node that does not answer is left in time for the page, which gives up on a whole envelope after 6 s', async () => {
  const hung = (init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const fetchImpl = async (url, init) => (url.includes('stuck') ? hung(init) : new Response(JSON.stringify({ id: JSON.parse(init.body).id, result: '0x1' })));
  const awake = setInterval(() => {}, 1000);   // (an AbortSignal.timeout does not keep Node alive by itself)
  const took = async (p) => { const t0 = Date.now(); await p; return Date.now() - t0; };
  try {
    const one = await took(makeNodeRequest(['https://stuck.test', 'https://ok.test'], { fetchImpl })('eth_call', [{}, 'latest']).then((r) => assert.equal(r, '0x1')));
    assert.ok(one < 3500, `the next node answers: ${one} ms`);
    const all = await took(assert.rejects(makeNodeRequest(['https://stuck.a.test', 'https://stuck.b.test', 'https://stuck.c.test'], { fetchImpl })('eth_call', [{}, 'latest'])));
    assert.ok(all < 4800, `a group of stuck nodes gives up: ${all} ms`);
  } finally { clearInterval(awake); }
});

await check('a node out of its allowance is passed over; a revert that speaks of a rate limit is still the answer', async () => {
  const hits = [];
  const fetchImpl = async (url, init) => {
    hits.push(new URL(url).hostname); const b = JSON.parse(init.body);
    const error = url === 'https://spent.test' ? { code: -32001, message: "You've reached the usage limit for your current plan." }
      : b.method === 'eth_estimateGas' ? { code: 3, message: 'execution reverted: rate limit', data: '0x08c379a0' } : null;
    return new Response(JSON.stringify(error ? { id: b.id, error } : { id: b.id, result: '0x2' }));
  };
  const req = makeNodeRequest(['https://spent.test', 'https://ok.test'], { fetchImpl });
  assert.equal(await req('eth_call', [{}, 'latest']), '0x2');
  hits.length = 0; await req('eth_call', [{}, 'latest']);
  assert.deepEqual(hits, ['ok.test'], 'it rests');
  await assert.rejects(req('eth_estimateGas', [{}]), (e) => e.code === 3);
});

await check('the public nodes take turns, and our own still leads its group', async () => {
  let hits = [];
  const fetchImpl = async (url, init) => { hits.push(new URL(url).hostname); return new Response(JSON.stringify({ id: JSON.parse(init.body).id, result: '0x1' })); };
  const pubs = makeNodeRequest(['https://a.test', 'https://b.test', 'https://c.test'], { fetchImpl });
  for (let i = 0; i < 6; i++) await pubs('eth_call', [{}, 'latest']);
  assert.deepEqual(hits, ['a.test', 'b.test', 'c.test', 'a.test', 'b.test', 'c.test']);
  hits = [];
  await Promise.all(Array.from({ length: 30 }, () => pubs('eth_call', [{}, 'latest'])));
  assert.deepEqual(['a.test', 'b.test', 'c.test'].map((h) => hits.filter((x) => x === h).length), [10, 10, 10], 'the calls of one batch are shared too');
  hits = [];
  const mine = makeNodeRequest(['https://a.test', 'https://node.tacit.finance/eth', 'https://b.test'], { fetchImpl });
  for (let i = 0; i < 4; i++) await mine('eth_getBalance', ['0xaa', 'latest']);
  assert.deepEqual([...new Set(hits)], ['node.tacit.finance']);
});

await check('a slow node is raced by the next, then asked last for a while', async () => {
  let hits = [], clock = 1e12;
  const hung = (init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));
  const dropped = [];
  const fetchImpl = async (url, init) => {
    hits.push(new URL(url).hostname);
    if (url === 'https://slow.test') { init.signal.addEventListener('abort', () => dropped.push(url)); return hung(init); }
    return new Response(JSON.stringify({ id: JSON.parse(init.body).id, result: '0x3' }));
  };
  const req = makeNodeRequest(['https://slow.test', 'https://ok.test'], { fetchImpl, hedgeMs: 40, now: () => clock });
  assert.equal(await req('eth_call', [{}, 'latest']), '0x3');
  assert.deepEqual(hits, ['slow.test', 'ok.test']);
  assert.deepEqual(dropped, ['https://slow.test'], 'the unanswered ask is dropped');
  hits = []; await req('eth_call', [{}, 'latest']); await req('eth_call', [{}, 'latest']);
  assert.deepEqual(hits, ['ok.test', 'ok.test']);
});

await check('what a node says about itself sends the read to the next; what it says about the chain is the answer', async () => {
  const saying = (error) => makeNodeRequest(['https://first.test', 'https://ok.test'], { fetchImpl: async (url, init) => {
    const b = JSON.parse(init.body);
    return new Response(JSON.stringify(url === 'https://first.test' ? { id: b.id, error } : { id: b.id, result: '0x4' }));
  } })('eth_call', [{}, 'latest']);
  for (const error of [{ code: -32000, message: 'header not found' }, { code: -32603, message: 'service temporarily unavailable' }, { code: -32000, message: 'missing trie node' }, { code: -32601, message: 'the method eth_call does not exist' }])
    assert.equal(await saying(error), '0x4', error.message);
  for (const error of [{ code: -32000, message: 'execution reverted' }, { code: 3, message: 'x', data: '0x' }, { code: -32000, message: 'out of gas' }, { code: -32000, message: 'insufficient funds for gas * price + value' },
    { code: -32003, message: 'EVM error: StackUnderflow' }, { code: -32003, message: 'EVM error: InvalidFEOpcode' }, { code: -32000, message: 'stack limit reached 1024 (1023)' }])
    await assert.rejects(saying(error), (e) => e.message === error.message && e.code === error.code, error.message);
  await assert.rejects(makeNodeRequest(['https://a.test', 'https://b.test'], { fetchImpl: async (u, i) => new Response(JSON.stringify({ id: JSON.parse(i.body).id, error: { code: -32000, message: 'header not found' } })) })('eth_call', [{}, 'latest']), (e) => e.code === -32000 && /header not found/.test(e.message), 'all of them: the last word');
});

await check('a node out of its allowance is left longer than one that stumbled, for every group that shares its health', async () => {
  let hits = [], clock = 1e12;
  const fetchImpl = async (url, init) => {
    hits.push(new URL(url).hostname); const b = JSON.parse(init.body);
    if (url === 'https://spent.test') return new Response('{"message":"You have reached the usage limit for your current plan"}', { status: 429 });
    if (url === 'https://stumbles.test') return new Response('', { status: 502 });
    if (url === 'https://paid.test') return new Response('{"error":{"code":-32002,"message":"This endpoint is no longer available."}}', { status: 402 });
    return new Response(JSON.stringify({ id: b.id, result: '0x5' }));
  };
  const resting = new Map(), opts = { fetchImpl, now: () => clock, resting };
  const req = makeNodeRequest(['https://spent.test', 'https://stumbles.test', 'https://ok.test'], opts);
  await req('eth_call', [{}, 'latest']);
  hits = []; await makeNodeRequest(['https://spent.test', 'https://ok.test'], opts)('eth_call', [{}, 'latest']);
  assert.deepEqual(hits, ['ok.test'], 'another reader of the same node knows');
  const asked = async () => { hits = []; for (let i = 0; i < 4; i++) await req('eth_call', [{}, 'latest']); return [...new Set(hits)].sort(); };
  clock += 31_000; assert.deepEqual(await asked(), ['ok.test', 'stumbles.test'], 'the one that stumbled is back, the spent one is not');
  clock += 300_000; assert.deepEqual(await asked(), ['ok.test', 'spent.test', 'stumbles.test']);
  const gone = makeNodeRequest(['https://paid.test', 'https://ok.test'], { fetchImpl, now: () => clock, resting: new Map() });
  await gone('eth_call', [{}, 'latest']); clock += 31_000; hits = []; await gone('eth_call', [{}, 'latest']); await gone('eth_call', [{}, 'latest']);
  assert.deepEqual(hits, ['ok.test', 'ok.test'], 'one that now asks for payment is left as long as a spent one');
});

await check('a node that was only busy is asked once more when nothing else answers', async () => {
  let hits = [], busy = 1;
  const fetchImpl = async (url, init) => {
    hits.push(new URL(url).hostname); const b = JSON.parse(init.body);
    if (url === 'https://spent.test') return new Response(JSON.stringify({ id: b.id, error: { code: -32001, message: 'usage limit reached' } }));
    if (busy-- > 0) return new Response('', { status: 429 });
    return new Response(JSON.stringify({ id: b.id, result: '0x6' }));
  };
  const req = makeNodeRequest(['https://busy.test', 'https://spent.test'], { fetchImpl });
  assert.equal(await req('eth_call', [{}, 'latest']), '0x6');
  assert.deepEqual(hits, ['busy.test', 'spent.test', 'busy.test']);
  hits = []; busy = 9;
  await assert.rejects(req('eth_call', [{}, 'latest']), /429/);
  assert.equal(hits.filter((h) => h === 'busy.test').length, 2, 'once more, not for ever');
});

// a stand-in node that takes lists: `say(call, host, list)` → { result } or { error } for one read
const lists = (say, seen = []) => Object.assign(async (url, init) => {
  const body = JSON.parse(init.body), list = Array.isArray(body) ? body : [body], host = new URL(url).hostname;
  seen.push([host, list.map((c) => c.params[0]?.data ?? c.method)]);
  const out = list.map((c) => ({ jsonrpc: '2.0', id: c.id, ...say(c, host, list) }));
  return new Response(JSON.stringify(Array.isArray(body) ? out : out[0]));
}, { seen });
const read = (k) => ['eth_call', [{ data: `0x${k}` }, 'latest']];
const asks = (req, n, batch = {}, from = 0) => Promise.allSettled(Array.from({ length: n }, (_, k) => req(...read(from + k), batch)));
const said = (rs) => rs.map((r) => (r.status === 'fulfilled' ? r.value : `! ${r.reason.message}`));
const hung = (init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true }));

await check('reads that came in together go to one node in one request, and each is judged by itself', async () => {
  const f = lists((c, host) => {
    if (c.params[0].data === '0x2') return { error: { code: 3, message: 'execution reverted', data: '0x08c379a0' } };
    if (c.params[0].data === '0x4' && host === 'a.test') return { error: { code: 429, message: 'too many requests' } };
    return { result: `${c.params[0].data}@${host[0]}` };
  });
  const req = makeNodeRequest(['https://a.test', 'https://b.test'], { fetchImpl: f });
  assert.deepEqual(said(await asks(req, 6)), ['0x0@a', '0x1@a', '! execution reverted', '0x3@a', '0x4@b', '0x5@a'], 'the revert is the answer, and only the read that was refused goes on');
  assert.deepEqual(f.seen, [['a.test', ['0x0', '0x1', '0x2', '0x3', '0x4', '0x5']], ['b.test', ['0x4']]]);
  f.seen.length = 0; for (let i = 0; i < 3; i++) await asks(req, 3);
  assert.deepEqual(f.seen.map((x) => x[0]), ['b.test', 'b.test', 'b.test'], 'the node that was too busy for one of them rests, though it answered the others');
});

await check('a long list is cut in even parts, a node gets twenty of it, and the next list starts at the next node', async () => {
  const f = lists(() => ({ result: '0x1' })), req = makeNodeRequest(['https://a.test', 'https://b.test', 'https://c.test'], { fetchImpl: f });
  await asks(req, 32);
  assert.deepEqual(f.seen.map(([h, x]) => [h[0], x.length]), [['a', 10], ['a', 10], ['b', 6], ['b', 6]]);
  f.seen.length = 0; await asks(req, 9);
  assert.deepEqual(f.seen.map(([h, x]) => [h[0], x.length]), [['c', 9]]);
});

await check('a node that takes fewer reads at a time says so, and is given what it takes from then on: nothing is lost on the way', async () => {
  const PLAN = ' requests are not allowed on free plan, to use this feature register paid account';
  const refusals = {
    3: (list) => new Response(JSON.stringify(list.map((c) => ({ id: c.id, error: { code: 31, message: `Batch of more than 3${PLAN}` } }))), { status: 400 }),
    5: () => new Response('{"code":8,"message":"JSON-RPC batch exceeds the maximum of 5 requests","details":[]}', { status: 429 }),
    7: () => new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Batch too large: maximum allowed is 7 requests per batch on your current plan"}}'),
    4: () => new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"batch must hold 1 to 4 requests"}}', { status: 400 }),
    1: () => new Response('{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Invalid Request"}}', { status: 400 }),
  };
  for (const [most, refusal] of Object.entries(refusals)) {
    const ok = lists((c) => ({ result: c.params[0].data })), sizes = [];
    const fetchImpl = async (url, init) => { const b = JSON.parse(init.body), n = Array.isArray(b) ? b.length : 1; sizes.push(n); return n > most ? refusal(b) : ok(url, init); };
    const req = makeNodeRequest(['https://few.test', 'https://other.test'], { fetchImpl: async (u, i) => (u === 'https://few.test' ? fetchImpl(u, i) : assert.fail('no other node is needed')) });
    const want = Array.from({ length: 10 }, (_, k) => `0x${k}`);
    assert.deepEqual(said(await asks(req, 10)), want);
    assert.ok(sizes[0] === 10 && sizes.slice(1).every((n) => n <= most), `${most}: ${sizes}`);
    sizes.length = 0; assert.deepEqual(said(await asks(req, 10)), want); assert.ok(sizes.every((n) => n <= most), `and it is not told twice: ${sizes}`);
  }
  const lone = []; const first = async (url, init) => { const b = JSON.parse(init.body); lone.push(Array.isArray(b) ? b.length : 1); const c = Array.isArray(b) ? b[0] : b; return new Response(JSON.stringify({ id: c.id, result: c.params[0].data })); };
  assert.deepEqual(said(await asks(makeNodeRequest(['https://one.test'], { fetchImpl: first }), 3)), ['0x0', '0x1', '0x2'], 'one answer to a list is not taken for each of them');
  assert.deepEqual(lone, [3, 1, 1, 1]);
  const words = lists(() => ({ error: { code: 3, message: 'execution reverted: batch of 2 is too large' } }));
  const req = makeNodeRequest(['https://a.test'], { fetchImpl: words }); await asks(req, 4); await asks(req, 4);
  assert.deepEqual(words.seen.map((x) => x[1].length), [4, 4], 'a contract that speaks of a batch does not change how the node is asked');
});

await check('an error for the whole list is the node\'s, whatever it says; answers may come in any order, and a missing one is asked elsewhere', async () => {
  const good = lists((c) => ({ result: c.params[0].data }));
  const revert = async (u, i) => (u.includes('bad') ? new Response('{"id":null,"error":{"code":3,"message":"execution reverted"}}') : good(u, i));
  assert.deepEqual(said(await asks(makeNodeRequest(['https://bad.test', 'https://ok.test'], { fetchImpl: revert }), 3)), ['0x0', '0x1', '0x2']);
  const only = async (u, i) => (Array.isArray(JSON.parse(i.body)) ? revert('bad') : new Response('', { status: 502 }));
  for (const r of await asks(makeNodeRequest(['https://bad.test'], { fetchImpl: only }), 3)) assert.ok(r.reason.code !== 3 && !/revert/i.test(r.reason.message), 'and it does not reach the page as the read\'s own');
  const shuffled = async (u, i) => { if (!u.includes('odd')) return good(u, i); const b = JSON.parse(i.body); return new Response(JSON.stringify(b.slice(1).reverse().map((c) => ({ id: c.id, result: c.params[0].data })))); };
  good.seen.length = 0;
  assert.deepEqual(said(await asks(makeNodeRequest(['https://odd.test', 'https://ok.test'], { fetchImpl: shuffled }), 4)), ['0x0', '0x1', '0x2', '0x3']);
  assert.deepEqual(good.seen, [['ok.test', ['0x0']]]);
});

await check('a read that stalls a node, or fails the whole list, does not fail the reads beside it: with other nodes to ask, and with one node only', async () => {
  for (const urls of [['https://a.test', 'https://b.test', 'https://c.test'], ['https://a.test', 'https://b.test'], ['https://only.test']]) for (const way of ['stalls', 'fails']) {
    const ok = lists((c) => ({ result: c.params[0].data })), sizes = [];
    const fetchImpl = (url, init) => { sizes.push([].concat(JSON.parse(init.body)).length); return init.body.includes('0x4"') ? (way === 'stalls' ? hung(init) : Promise.resolve(new Response('', { status: 500 }))) : ok(url, init); };
    const t = Date.now(), out = said(await asks(makeNodeRequest(urls, { fetchImpl, hedgeMs: 40, budgetMs: 600 }), 10));
    assert.deepEqual(out.filter((x) => !x.startsWith('!')), ['0x0', '0x1', '0x2', '0x3', '0x5', '0x6', '0x7', '0x8', '0x9'], `${urls.length} nodes, one read ${way}`);
    assert.ok(out[4].startsWith('!') && Date.now() - t < 1500, out[4]);
    assert.ok(sizes[0] === 10 && sizes.slice(1).every((n) => n <= 3), `${sizes}`);
    sizes.length = 0; assert.match(said(await asks(makeNodeRequest(urls, { fetchImpl, hedgeMs: 40, budgetMs: 300 }), 1, {}, 4))[0], /^!/);
    assert.deepEqual(sizes, urls.map(() => 1), 'by itself it is asked of each node once');
  }
});

await check('a public node is given together only what one request of a page held; our own, whatever is asked at the same moment; a log read and a bulky one go alone', async () => {
  const f = lists(() => ({ result: '0x1' })), sizes = () => f.seen.splice(0).map(([h, x]) => [h.split('.')[0], x.length]).sort();
  const pubs = makeNodeRequest(['https://a.test', 'https://b.test'], { fetchImpl: f }), ours = makeNodeRequest(['https://node.tacit.finance/eth', 'https://b.test'], { fetchImpl: f });
  await Promise.all([asks(pubs, 3, {}), asks(pubs, 2, {}, 10), pubs(...read(20))]);
  assert.deepEqual(sizes(), [['a', 1], ['a', 3], ['b', 2]], 'three requests of a page, three requests to nodes, each in its turn');
  await Promise.all([asks(ours, 3, {}), asks(ours, 2, {}, 10), ours(...read(20))]);
  assert.deepEqual(sizes(), [['node', 6]]);
  const one = {}; await Promise.all([asks(ours, 2, one), ours('eth_getLogs', [{ fromBlock: '0x1' }], one), ours('eth_call', [{ data: '0x' + 'ab'.repeat(2500) }, 'latest'], one)]);
  assert.deepEqual(sizes(), [['node', 1], ['node', 1], ['node', 2]]);
});

await check('our own node is waited for twice as long as a public one before the next is asked', async () => {
  const hosts = [], slow = async (url, init) => { hosts.push(new URL(url).hostname); await new Promise((r) => setTimeout(r, url.includes('b.test') ? 0 : 150)); return new Response(JSON.stringify({ id: JSON.parse(init.body).id, result: '0x1' })); };
  for (const [first, asked] of [['node.tacit.finance', ['node.tacit.finance']], ['a.test', ['a.test', 'b.test']]]) {
    hosts.length = 0; await makeNodeRequest([`https://${first}`, 'https://b.test'], { fetchImpl: slow, hedgeMs: 100 })('eth_call', [{}, 'latest']);
    assert.deepEqual(hosts, asked);
  }
});

await check('a request nobody waits for any more is dropped, and not before', async () => {
  const dropped = [], ok = lists((c) => ({ result: c.params[0].data }));
  const fetchImpl = (url, init) => {
    if (url === 'https://slow.test') { init.signal.addEventListener('abort', () => dropped.push(ok.seen.length)); return hung(init); }
    return ok(url, init);
  };
  const out = await asks(makeNodeRequest(['https://slow.test', 'https://ok.test'], { fetchImpl, hedgeMs: 30 }), 5);
  assert.deepEqual(said(out), ['0x0', '0x1', '0x2', '0x3', '0x4']);
  assert.deepEqual(dropped, [2], 'once, when the last of the five had its answer from the other node (in requests of three and two)');
  // the first node is late with its seven; the other answers the one it was asked alone and hangs on the rest (three and three): these are still waited for where they were first asked
  const late = async (url, init) => {
    const list = [].concat(JSON.parse(init.body)), out = list.map((c) => ({ id: c.id, result: `${c.params[0].data} of ${list.length}` }));
    if (url === 'https://other.test') return list.length > 1 ? hung(init) : new Response(JSON.stringify(out[0]));
    await Promise.race([new Promise((r) => setTimeout(r, 120)), hung(init)]);
    return new Response(JSON.stringify(list.length > 1 ? out : out[0]));
  };
  assert.deepEqual(said(await asks(makeNodeRequest(['https://late.test', 'https://other.test'], { fetchImpl: late, hedgeMs: 40 }), 7)), [0, 1, 2, 3, 4, 5].map((k) => `0x${k} of 7`).concat('0x6 of 1'));
});

await check('the voices of a node list share no operator', () => {
  const list = ['https://node.tacit.finance/k/x/eth', 'https://rpc.one.test', 'https://two.test', 'https://tacit-node-gw.onrender.com/eth', 'https://fast.one.test', 'https://three.test'];
  const by = [1, 2, 3].map((v) => voiceNodes(list, v));
  assert.deepEqual(by, [[list[0], list[3], list[5]], [list[1], list[4]], [list[2]]]);
  assert.deepEqual(voiceNodes(list.slice(0, 1), 2), [], 'and one with no node of its own has none');
});

// a gateway of its own, and a sealed fetch to it through a forwarder stand-in
const secret = newGatewayKey(), keys = gatewayKeys(secret), PUB = Buffer.from(keys.pub).toString('hex');
const nodeHits = [];
const gw = makeRpcGateway({
  secret, nodes: nodesOf('{"1":["https://eth.test"],"8453":["https://base.test"]}'), forwarders: ['198.51.100.7'],
  fetchImpl: async (url, init) => { const b = JSON.parse(init.body); nodeHits.push([url, b.method, JSON.stringify(b.params)]); return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: url.includes('base') ? '0xba5e' : '0x10' })); },
});
const viaForwarder = async (url, init) => {
  const bytes = Buffer.from(init.body);
  const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/sealed'; req.headers = { 'content-length': String(bytes.length), 'x-forwarded-for': '198.51.100.7' }; req.socket = { remoteAddress: '198.51.100.7' };
  return new Promise((resolve) => {
    const chunks = []; let status = 200;
    const res = { headersSent: false, setHeader() {}, writeHead(c) { status = c; }, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status })); } };
    gw.handler(req, res);
  });
};
const GW = 'https://rpc.test';
const sealed = (gateway = PUB) => makeSealedFetch({ keeper: GW, chainId: 'r', gateway, forwarders: ['https://f1.test'], fetchImpl: (u, i) => viaForwarder(u, i) });
const rpcCall = async (f, chain, body) => { const r = await f(`${GW}/${chain}/evm-pool/keeper/rpc`, { method: 'POST', body: JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };

await check('a wallet read goes through the sealed route to the public node of its chain', async () => {
  const f = await sealed();
  const r = await rpcCall(f, 1, { jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: ['0x' + 'aa'.repeat(20), 'latest'] });
  assert.deepEqual(r, { status: 200, body: { jsonrpc: '2.0', id: 1, result: '0x10' } });
  assert.equal((await rpcCall(f, 8453, { jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] })).body.result, '0xba5e', 'the other chain reads its own node');
  assert.deepEqual(nodeHits.map((h) => h[0]), ['https://eth.test', 'https://base.test']);
});

await check('a page\'s list goes to the nodes as a list, answered in the page\'s order with the page\'s ids, and the three groups ask nodes of their own', async () => {
  const f0 = lists((c) => (c.method === 'eth_blockNumber' ? { result: '0x10' } : c.params[0].data === '0x3' ? { error: { code: 3, message: 'execution reverted' } } : { result: c.params[0].data }));
  const g = makeRpcGateway({ secret, nodes: nodesOf('{"1":["https://node.tacit.finance/eth","https://b.test","https://c.test"]}'), fetchImpl: f0 });
  const via = (url, init) => new Promise((resolve) => { const bytes = Buffer.from(init.body), req = Readable.from([bytes]); req.method = 'POST'; req.url = '/sealed'; req.headers = { 'content-length': String(bytes.length) }; req.socket = { remoteAddress: '203.0.113.9' };
    const chunks = []; g.handler(req, { headersSent: false, setHeader() {}, writeHead() {}, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks))); } }); });
  const f = await makeSealedFetch({ keeper: GW, chainId: 'r', gateway: PUB, forwarders: ['https://f1.test'], fetchImpl: via });
  const body = [...Array.from({ length: 8 }, (_, k) => ({ jsonrpc: '2.0', id: 70 + k, method: 'eth_call', params: [{ data: `0x${k}` }, 'latest'] })), { jsonrpc: '2.0', id: 99, method: 'eth_blockNumber', params: [] }];
  const all = await Promise.all([1, 2, 3].map(async (n) => (await f(`${GW}/1/evm-pool/keeper/rpc?n=${n}`, { method: 'POST', body: JSON.stringify(body) })).json()));
  for (const out of all) { assert.deepEqual(out.map((x) => x.id), [70, 71, 72, 73, 74, 75, 76, 77, 99]); assert.deepEqual(out.map((x) => x.result ?? x.error.message), ['0x0', '0x1', '0x2', 'execution reverted', '0x4', '0x5', '0x6', '0x7', '0x10']); }
  assert.deepEqual(f0.seen.map(([h, x]) => [h, x.length]).sort(), [['b.test', 9], ['c.test', 9], ['node.tacit.finance', 9]]);
});

await check('a day of logs is carried here (the nodes are public), and a node that refuses a range does not end the read', async () => {
  const seenUrls = [];
  const g = makeRpcGateway({ secret, nodes: nodesOf('{"1":["https://narrow.test","https://wide.test"]}'), forwarders: ['198.51.100.7'],
    fetchImpl: async (url, init) => { seenUrls.push(url); const b = JSON.parse(init.body); if (b.method === 'eth_blockNumber') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: '0x100000' })); return url.includes('narrow') ? new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, error: { code: -32005, message: 'range too large' } })) : new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: [] })); } });
  const via = async (url, init) => { const bytes = Buffer.from(init.body); const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/sealed'; req.headers = { 'content-length': String(bytes.length) }; req.socket = { remoteAddress: '198.51.100.7' };
    return new Promise((resolve) => { const chunks = []; g.handler(req, { headersSent: false, setHeader() {}, writeHead() {}, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status: 200 })); } }); }); };
  const f = await makeSealedFetch({ keeper: GW, chainId: 'r', gateway: Buffer.from(gatewayKeys(secret).pub).toString('hex'), forwarders: ['https://f1.test'], fetchImpl: via });
  const head = 0x100000, hex = (x) => '0x' + x.toString(16);
  const day = await f(`${GW}/1/evm-pool/keeper/rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [{ address: '0x' + 'aa'.repeat(20), topics: [], fromBlock: hex(head - 7200), toBlock: 'latest' }] }) });
  assert.equal(day.status, 200); assert.deepEqual((await day.json()).result, [], 'the second node answered');
  assert.ok(seenUrls.includes('https://narrow.test') && seenUrls.includes('https://wide.test'));
  const wide = await f(`${GW}/1/evm-pool/keeper/rpc`, { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_getLogs', params: [{ fromBlock: hex(1), toBlock: 'latest' }] }) });
  assert.equal(wide.status, 403, 'but not the whole chain');
});

await check('health says how many node groups each chain has, and names none', async () => {
  const g = makeRpcGateway({ secret, nodes: nodesOf('{"1":["https://node.tacit.finance/k/SECRET/eth","https://tacit-node-gw.onrender.com/eth","https://b.test"],"8453":["https://a.test","https://b.test","https://c.test","https://d.test"]}') });
  const body = await new Promise((ok) => { g.handler({ url: '/health', method: 'GET', headers: {} }, { writeHead() {}, end: ok }); });
  assert.deepEqual(JSON.parse(body), { ok: true, nodes: { 1: 2, 8453: 3 } });
});

await check('only reads are carried, and only for a chain it has', async () => {
  const f = await sealed(); nodeHits.length = 0;
  assert.equal((await rpcCall(f, 1, { jsonrpc: '2.0', id: 1, method: 'eth_sendRawTransaction', params: ['0x00'] })).status, 403);
  assert.equal((await rpcCall(f, 999, { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })).status, 404, 'a chain it has no node for');
  assert.deepEqual(nodeHits, [], 'nothing reached a node');
});

await check('a bundler call goes to the fixed bundler of its chain, only its own methods, and no other host', async () => {
  const f = await sealed(); nodeHits.length = 0;
  const send = (name, chain, body) => f(`${GW}/${chain}/evm-pool/keeper/bundler-${name}`, { method: 'POST', body: JSON.stringify(body) });
  const r = await send('pimlico', 1, { jsonrpc: '2.0', id: 1, method: 'eth_sendUserOperation', params: [{ sender: '0x' + '11'.repeat(20) }, '0x' + '22'.repeat(20)] });
  assert.equal(r.status, 200);
  const c = await send('candide', 1, { jsonrpc: '2.0', id: 2, method: 'eth_getUserOperationReceipt', params: ['0x01'] });
  assert.equal(c.status, 200);
  assert.deepEqual(nodeHits.map((h) => h[0]), ['https://public.pimlico.io/v2/1/rpc', 'https://api.candide.dev/public/v3/1']);
  assert.equal((await send('pimlico', 1, { jsonrpc: '2.0', id: 3, method: 'eth_sendRawTransaction', params: ['0x00'] })).status, 403, 'not a bundler method');
  assert.equal((await send('pimlico', 999, { jsonrpc: '2.0', id: 4, method: 'eth_chainId', params: [] })).status, 404, 'a chain it has no node for');
  assert.equal((await f(`${GW}/1/evm-pool/keeper/bundler-evil`, { method: 'POST', body: '{}' })).status, 403, 'no other bundler name is carried');
  assert.equal(nodeHits.length, 2, 'only the two good calls went out');
});

await check('many callers behind one forwarder do not share one allowance: 25 envelopes of 32 calls (800 calls, over one caller\'s burst) all get through', async () => {
  const f = await sealed(); nodeHits.length = 0;
  const batch = Array.from({ length: 32 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'eth_getBalance', params: ['0x' + 'aa'.repeat(20), 'latest'] }));
  const statuses = [];
  for (let k = 0; k < 25; k++) statuses.push((await rpcCall(f, 1, batch)).status);
  assert.deepEqual([...new Set(statuses)], [200], `statuses: ${statuses.join(',')}`);
});

await check('a fixed pool\'s deposit history is served in pages through the route, read from the chain\'s logs, and only for a pool of the page', async () => {
  const POOL = '0x12D66f87A04A9E220743712cE6d9bB1B5616B8Fc', TOPIC = '0x' + (await import('../../dapp/vendor/tacit-deps.min.js')).bytesToHex((await import('../../dapp/vendor/tacit-deps.min.js')).keccak_256(new TextEncoder().encode('Deposit(bytes32,uint32,uint256)')));
  const h64 = (n) => n.toString(16).padStart(64, '0'), commit = (i) => '0x' + h64(BigInt(i + 1) * 7919n);
  const g = makeRpcGateway({ secret, nodes: nodesOf('{"1":["https://eth.test"]}'), forwarders: ['198.51.100.7'], historySeed: null, historyOpts: { confirmations: 0 },
    fetchImpl: async (url, init) => {
      const b = JSON.parse(init.body);
      if (b.method === 'eth_blockNumber') return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: '0x' + (9117100).toString(16) }));
      if (b.method === 'eth_getLogs') { const f = b.params[0], a = Number(BigInt(f.fromBlock)), z = Number(BigInt(f.toBlock)); const logs = [0, 1, 2, 3].map((i) => ({ i, block: 9116980 + 10 * i })).filter((x) => x.block >= a && x.block <= z && f.address.toLowerCase() === POOL.toLowerCase()).map((x) => ({ address: POOL.toLowerCase(), topics: [TOPIC, commit(x.i)], data: '0x' + h64(BigInt(x.i)) + h64(1n), blockNumber: '0x' + x.block.toString(16), logIndex: '0x0' })); return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: logs })); }
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: b.id, result: '0x1' }));
    } });
  const via = async (url, init) => { const bytes = Buffer.from(init.body); const req = Readable.from([bytes]); req.method = 'POST'; req.url = '/sealed'; req.headers = { 'content-length': String(bytes.length) }; req.socket = { remoteAddress: '198.51.100.7' };
    return new Promise((resolve) => { const chunks = []; g.handler(req, { headersSent: false, setHeader() {}, writeHead() {}, write(d) { chunks.push(Buffer.from(d)); }, end(d) { if (d) chunks.push(Buffer.from(d)); resolve(new Response(Buffer.concat(chunks), { status: 200 })); } }); }); };
  const f = await makeSealedFetch({ keeper: GW, chainId: 'r', gateway: Buffer.from(gatewayKeys(secret).pub).toString('hex'), forwarders: ['https://f1.test'], fetchImpl: via });
  const ask = (q) => f(`${GW}/1/evm-pool/keeper/history?${q}`);
  const r = await ask(`pool=${POOL}&from=1&n=2`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.total, 4); assert.equal(j.from, 1); assert.equal(j.n, 2);
  const leaves = Buffer.from(j.leaves, 'base64');
  assert.equal(leaves.length, 64); assert.equal('0x' + leaves.subarray(0, 32).toString('hex'), commit(1)); assert.equal('0x' + leaves.subarray(32).toString('hex'), commit(2));
  assert.equal((await ask(`pool=0x${'11'.repeat(20)}&from=0&n=2`)).status, 404, 'not a pool of the page');
  assert.equal((await ask(`pool=${POOL}&from=-1&n=2`)).status, 400, 'a bad range');
  assert.equal((await f(`${GW}/8453/evm-pool/keeper/history?pool=${POOL}&from=0&n=2`)).status, 404, 'a chain with no pools here');
  assert.equal((await f(`${GW}/1/evm-pool/keeper/history`, { method: 'POST', body: '{}' })).status, 403, 'only a read of the history is carried');
});

await check('a request sealed to the relay\'s key, or any other, is not opened here, and the gateway key is public', async () => {
  const other = gatewayKeys(newGatewayKey());
  const f = await sealed(Buffer.from(other.pub).toString('hex'));
  await assert.rejects(rpcCall(f, 1, { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }));
  const keyRes = await new Promise((resolve) => { const req = Readable.from([]); req.method = 'GET'; req.url = '/sealed/key'; req.headers = {}; req.socket = { remoteAddress: '203.0.113.5' }; const chunks = []; gw.handler(req, { headersSent: false, setHeader() {}, writeHead() {}, write(d) { chunks.push(d); }, end(d) { if (d) chunks.push(d); resolve(JSON.parse(Buffer.concat(chunks.map(Buffer.from)))); } }); });
  assert.equal(keyRes.key, PUB);
});

await check('the image\'s files start the gateway', async () => {
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const out = mkdtempSync(join(tmpdir(), 'rpc-gw-image-'));
  const files = ['dapp/package.json', 'dapp/sealed-request.js', 'dapp/relay-gateway-doc.js', 'dapp/fixed-pool-sync.js', 'dapp/vendor/tacit-deps.min.js', 'worker-relay/package.json', 'worker-relay/src/evm-pool-rpc-gateway.js',
    'worker-relay/src/lib/evm-pool-keeper-sealed.js', 'worker-relay/src/lib/evm-pool-keeper-rpc.js', 'worker-relay/src/lib/fixed-pool-history.js', 'worker-relay/src/lib/token-bucket.js', 'worker-relay/src/lib/safe-err.js', 'worker-relay/src/lib/safe-url.js'];
  const docker = (await import('node:fs')).readFileSync(join(root, 'worker-relay/Dockerfile.evm-pool-rpc-gateway'), 'utf8');
  for (const f of files) { mkdirSync(dirname(join(out, f)), { recursive: true }); copyFileSync(join(root, f), join(out, f)); assert.ok(docker.includes(f.split('/').pop()), `the Dockerfile copies ${f}`); }
  const m = await import(pathToFileURL(join(out, 'worker-relay/src/evm-pool-rpc-gateway.js')).href);
  assert.equal(typeof m.makeRpcGateway, 'function');
});

console.log(`\n${n} checks passed`);
