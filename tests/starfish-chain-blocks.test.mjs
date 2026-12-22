// The one-file Starfish wallet reads blocks from the landing contract's own `Published` logs instead of the leader node. This holds the decoder to a
// real log of the beta contract and to the block the leader node serves for the same height, and to refusing logs that are cut short or lie about their lengths.
//   node --test tests/starfish-chain-blocks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blockFromLog, makeVerifiedChain, PUBLISHED_TOPIC, HEIGHT_SELECTOR, NOTE_ROOT_SELECTOR } from '../build/tacit-v2-dapp/src/chain-blocks.js';

const fx = JSON.parse(readFileSync(new URL('./fixtures/starfish-published-log.json', import.meta.url)));
const lower = (x) => JSON.parse(JSON.stringify(x).toLowerCase());

test('a real Published log decodes to exactly the block the leader node serves', () => {
  const mine = blockFromLog(fx.log), theirs = fx.leader;
  for (const k of ['height', 'noteRoot', 'leaves', 'memos', 'nullifiers', 'deposits']) assert.deepEqual(lower(mine[k]), lower(theirs[k]), k);
  assert.equal(mine.memos[0].length, 2 + 1152 * 2, 'a memo is 1,152 bytes');
  assert.equal(mine.deposits[0].length, 2 + 128 * 2, 'a deposit record is 128 bytes');
});

test('the topic and the height() selector are the ones of the contract', async () => {
  const { keccak_256 } = await import('@noble/hashes/sha3');
  const sig = (s) => Buffer.from(keccak_256(new TextEncoder().encode(s))).toString('hex');
  assert.equal(HEIGHT_SELECTOR, '0x' + sig('height()').slice(0, 8));
  assert.equal(fx.log.topics[0], PUBLISHED_TOPIC);
});

test('a log cut short, or one that names a length past its end, is refused', () => {
  const half = 2 + Math.floor((fx.log.data.length - 2) / 4) * 2, cut = { ...fx.log, data: fx.log.data.slice(0, half) };
  assert.throws(() => blockFromLog(cut), /shorter than it says|malformed|not whole/);
  assert.throws(() => blockFromLog({ ...fx.log, data: '0x' + '00'.repeat(63) }), /shorter|out of range|malformed/);
  assert.throws(() => blockFromLog({ ...fx.log, data: '0xzz' }), /malformed hexadecimal/);
  // memos that are not whole 1,152-byte records
  const data = fx.log.data.replace(/^0x/, '');
  const lists = parseInt(data.slice(64, 128), 16) * 2, memosAt = lists + parseInt(data.slice(lists + 64, lists + 128), 16) * 2;
  const bad = data.slice(0, memosAt + 62) + '01' + data.slice(memosAt + 64);   // the memos' length, plus one
  assert.throws(() => blockFromLog({ ...fx.log, data: '0x' + bad }), /shorter than it says|not whole/);
});

test('the block source takes a block only when two endpoints serve the same log, and serves heights in order', async () => {
  const bn = Number(BigInt(fx.log.blockNumber)), head = bn + 10;
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const pv = (() => { const d = Buffer.from(fx.log.data.slice(2), 'hex'), off = Number(BigInt('0x' + d.subarray(0, 32).toString('hex'))); return d.subarray(off + 32); })();
  const node = (logs) => async (_u, init) => {
    const one = ({ id, method, params }) => {
      if (method === 'eth_chainId') return { id, result: '0x1' };
      if (method === 'eth_blockNumber') return { id, result: '0x' + head.toString(16) };
      if (method === 'eth_getLogs') { const a = Number(BigInt(params[0].fromBlock)), b = Number(BigInt(params[0].toBlock)); return { id, result: logs.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b) }; }
      if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? word(1) : sel === NOTE_ROOT_SELECTOR ? '0x' + pv.subarray(96, 128).toString('hex') : '0x' + pv.subarray(32, 64).toString('hex') }; }
      return { id, error: { message: 'unexpected' } };
    };
    const body = JSON.parse(init.body), out = Array.isArray(body) ? body.map(one) : one(body);
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
  const forged = { ...fx.log, data: fx.log.data.slice(0, -2) + (fx.log.data.endsWith('00') ? '01' : '00') };
  const make = (map) => makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i) });
  const good = make({ a: node([fx.log]), b: node([fx.log]) });
  await good.refresh();
  assert.equal(good.height(), 1);
  assert.equal(good.page(1, 100).length, 1);
  assert.equal(good.status().error, null);
  assert.equal(good.logsFor([1, 5]).length, 1);
  const split = make({ a: node([forged]), b: node([fx.log]) });
  await split.refresh();
  assert.equal(split.height(), 0, 'two endpoints that disagree give no block');
  assert.match(split.status().error, /disagree/);
  const alone = make({ a: node([fx.log]) });
  await alone.refresh();
  assert.equal(alone.height(), 0, 'one endpoint alone gives no block');
  assert.match(alone.status().error, /fewer than two/);
});

test('blocks kept from an earlier visit are served without asking a second endpoint again, and a kept log the chain no longer has is replaced', async () => {
  const bn = Number(BigInt(fx.log.blockNumber)), head = bn + 10;
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const pv = (() => { const d = Buffer.from(fx.log.data.slice(2), 'hex'), off = Number(BigInt('0x' + d.subarray(0, 32).toString('hex'))); return d.subarray(off + 32); })();
  const asked = { one: 0, range: 0 };
  const node = (logs) => async (_u, init) => {
    const one = ({ id, method, params }) => {
      if (method === 'eth_chainId') return { id, result: '0x1' };
      if (method === 'eth_blockNumber') return { id, result: '0x' + head.toString(16) };
      if (method === 'eth_getLogs') {
        if (params[0].topics?.[1]) asked.one++; else asked.range++;
        const a = Number(BigInt(params[0].fromBlock)), b = Number(BigInt(params[0].toBlock));
        return { id, result: logs.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b) };
      }
      if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? word(1) : sel === NOTE_ROOT_SELECTOR ? '0x' + pv.subarray(96, 128).toString('hex') : '0x' + pv.subarray(32, 64).toString('hex') }; }
      return { id, error: { message: 'unexpected' } };
    };
    const body = JSON.parse(init.body), out = Array.isArray(body) ? body.map(one) : one(body);
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
  const memory = () => { const m = new Map(); return { m, load: async () => [...m.keys()].sort((x, y) => x - y).map((k) => m.get(k)), put: async (e) => { for (const [h, l] of e) m.set(h, l); }, dropFrom: async (h) => { for (const k of [...m.keys()]) if (k >= h) m.delete(k); }, clear: async () => m.clear() }; };
  const make = (store) => makeVerifiedChain({ urls: () => ['a', 'b'], landing: fx.log.address, store, born: bn - 100, fetchImpl: (u, i) => node([fx.log])(u, i) });
  const store = memory();
  const first = make(store);
  await first.refresh();
  await new Promise((ok) => setTimeout(ok, 0));
  assert.equal(first.height(), 1);
  assert.equal(store.m.size, 1, 'the checked block is kept');
  const before = asked.one;
  const again = make(store);
  await again.refresh();
  assert.equal(again.height(), 1);
  assert.equal(again.status().error, null);
  assert.equal(again.kept(), 1);
  assert.equal(asked.one, before, 'a kept block is not asked of a second endpoint again');
  // a kept log that differs from what Ethereum now holds at that height is dropped and read again
  const forged = { ...fx.log, data: fx.log.data.slice(0, -2) + (fx.log.data.endsWith('00') ? '01' : '00') };
  const bad = memory(); bad.m.set(1, forged);
  const third = make(bad);
  await third.refresh(); await third.refresh();
  await new Promise((ok) => setTimeout(ok, 0));
  assert.equal(third.height(), 1);
  assert.equal(third.logsFor([1])[0].data, fx.log.data, 'the chain\'s own log replaces the kept one');
  assert.equal(bad.m.get(1).data, fx.log.data);
  // a kept run with a gap is taken only up to the gap
  const gap = memory(); gap.m.set(2, { ...fx.log, topics: [fx.log.topics[0], word(2), ...fx.log.topics.slice(2)] });
  const fourth = make(gap);
  await fourth.refresh();
  assert.equal(fourth.kept(), 0, 'a run that does not start at 1 is not taken');
  assert.equal(fourth.height(), 1);
  assert.ok(!gap.m.has(2) || gap.m.get(2).topics[1] !== word(2), 'and it is dropped');
});

// One fake Ethereum endpoint: `logs` it serves, its head, whether it leaves logs out of range reads, and what it says the contract holds.
function fakeNode({ logs, head, omitRange = false, height = 1, root = null, stateWord = null }) {
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const pv = (() => { const d = Buffer.from(fx.log.data.slice(2), 'hex'), off = Number(BigInt('0x' + d.subarray(0, 32).toString('hex'))); return d.subarray(off + 32); })();
  return async (_u, init) => {
    const one = ({ id, method, params }) => {
      if (method === 'eth_chainId') return { id, result: '0x1' };
      if (method === 'eth_blockNumber') return { id, result: '0x' + head.toString(16) };
      if (method === 'eth_getLogs') {
        if (omitRange && !params[0].topics?.[1]) return { id, result: [] };
        const a = Number(BigInt(params[0].fromBlock)), b = Number(BigInt(params[0].toBlock));
        return { id, result: logs.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b) };
      }
      if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? word(height) : sel === NOTE_ROOT_SELECTOR ? (root || '0x' + pv.subarray(96, 128).toString('hex')) : (stateWord || '0x' + pv.subarray(32, 64).toString('hex')) }; }
      return { id, error: { message: 'unexpected' } };
    };
    const body = JSON.parse(init.body), out = Array.isArray(body) ? body.map(one) : one(body);
    return { ok: true, status: 200, text: async () => JSON.stringify(out) };
  };
}
const bnOf = () => Number(BigInt(fx.log.blockNumber));
const forgedLog = () => ({ ...fx.log, data: fx.log.data.slice(0, -2) + (fx.log.data.endsWith('00') ? '01' : '00') });
const chainOver = (map, opts = {}) => makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, born: bnOf() - 100, hedgeMs: 50, fetchImpl: (u, i) => map[u](u, i), ...opts });

test('an endpoint that leaves a log out of its range reads does not hold the chain up', async () => {
  const head = bnOf() + 10;
  const ch = chainOver({ 'https://a.test': fakeNode({ logs: [fx.log], head, omitRange: true }), 'https://b.test': fakeNode({ logs: [fx.log], head }), 'https://c.test': fakeNode({ logs: [fx.log], head }) });
  await ch.refresh();
  assert.equal(ch.height(), 1, ch.status().error);
  assert.equal(ch.status().error, null);
});

test('two endpoints that claim a head far ahead, or serve a forged log, cannot outvote the page\'s own', async () => {
  const head = bnOf() + 10, liar = { logs: [forgedLog()], head: head + 5000 };
  const ch = chainOver({ 'https://a.test': fakeNode({ logs: [fx.log], head }), 'https://b.test': fakeNode({ logs: [fx.log], head }), 'https://x.test': fakeNode(liar), 'https://y.test': fakeNode(liar) },
    { trusted: () => new Set(['https://a.test', 'https://b.test']) });
  await ch.refresh();
  assert.equal(ch.height(), 1, ch.status().error);
  assert.deepEqual(ch.status().ahead.sort(), ['x.test', 'y.test']);
  const near = { logs: [forgedLog()], head };
  const ch2 = chainOver({ 'https://a.test': fakeNode({ logs: [fx.log], head }), 'https://b.test': fakeNode({ logs: [fx.log], head }), 'https://c.test': fakeNode({ logs: [fx.log], head }), 'https://x.test': fakeNode(near), 'https://y.test': fakeNode(near) },
    { trusted: () => new Set(['https://a.test', 'https://b.test', 'https://c.test']) });
  await ch2.refresh();
  assert.equal(ch2.height(), 1, ch2.status().error);
  assert.equal(ch2.logsFor([1])[0].data, fx.log.data);
});

test('endpoints from the registry alone cannot make a block verified', async () => {
  const head = bnOf() + 10;
  const ch = chainOver({ 'https://x.test': fakeNode({ logs: [fx.log], head }), 'https://y.test': fakeNode({ logs: [fx.log], head }) }, { trusted: () => new Set(['https://mine.test']) });
  await ch.refresh();
  assert.equal(ch.height(), 0);
  assert.match(ch.status().error, /from your list or the page's own/);
});

test('one host counts once: two paths on one server are not two witnesses', async () => {
  const head = bnOf() + 10, n = fakeNode({ logs: [fx.log], head });
  const ch = chainOver({ 'https://a.test/one': n, 'https://a.test/two': n });
  await ch.refresh();
  assert.equal(ch.height(), 0);
  assert.match(ch.status().error, /fewer than two/);
});

test('a log that changes at one endpoint only is not a reorg', async () => {
  const head = bnOf() + 10, reorgs = [];
  const map = { 'https://a.test': fakeNode({ logs: [fx.log], head }), 'https://b.test': fakeNode({ logs: [fx.log], head }), 'https://c.test': fakeNode({ logs: [fx.log], head }) };
  const ch = chainOver(map, { onReorg: (h) => reorgs.push(h) });
  await ch.refresh();
  assert.equal(ch.height(), 1);
  map['https://a.test'] = fakeNode({ logs: [forgedLog()], head });
  await ch.refresh(); await ch.refresh();
  assert.deepEqual(reorgs, [], 'one endpoint alone does not move the chain');
  assert.equal(ch.height(), 1);
  assert.equal(ch.logsFor([1])[0].data, fx.log.data);
});

test('blocks whose tip does not carry the contract\'s note root are not served', async () => {
  const head = bnOf() + 10, root = '0x' + '11'.repeat(32);
  const ch = chainOver({ 'https://a.test': fakeNode({ logs: [fx.log], head, root }), 'https://b.test': fakeNode({ logs: [fx.log], head, root }) });
  await ch.refresh();
  assert.equal(ch.height(), 0, 'nothing is handed out');
  assert.equal(ch.has(1), false);
  assert.match(ch.status().error, /note root differs/);
});

test('with every endpoint one the user typed, one endpoint is enough', async () => {
  const head = bnOf() + 10;
  const ch = chainOver({ 'https://mine.test': fakeNode({ logs: [fx.log], head }) }, { solo: () => true });
  await ch.refresh();
  assert.equal(ch.height(), 1, ch.status().error);
  assert.equal(ch.status().quorum, 1);
});
