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

// The decoder cuts a block's parts out of the log's hexadecimal text. It is held here to the decoder it replaced, which turned the text into bytes and the
// bytes back into text: on the real log, and on thousands of damaged copies of it, each either gives the same block or is refused by both.
{
  const WORD = 32;
  const unhex = (h) => { const s = String(h).replace(/^0x/, ''); if (s.length % 2 || /[^0-9a-f]/i.test(s)) throw new Error('malformed hexadecimal data'); const out = new Uint8Array(s.length / 2); for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16); return out; };
  const hex = (u) => '0x' + Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
  const num = (u, at) => { let v = 0n; for (let i = 0; i < WORD; i++) v = (v << 8n) | BigInt(u[at + i]); if (v > 0xffffffffn) throw new Error('an offset in a Published log is out of range'); return Number(v); };
  const inside = (d, at, len) => { if (at < 0 || len < 0 || at + len > d.length) throw new Error('a Published log is shorter than it says'); };
  const bytesAt = (d, at) => { inside(d, at, WORD); const n = num(d, at); inside(d, at + WORD, n); return d.subarray(at + WORD, at + WORD + n); };
  const wordsAt = (d, at) => { inside(d, at, WORD); const n = num(d, at); inside(d, at + WORD, n * WORD); return d.subarray(at + WORD, at + WORD + n * WORD); };
  const split = (u, size, what) => { if (u.length % size) throw new Error(`a Published log has ${what} that are not whole`); const out = []; for (let i = 0; i < u.length; i += size) out.push(hex(u.subarray(i, i + size))); return out; };
  const before = (log) => {
    const d = unhex(log.data), height = Number(BigInt(log.topics[1])), pv = bytesAt(d, num(d, 0));
    if (pv.length < WORD * 17) throw new Error('A Published log with malformed public values.');
    const lists = num(d, WORD), member = (i) => num(d, lists + WORD * i) + lists;
    const leaves = bytesAt(d, member(0)), memos = bytesAt(d, member(1)), nullifiers = wordsAt(d, member(2)), deposits = bytesAt(d, member(4));
    return { height, noteRoot: hex(pv.subarray(WORD * 3, WORD * 4)), leaves: split(leaves, 32, 'leaves'), memos: split(memos, 1152, 'memos'), nullifiers: split(nullifiers, WORD, 'nullifiers'), deposits: split(deposits, 128, 'deposits') };
  };
  const answer = (f, log) => { try { return { block: f(log) }; } catch (e) { return { refused: true, why: String(e?.message) }; } };
  const same = (log, what) => {
    const was = answer(before, log), is = answer(blockFromLog, log);
    assert.equal(!!is.refused, !!was.refused, `${what}: ${was.refused ? `refused before (${was.why}), taken now` : `taken before, refused now (${is.why})`}`);
    if (!is.refused) assert.deepEqual(is.block, was.block, what);
    return is;
  };
  // a small repeatable source of numbers, so a failure names a case that can be made again
  const rng = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
  test('the decoder gives what the one it replaced gave: the real log, in either case of letters, with or without its 0x', () => {
    const data = fx.log.data.replace(/^0x/, '');
    for (const [what, d] of [['as served', fx.log.data], ['upper case', '0x' + data.toUpperCase()], ['no 0x', data], ['mixed case', '0x' + data.replace(/[a-f]/g, (c, i) => (i % 3 ? c : c.toUpperCase()))]]) {
      const got = same({ ...fx.log, data: d }, what);
      assert.ok(!got.refused, what);
      assert.deepEqual(got.block, blockFromLog(fx.log), `${what}: the same block, in lower case`);
    }
    assert.ok(same({ ...fx.log, data: '0X' + data }, 'a capital X').refused);
    for (const d of ['', '0x', '0x0', '0xzz', null, undefined, 12, '0x' + '00'.repeat(31), '0x' + '00'.repeat(64), '0x' + 'ff'.repeat(64), data.slice(0, 63), ' ' + data, data + '\n']) assert.ok(same({ ...fx.log, data: d }, `data ${String(d).slice(0, 12)}`).refused);
  });
  test('the decoder gives what the one it replaced gave on four thousand damaged logs: both take the same block, or both refuse', () => {
    const data = fx.log.data.replace(/^0x/, ''), next = rng(20261226), pick = (n) => Math.floor(next() * n);
    const lists = parseInt(data.slice(64, 128), 16) * 2;
    // where the log keeps its offsets and its lengths: a change there is what moves a part, or stretches it past the end
    const heads = [0, 64, lists, lists + 64, lists + 128, lists + 192, lists + 256];
    for (const off of [0, 64, 128, 256]) heads.push(lists + parseInt(data.slice(lists + off, lists + off + 64), 16) * 2);
    heads.push(parseInt(data.slice(0, 64), 16) * 2);
    let taken = 0, refused = 0;
    for (let i = 0; i < 4000; i++) {
      let d = data;
      const kind = pick(6);
      if (kind === 0) { const at = heads[pick(heads.length)] + 2 * pick(32); d = d.slice(0, at) + pick(256).toString(16).padStart(2, '0') + d.slice(at + 2); }           // a byte of an offset or a length
      else if (kind === 1) { const at = heads[pick(heads.length)]; d = d.slice(0, at) + BigInt(pick(2) ? pick(data.length) : pick(4096)).toString(16).padStart(64, '0') + d.slice(at + 64); }   // a whole offset or length
      else if (kind === 2) d = d.slice(0, 2 * pick(d.length / 2));                                                                                                         // cut short at a byte
      else if (kind === 3) d = d.slice(0, pick(d.length));                                                                                                                 // cut short anywhere
      else if (kind === 4) { const at = 2 * pick(d.length / 2); d = d.slice(0, at) + pick(256).toString(16).padStart(2, '0') + d.slice(at + 2); }                            // any byte
      else { const at = pick(d.length); d = d.slice(0, at) + 'gG xX-'[pick(6)] + d.slice(at + 1); }                                                                         // a character that is no digit
      (same({ ...fx.log, data: '0x' + d }, `case ${i} (kind ${kind})`).refused ? refused++ : taken++);
    }
    assert.ok(taken > 200 && refused > 1500, `both outcomes are met (${taken} taken, ${refused} refused)`);
  });
}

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

// A stub node for the two tests below: `fx.log` at height 1, with `hook(method, params)` called before each answer (it may return a promise to wait on).
function stubNode(logs, hook = () => {}) {
  const bn = Number(BigInt(fx.log.blockNumber)), head = bn + 10;
  const word = (n) => '0x' + BigInt(n).toString(16).padStart(64, '0');
  const pv = (() => { const d = Buffer.from(fx.log.data.slice(2), 'hex'), off = Number(BigInt('0x' + d.subarray(0, 32).toString('hex'))); return d.subarray(off + 32); })();
  return async (_u, init) => {
    const one = ({ id, method, params }) => {
      if (method === 'eth_chainId') return { id, result: '0x1' };
      if (method === 'eth_blockNumber') return { id, result: '0x' + head.toString(16) };
      if (method === 'eth_getLogs') { const a = Number(BigInt(params[0].fromBlock)), b = Number(BigInt(params[0].toBlock)); return { id, result: logs.filter((l) => Number(BigInt(l.blockNumber)) >= a && Number(BigInt(l.blockNumber)) <= b) }; }
      if (method === 'eth_call') { const sel = params[0].data; return { id, result: sel === HEIGHT_SELECTOR ? word(1) : sel === NOTE_ROOT_SELECTOR ? '0x' + pv.subarray(96, 128).toString('hex') : '0x' + pv.subarray(32, 64).toString('hex') }; }
      return { id, error: { message: 'unexpected' } };
    };
    const body = JSON.parse(init.body);
    for (const c of Array.isArray(body) ? body : [body]) await hook(c.method, c.params);
    return { ok: true, status: 200, text: async () => JSON.stringify(Array.isArray(body) ? body.map(one) : one(body)) };
  };
}

test('a read of the pinned block that an endpoint leaves unanswered is asked of it again, and does not hold the chain for the whole timeout', async () => {
  let heightAsks = 0;
  // endpoint b never answers the first time it is asked for the height: before, every endpoint was waited for, for 20 s
  const quiet = (method, params) => (method === 'eth_call' && params[0].data === HEIGHT_SELECTOR && ++heightAsks === 1 ? new Promise(() => {}) : null);
  const map = { a: stubNode([fx.log]), b: stubNode([fx.log], quiet) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i) });
  const t0 = Date.now();
  await chain.refresh();
  assert.equal(chain.height(), 1);
  assert.equal(chain.status().error, null);
  assert.equal(heightAsks, 2, 'asked again');
  assert.ok(Date.now() - t0 < 5000, `read in ${Date.now() - t0} ms`);
});

test('an endpoint that answers nothing is given up on in the time a read is given, whatever the fetch does with its signal', async () => {
  const map = { a: stubNode([fx.log]), b: stubNode([fx.log]), c: () => new Promise(() => {}) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, timeoutMs: 600, fetchImpl: (u, i) => map[u](u, i) });
  const t0 = Date.now();
  await chain.refresh();
  assert.equal(chain.height(), 1, 'the two that answer are enough');
  assert.ok(Date.now() - t0 < 4000, `read in ${Date.now() - t0} ms`);
});

// the same stub, answering each request after `ms` on the test's clock
const slowNode = (logs, ms) => { const inner = stubNode(logs); return (u, init) => new Promise((ok) => setTimeout(() => ok(inner(u, init)), ms)); };
// runs a refresh on the test's clock -> how long it took (to a quarter second)
const clocked = async (t, chain, most = 120000) => {
  let done = false; const p = chain.refresh().then(() => { done = true; }, () => { done = true; });
  let waited = 0;
  while (!done && waited < most) { for (let i = 0; i < 8; i++) await new Promise((ok) => setImmediate(ok)); if (done) break; t.mock.timers.tick(250); waited += 250; }
  await p;
  return waited;
};

test('endpoints that are all slow are waited for: the chain is read, late, and not given up on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const map = { 'https://sa.example/': slowNode([fx.log], 12000), 'https://sb.example/': slowNode([fx.log], 12000), 'https://sc.example/': slowNode([fx.log], 12000) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i) });
  await clocked(t, chain);
  assert.equal(chain.status().error, null);
  assert.equal(chain.height(), 1, 'every read took 12 s, more than a quick endpoint is given, and each was waited for');
});

test('with two endpoints answering, one that says nothing costs the chain 8 s, not the 20 s an endpoint is given', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const map = { 'https://fa.example/': slowNode([fx.log], 100), 'https://fb.example/': slowNode([fx.log], 200), 'https://fc.example/': () => new Promise(() => {}) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i) });
  const waited = await clocked(t, chain);
  assert.equal(chain.status().error, null);
  assert.equal(chain.height(), 1);
  assert.ok(waited >= 8000 && waited < 12000, `read in ${waited} ms`);
});

test('ranges are asked of the page\'s own endpoints before the registry\'s, whose logs alone are not taken', async () => {
  const ranges = { own: 0, reg: 0 };
  const count = (who) => (method, params) => { if (method === 'eth_getLogs' && params[0].fromBlock !== params[0].toBlock) ranges[who]++; };
  const map = { reg: stubNode([fx.log], count('reg')), own: stubNode([fx.log], count('own')) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, trusted: () => new Set(['own']), solo: () => true, fetchImpl: (u, i) => map[u](u, i) });
  await chain.refresh();
  assert.equal(chain.height(), 1);
  assert.equal(chain.status().error, null);
  assert.ok(ranges.own >= 1);
  assert.equal(ranges.reg, 0, 'the registry\'s endpoint, listed first, is not asked for a range the page\'s own serves');
});

test('the Ethereum block the contract was read at is told before the logs are in, and never when the endpoints disagree about the contract there', async () => {
  // endpoint a holds its logs back until the test lets go: the pin must already have been told by then
  let letGo, pins = [];
  const held = new Promise((ok) => { letGo = ok; });
  const slowLogs = (method) => (method === 'eth_getLogs' ? held : null);
  const map = { a: stubNode([fx.log], slowLogs), b: stubNode([fx.log], slowLogs) };
  const chain = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i), onPin: (p) => pins.push(p) });
  assert.equal(chain.pin(), null, 'nothing before a read');
  const read = chain.refresh();
  for (let i = 0; i < 200 && !pins.length; i++) await new Promise((ok) => setTimeout(ok, 10));
  const bn = Number(BigInt(fx.log.blockNumber));
  assert.deepEqual(pins, [{ pinned: bn + 10 - 2, quorum: 2 }], 'told once, with the block and how many endpoints must agree');
  assert.deepEqual(chain.pin(), pins[0]);
  assert.equal(chain.height(), 0, 'while no block has been served yet');
  letGo(); await read;
  assert.equal(chain.height(), 1);
  // two endpoints that give different note roots at the pinned block: no pin is told
  const other = fakeNode({ logs: [fx.log], head: bn + 10, root: '0x' + '11'.repeat(32) });
  pins = [];
  const split = makeVerifiedChain({ urls: () => ['a', 'b'], landing: fx.log.address, fetchImpl: (u, i) => (u === 'a' ? map.a : other)(u, i), onPin: (p) => pins.push(p) });
  await split.refresh();
  assert.deepEqual(pins, []);
  assert.equal(split.pin(), null);
  // a caller's fault in the callback does not stop the read
  const rude = makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i), onPin: () => { throw new Error('mine'); } });
  await rude.refresh();
  assert.equal(rude.height(), 1);
  assert.equal(rude.status().error, null);
});

// ── what each endpoint is asked, and when ──────────────────────────────────────────────────────────────────────────────────────────────────────────
// an endpoint that keeps a list of what it was asked: each request as the methods in it (a list for several calls in one request)
function watched(inner, said = []) {
  const f = async (u, init) => { const body = JSON.parse(init.body); said.push(Array.isArray(body) ? body.map((c) => c.method) : body.method); return inner(u, init); };
  f.said = said;
  return f;
}
const ranges = (said) => said.flat().filter((m) => m === 'eth_getLogs').length;
const readerOver = (map, more = {}) => makeVerifiedChain({ urls: () => Object.keys(map), landing: fx.log.address, fetchImpl: (u, i) => map[u](u, i), ...more });

test('each endpoint is asked for its chain and its head in one request, and for the contract\'s three figures in one request', async () => {
  const map = { a: watched(stubNode([fx.log])), b: watched(stubNode([fx.log])) };
  const chain = readerOver(map);
  await chain.refresh();
  assert.equal(chain.height(), 1); assert.equal(chain.status().error, null);
  for (const u of ['a', 'b']) {
    assert.deepEqual(map[u].said[0], ['eth_chainId', 'eth_blockNumber'], `${u}: chain and head together`);
    assert.deepEqual(map[u].said.filter((x) => Array.isArray(x) && x[0] === 'eth_call'), [['eth_call', 'eth_call', 'eth_call']], `${u}: the three figures together, once`);
    assert.equal(map[u].said.filter((x) => x === 'eth_call' || x === 'eth_chainId' || x === 'eth_blockNumber').length, 0, `${u}: none of them alone`);
  }
  // the next read asks for the head alone: the chain id is asked once a visit
  const before = map.a.said.length;
  await chain.refresh();
  assert.deepEqual(map.a.said.slice(before).filter((x) => !/getLogs/.test(String(x)))[0], 'eth_blockNumber');
  assert.ok(!map.a.said.slice(before).flat().includes('eth_chainId'));
});

test('an endpoint that takes no request of several calls is asked one call at a time; one that leaves a figure out is asked for it alone; one that gives no answer is not asked again call by call', async () => {
  // b answers a list of calls with one refusal
  const single = (inner) => async (u, init) => (Array.isArray(JSON.parse(init.body)) ? { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'batch requests are not supported' } }) } : inner(u, init));
  let map = { a: watched(stubNode([fx.log])), b: watched(single(stubNode([fx.log]))) };
  let chain = readerOver(map);
  await chain.refresh();
  assert.equal(chain.height(), 1, 'an endpoint without batches still counts'); assert.equal(chain.status().error, null);
  assert.deepEqual(chain.status().hosts.sort(), ['a', 'b']);
  assert.equal(map.b.said.filter((x) => x === 'eth_call').length, 3, 'the three figures, one at a time');
  // (the same for one that answers a list of calls with a bare HTTP 400)
  const bare = (inner) => async (u, init) => (Array.isArray(JSON.parse(init.body)) ? { ok: false, status: 400, text: async () => 'Bad Request' } : inner(u, init));
  map = { a: watched(stubNode([fx.log])), b: watched(bare(stubNode([fx.log]))) };
  chain = readerOver(map);
  await chain.refresh();
  assert.equal(chain.height(), 1, 'an endpoint that answers 400 to several calls still counts'); assert.equal(chain.status().error, null);
  assert.deepEqual(chain.status().hosts.sort(), ['a', 'b']);
  // b leaves the note root out of its answer to the three figures
  const drops = (inner) => async (u, init) => {
    const body = JSON.parse(init.body), res = await inner(u, init);
    if (!Array.isArray(body) || body[0].method !== 'eth_call') return res;
    const all = JSON.parse(await res.text()), root = body.find((c) => c.params[0].data === NOTE_ROOT_SELECTOR).id;
    return { ok: true, status: 200, text: async () => JSON.stringify(all.filter((x) => x.id !== root)) };
  };
  map = { a: watched(stubNode([fx.log])), b: watched(drops(stubNode([fx.log]))) };
  chain = readerOver(map);
  await chain.refresh();
  assert.equal(chain.height(), 1, 'the figure left out was asked for again'); assert.equal(chain.status().error, null);
  assert.deepEqual(map.b.said.filter((x) => x === 'eth_call'), ['eth_call'], 'that one figure alone, once');
  // c answers for its chain and head, then gives no answer to the three figures: it is given the time a small read gets, once, and the two others are enough
  const mute = (inner) => (u, init) => (/eth_call/.test(init.body) ? new Promise(() => {}) : inner(u, init));
  map = { a: watched(stubNode([fx.log])), b: watched(stubNode([fx.log])), c: watched(mute(stubNode([fx.log]))) };
  chain = readerOver(map, { timeoutMs: 400 });
  const t0 = Date.now();
  await chain.refresh();
  assert.equal(chain.height(), 1); assert.equal(chain.status().error, null);
  assert.deepEqual(chain.status().hosts.sort(), ['a', 'b']);
  assert.equal(map.c.said.filter((x) => x === 'eth_call').length, 0, 'not asked a second time, call by call');
  assert.ok(Date.now() - t0 < 3000, `read in ${Date.now() - t0} ms`);
});

test('the logs are asked for while the contract\'s figures are still on their way; nothing is made of them when the endpoints disagree, and they are not fetched again until the figures are agreed', async () => {
  // both endpoints hold their answer for the contract's figures until the test lets go
  let letGo; const held = new Promise((ok) => { letGo = ok; });
  const slowFigures = (method) => (method === 'eth_call' ? held : null);
  const map = { a: watched(stubNode([fx.log], slowFigures)), b: watched(stubNode([fx.log], slowFigures)) };
  const chain = readerOver(map);
  const read = chain.refresh();
  for (let i = 0; i < 200 && !ranges(map.a.said); i++) await new Promise((ok) => setTimeout(ok, 10));
  const early = ranges(map.a.said);
  assert.equal(chain.height(), 0, 'nothing is served while the figures are out');
  letGo(); await read;
  assert.ok(early > 0, 'the range was asked for before any endpoint had answered for the contract');
  assert.equal(chain.height(), 1); assert.equal(chain.status().error, null);
  // two endpoints that give different note roots: the logs read meanwhile are dropped, and the next read asks for none before the figures are agreed
  const bn = Number(BigInt(fx.log.blockNumber));
  const other = { a: watched(stubNode([fx.log])), b: watched(fakeNode({ logs: [fx.log], head: bn + 10, root: '0x' + '11'.repeat(32) })) };
  const split = readerOver(other);
  await split.refresh();
  assert.match(split.status().error, /disagree about the contract/); assert.equal(split.height(), 0); assert.equal(split.page(1).length, 0);
  const first = ranges(other.a.said) + ranges(other.b.said);
  assert.ok(first > 0, 'asked for meanwhile, the first time');
  await split.refresh();
  assert.match(split.status().error, /disagree about the contract/);
  assert.equal(ranges(other.a.said) + ranges(other.b.said), first, 'no log is fetched by a read that follows one whose figures were not agreed');
});

test('a range is asked of the first endpoint of the list that serves logs, however fast another answers small reads; one that fails is asked after the others for a while', async () => {
  // a, first in the list, is slow at small reads (the old order went by those, and read the range from b)
  const late = (ms) => async (method) => { if (method !== 'eth_getLogs') await new Promise((ok) => setTimeout(ok, ms)); };
  let failing = false;
  const flaky = (inner) => async (u, init) => { if (failing && /eth_getLogs/.test(init.body)) return { ok: true, status: 200, text: async () => JSON.stringify({ jsonrpc: '2.0', id: JSON.parse(init.body).id, error: { code: -32000, message: 'internal error' } }) }; return inner(u, init); };
  const map = { a: watched(flaky(stubNode([fx.log], late(60)))), b: watched(stubNode([fx.log])) };
  let now = 1_000_000;   // (the reader's clock for "a while", moved by hand)
  const chain = readerOver(map, { solo: () => true, lagMs: 300_000, clock: () => now });
  await chain.refresh();
  assert.equal(chain.height(), 1); assert.equal(chain.status().error, null);
  assert.ok(ranges(map.a.said) > 0 && ranges(map.b.said) === 0, 'the list\'s first endpoint served the range');
  assert.deepEqual(chain.status().logHosts, ['a']);
  // a fails its range read: b serves it, and is asked first on the next read
  failing = true;
  let a0 = ranges(map.a.said), b0 = ranges(map.b.said);
  await chain.refresh();
  assert.equal(chain.status().error, null);
  assert.ok(ranges(map.a.said) > a0 && ranges(map.b.said) > b0, 'a was asked, failed, and b served the range');
  failing = false; a0 = ranges(map.a.said); b0 = ranges(map.b.said);
  await chain.refresh();
  assert.ok(ranges(map.b.said) > b0 && ranges(map.a.said) === a0, 'b is asked first while a is set back');
  // four minutes on it still is; after five, the list's order holds again
  now += 240_000; a0 = ranges(map.a.said); b0 = ranges(map.b.said);
  await chain.refresh();
  assert.ok(ranges(map.b.said) > b0 && ranges(map.a.said) === a0, 'b is still asked first four minutes on');
  now += 61_000;
  a0 = ranges(map.a.said); b0 = ranges(map.b.said);
  await chain.refresh();
  assert.ok(ranges(map.a.said) > a0 && ranges(map.b.said) === b0, 'a is asked first again');
  // an endpoint still silent when the one asked after it has served the range is set back as well
  const silent = (inner) => (u, init) => (/eth_getLogs/.test(init.body) ? new Promise(() => {}) : inner(u, init));
  const two = { a: watched(silent(stubNode([fx.log]))), b: watched(stubNode([fx.log])) };
  const other = readerOver(two, { solo: () => true, hedgeMs: 30, timeoutMs: 1500 });
  await other.refresh();
  assert.equal(other.height(), 1); assert.deepEqual(other.status().logHosts, ['b']);
  const asked = ranges(two.a.said);
  assert.ok(asked > 0, 'a was asked first, and said nothing');
  await other.refresh();
  assert.equal(ranges(two.a.said), asked, 'the silent endpoint is not asked first again');
});

test('blocks this browser kept past the chain\'s height are dropped, and the range is read again from where the chain now stands', async () => {
  const bn = Number(BigInt(fx.log.blockNumber));
  const kept = [fx.log], dropped = [];
  const store = { load: async () => kept, put: async () => {}, dropFrom: async (h) => { dropped.push(h); }, clear: async () => {} };
  // the contract now stands at height 0 (Ethereum changed under the kept block), and no endpoint has the log any more
  const empty = () => watched(fakeNode({ logs: [], head: bn + 10, height: 0, root: '0x' + '00'.repeat(32) }));
  const map = { a: empty(), b: empty() };
  const froms = [];
  const seeing = (inner) => async (u, init) => { const b = JSON.parse(init.body); for (const c of Array.isArray(b) ? b : [b]) if (c.method === 'eth_getLogs') froms.push(Number(BigInt(c.params[0].fromBlock))); return inner(u, init); };
  const chain = makeVerifiedChain({ urls: () => ['a', 'b'], landing: fx.log.address, born: bn - 500, store, fetchImpl: (u, i) => seeing(map[u])(u, i) });
  await chain.refresh();
  assert.equal(chain.height(), 0); assert.equal(chain.page(1).length, 0);
  assert.ok(dropped.includes(1), 'the kept block is dropped from the store');
  assert.ok(froms.includes(bn - 63), 'first asked for from just under the kept block');
  assert.ok(froms.includes(bn - 500), 'then from the contract\'s first block, once the kept block was dropped');
  assert.equal(chain.status().error, null);
});

