// How many eth_getLogs calls each page makes to read the beta's `Published` events at the beta's height of 359 blocks (43,637 Ethereum blocks since the
// first), counted with stub endpoints standing in for Ethereum. The one-file page runs its own reader (build/tacit-v2-dapp/src/chain-blocks.js, the code the
// page runs) and the main site runs its own loop (dapp/starfish/wallet/page.js `getLogs`, whose shape tests/starfish-getlogs-failover.test.mjs pins), both
// under the wallet's `replayFromEthereum`, which asks for 100 blocks at a time. The numbers are the ones the docs quote.
//   node --test tests/starfish-page-log-calls.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeVerifiedChain, HEIGHT_SELECTOR, NOTE_ROOT_SELECTOR, STATE_SELECTOR } from '../build/tacit-v2-dapp/src/chain-blocks.js';
import { replayFromEthereum } from '../dapp/starfish/wallet/exodus-local.js';
import { jsonRpc, forgetRests } from '../dapp/json-rpc.js';
import { readFixture, publishedLog, unhex } from './helpers/exodus-fixture-logs.mjs';

const fx = readFixture('tacit-blocks-v2-exodus.json');
const BORN = 26_645_808, HEAD = 26_689_446, HEIGHT = 359, PINNED = HEAD - 2;   // the page reads up to two blocks below the head
const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const tipRoot = '0x' + Buffer.from(unhex(fx.blocks[0].publicValues).subarray(96, 128)).toString('hex');
// 359 Published logs spread over the 43,637 Ethereum blocks (each one is the fixture's first block under its own height: the readers do not chain them)
const logs = Array.from({ length: HEIGHT }, (_, i) => ({ ...publishedLog(fx, fx.blocks[0], i + 1), blockNumber: '0x' + (BORN + Math.floor(i * (PINNED - BORN) / HEIGHT)).toString(16), transactionHash: '0x' + word(i + 1) }));

// the stub endpoints: every call is answered at once, and counted (an HTTP request, and the calls inside it)
const make = () => {
  const seen = [];
  const answer = ({ id, method, params }) => {
    if (method === 'eth_chainId') return { id, result: '0x1' };
    if (method === 'eth_blockNumber') return { id, result: '0x' + HEAD.toString(16) };
    if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? '0x' + word(HEIGHT) : sel === NOTE_ROOT_SELECTOR ? tipRoot : fx.state }; }
    if (method === 'eth_getLogs') {
      const f = params[0], a = Number(BigInt(f.fromBlock)), b = f.toBlock === 'latest' ? HEAD : Number(BigInt(f.toBlock)), only = f.topics?.[1];
      const want = only == null ? null : new Set((Array.isArray(only) ? only : [only]).map((t) => Number(BigInt(t))));
      return { id, result: logs.filter((l) => { const n = Number(BigInt(l.blockNumber)); return n >= a && n <= b && (!want || want.has(Number(BigInt(l.topics[1])))); }) };
    }
    return { id, error: { message: `unexpected ${method}` } };
  };
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body), calls = Array.isArray(body) ? body : [body];
    seen.push({ url, batch: Array.isArray(body), methods: calls.map((c) => c.method) });
    const out = Array.isArray(body) ? body.map(answer) : answer(body), text = JSON.stringify(out);
    return { ok: true, status: 200, text: async () => text, json: async () => JSON.parse(text) };
  };
  // eth_getLogs: HTTP requests carrying any, the calls inside them, and how many of those requests were batches of single blocks
  const getLogs = () => {
    const reqs = seen.filter((s) => s.methods.includes('eth_getLogs'));
    return { requests: reqs.length, calls: reqs.reduce((n, s) => n + s.methods.filter((m) => m === 'eth_getLogs').length, 0), batches: reqs.filter((s) => s.batch).length };
  };
  return { fetchImpl, getLogs };
};
// the stand-in for the wallet's replay: the reads are what is counted, so a block is only noted
const noting = () => ({ height: 0, apply(b) { this.height = b.height; } });

// what the one-file page's getLogs does for a list of Published heights (build/tacit-v2-dapp/src/entry.js): from the checked chain, never from one endpoint alone
const pageLogs = (reader) => async (filter) => {
  const wanted = filter.topics[1].map((t) => Number(BigInt(t)));
  if (wanted.some((h) => !reader.has(h))) await reader.refresh();
  const missing = wanted.filter((h) => !reader.has(h));
  if (missing.length) throw new Error(`Block ${missing[0]} is not checked yet (${reader.status().error || 'still syncing'}).`);
  return reader.logsFor(wanted);
};

// with two endpoints needed, each block is asked once more from the endpoint that did not give it: 359 calls, sent 20 to a request. Which endpoint gave which
// window depends on how fast each answered, so the requests come to 18 or 19 (17 full ones and one or two part ones), never fewer than 18
for (const [what, solo, batches, calls] of [
  ['the default list (one endpoint is enough)', true, [0], 5],
  ['your own endpoints, two of which must give every block alike', false, [18, 19], 5 + HEIGHT],
]) {
  test(`one-file page, ${what}: 359 blocks are read with ${calls} eth_getLogs calls (5 windows of 9,500 Ethereum blocks${batches[0] ? ', then each block once more from a second endpoint, in 18 or 19 batches of up to 20' : ''})`, async (t) => {
    const w = make();
    const reader = makeVerifiedChain({ urls: () => ['https://a.test', 'https://b.test'], landing: fx.lander, born: BORN, solo: () => solo, fetchImpl: w.fetchImpl });
    const rp = await replayFromEthereum({ landing: fx.lander, chainId: 1, height: HEIGHT, getLogs: pageLogs(reader), fromBlock: '0x' + BORN.toString(16), replay: noting() });
    assert.equal(rp.height, HEIGHT);
    assert.equal(reader.height(), HEIGHT, 'every block was taken');
    const got = w.getLogs();
    t.diagnostic(`one-file page, ${what}: ${got.requests} eth_getLogs requests, ${got.calls} calls in them, ${got.batches} of the requests are batches`);
    assert.equal(got.calls, calls);
    assert.ok(batches.includes(got.batches), `${got.batches} batches`);
    assert.equal(got.requests, 5 + got.batches);
  });
}

test('main site: 359 blocks are read with 20 eth_getLogs calls (4 reads of 100 blocks, each in 5 windows of 9,500 Ethereum blocks)', async (t) => {
  forgetRests();
  const w = make(), node = jsonRpc(['https://tacit-node-gw.onrender.com/eth', 'https://rpc.mevblocker.io'], w.fetchImpl, { timeoutMs: 8_000 });
  // dapp/starfish/wallet/page.js getLogs, call for call
  const getLogs = async (filter) => {
    const born = BigInt(BORN), given = BigInt(filter.fromBlock && /^0x/.test(filter.fromBlock) ? filter.fromBlock : 0), head = BigInt(await node('eth_blockNumber', [])), asks = [];
    for (let a = given > born ? given : born; a <= head; a += 9500n) asks.push(node('eth_getLogs', [{ ...filter, fromBlock: '0x' + a.toString(16), toBlock: a + 9499n < head ? '0x' + (a + 9499n).toString(16) : 'latest' }]));
    return (await Promise.all(asks)).flat();
  };
  const rp = await replayFromEthereum({ landing: fx.lander, chainId: 1, height: HEIGHT, getLogs, fromBlock: '0x' + BORN.toString(16), replay: noting() });
  assert.equal(rp.height, HEIGHT);
  const got = w.getLogs();
  t.diagnostic(`main site: ${got.requests} eth_getLogs requests, ${got.calls} calls in them`);
  assert.equal(got.calls, 20);
  assert.equal(got.batches, 0);
});
