// tools/starfish-log-reader.mjs: how the terminal rebuild (tools/starfish-rebuild-state.mjs) reads Ethereum's block records from an endpoint that
// stalls, errors, rate limits or caps the range. A fake endpoint stands in for the provider; nothing here touches the network.
//   node --test tests/starfish-log-reader.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeReader } from '../tools/starfish-log-reader.mjs';

const word = (n) => '0x' + n.toString(16).padStart(64, '0');
const json = (status, obj) => ({ status, text: async () => JSON.stringify(obj) });
const page = (status) => ({ status, text: async () => '<!DOCTYPE html><html><body><h1>Error</h1></body></html>' });
// a call that is never answered: it ends when the reader's own timeout aborts it
// (AbortSignal.timeout does not keep the process alive, so a held timer stands in for the open connection a real call has)
const stall = (init) => new Promise((_, no) => { const hold = setInterval(() => {}, 1000); init.signal.addEventListener('abort', () => { clearInterval(hold); no(init.signal.reason); }); });
const logsOf = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => ({ blockNumber: '0x' + (from + i).toString(16), topics: ['0xaa', word(from + i)] }));
const fresh = (fetchImpl, over = {}) => makeReader({ url: 'https://endpoint.test', fetchImpl, sleep: async () => {}, timeoutMs: 15, ...over });
const bounds = (body) => { const f = body.params[0]; return [Number(BigInt(f.fromBlock)), Number(BigInt(f.toBlock))]; };
const gather = () => { const got = []; return { got, onLogs: (ls) => { for (const l of ls) got.push(Number(BigInt(l.blockNumber))); } }; };

test('a window the endpoint leaves unanswered twice is halved, and what was read is not read again', async () => {
  const asked = [], read = [];
  const reader = fresh(async (_u, init) => {
    const body = JSON.parse(init.body), [a, b] = bounds(body);
    asked.push([a, b]);
    if (b - a + 1 > 250) return stall(init);   // a stalling provider: it answers only small windows
    read.push([a, b]);
    return json(200, { jsonrpc: '2.0', id: body.id, result: logsOf(a, b) });
  });
  const { got, onLogs } = gather();
  await reader.scan('published', { address: '0xcore', topics: ['0xaa'], from: 1000, to: 1999, span: 1000, onLogs });
  assert.deepEqual(got.sort((x, y) => x - y), Array.from({ length: 1000 }, (_, i) => 1000 + i), 'every block\'s log arrived once');
  assert.equal(reader.stats.halved, 2, 'cut twice: 1,000 to 500 to 250');
  assert.equal(asked.length, 8, 'two unanswered calls for each of the two big windows, then four good ones');
  const dup = read.some(([a, b], i) => read.some(([c, d], j) => i !== j && a <= d && c <= b));
  assert.equal(dup, false, 'no window that was read came back for a second time');
  // the smaller window is kept for the next scan with the same key
  const before = asked.length;
  await reader.scan('published', { address: '0xcore', topics: ['0xaa'], from: 2000, to: 2499, span: 1000, onLogs: () => {} });
  assert.equal(asked.length - before, 2, 'the next 500 blocks are asked in two windows of 250, with no stalled call first');
});

test('a server error, a dropped connection and a timeout are asked again, up to four times, and then said plainly', async () => {
  let n = 0;
  const flaky = fresh(async (_u, init) => {
    n++;
    if (n === 1) return json(503, { error: { message: 'busy' } });
    if (n === 2) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    if (n === 3) return stall(init);
    return json(200, { jsonrpc: '2.0', id: 1, result: '0x10' });
  });
  assert.equal(await flaky.rpc('eth_blockNumber', []), '0x10');
  assert.equal(flaky.stats.retries, 3);
  assert.equal(n, 4);

  let m = 0;
  const down = fresh(async () => { m++; return page(525); });
  await assert.rejects(down.rpc('eth_blockNumber', []), (e) => /HTTP 525/.test(e.message) && /5 tries/.test(e.message) && !/</.test(e.message));
  assert.equal(m, 5, 'one try and four more');

  let k = 0;
  const silent = fresh(async (_u, init) => { k++; return stall(init); });
  await assert.rejects(silent.rpc('eth_blockNumber', []), /no answer in 0\.015 s, 5 tries/);
  assert.equal(k, 5);
});

test('a rate limit is waited out and the same window asked again, never cut', async () => {
  let n = 0; const ranges = [];
  const reader = fresh(async (_u, init) => {
    const body = JSON.parse(init.body); n++; ranges.push(bounds(body).join('-'));
    if (n <= 2) return json(200, { jsonrpc: '2.0', id: body.id, error: { code: -32005, message: 'rate limit exceeded; retry in 1s' } });
    if (n === 3) return json(429, {});
    const [a, b] = bounds(body);
    return json(200, { jsonrpc: '2.0', id: body.id, result: logsOf(a, b) });
  });
  const { got, onLogs } = gather();
  await reader.scan('landed', { address: '0xcore', topics: ['0xbb'], from: 100, to: 199, span: 100, onLogs });
  assert.equal(got.length, 100);
  assert.equal(reader.stats.waits, 3);
  assert.equal(reader.stats.halved, 0, '"rate limit exceeded" holds the word "exceeded" and is still not a size refusal');
  assert.deepEqual([...new Set(ranges)], ['100-199'], 'the same window each time');

  let c = 0;
  const never = fresh(async (_u) => { c++; return json(200, { jsonrpc: '2.0', id: 1, error: { message: 'rate limit exceeded; retry in 1s' } }); });
  await assert.rejects(never.scan('x', { address: '0xcore', topics: ['0xbb'], from: 1, to: 100, span: 100, onLogs: () => {} }), /rate limit/);
  assert.equal(c, 21, 'twenty waits, then it stops with the endpoint\'s words');
  assert.equal(never.stats.halved, 0);
});

test('the page\'s request shape on a provider that caps the block range: the range is cut to the cap, once, for every list of heights after', async () => {
  const asked = [];
  const reader = fresh(async (_u, init) => {
    const body = JSON.parse(init.body), [a, b] = bounds(body); asked.push(b - a + 1);
    if (b - a + 1 > 10_000) return json(200, { jsonrpc: '2.0', id: body.id, error: { code: -32602, message: `range ${b - a + 1} exceeds limit of 10000` } });
    return json(200, { jsonrpc: '2.0', id: body.id, result: logsOf(a, b).filter((_, i) => i % 1000 === 0) });
  });
  const { got, onLogs } = gather();
  const heights = { address: '0xcore', topics: ['0xaa', [word(1), word(2)]], from: 26_645_808, to: 26_645_808 + 43_538, span: Infinity, onLogs };
  await reader.scan('heights', heights);
  assert.equal(asked[0], 43_539, 'the first call is the page\'s own: the whole range');
  assert.deepEqual(asked.slice(1), [10_000, 10_000, 10_000, 10_000, 3_539], 'then windows of the cap the endpoint named');
  assert.equal(got.length, 44, 'every window\'s logs arrived');
  assert.equal(reader.stats.halved, 1);
  const before = asked.length;
  await reader.scan('heights', { ...heights, onLogs: () => {} });
  assert.deepEqual(asked.slice(before), [10_000, 10_000, 10_000, 10_000, 3_539], 'the next list of heights starts at the cap: no refused call');
});

test('a result-size refusal halves the window until it fits, a single block is final, and an archive refusal is not asked again', async () => {
  const asked = [];
  const sized = fresh(async (_u, init) => {
    const body = JSON.parse(init.body), [a, b] = bounds(body); asked.push([a, b]);
    if (b - a + 1 > 300) return json(200, { jsonrpc: '2.0', id: body.id, error: { message: 'query returned more than 10000 results' } });
    return json(200, { jsonrpc: '2.0', id: body.id, result: logsOf(a, b) });
  });
  const { got, onLogs } = gather();
  await sized.scan('p', { address: '0xcore', topics: ['0xaa'], from: 0, to: 999, span: 1000, onLogs });
  assert.equal(got.length, 1000);
  assert.deepEqual(asked.slice(0, 3).map(([a, b]) => b - a + 1), [1000, 500, 250], 'halved until a window fits');

  let one = 0;
  const tiny = fresh(async (_u, init) => { one++; return json(200, { jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { message: 'query returned more than 10000 results' } }); });
  await assert.rejects(tiny.scan('p', { address: '0xcore', topics: ['0xaa'], from: 5, to: 5, span: 1000, onLogs: () => {} }), /more than 10000/);
  assert.equal(one, 1, 'one block cannot be cut: it stops at once');

  let arch = 0;
  const gated = fresh(async (_u, init) => { arch++; return json(200, { jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { message: 'Archive requests require a personal token. Get one at: https://example.test' } }); });
  await assert.rejects(gated.scan('p', { address: '0xcore', topics: ['0xaa'], from: 0, to: 999, span: 1000, onLogs: () => {} }), /Archive requests require a personal token/);
  assert.equal(arch, 1, 'a refusal that is not about size or rate is final and is not retried');
});
