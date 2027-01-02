// One read put to several nodes (dapp/json-rpc.js `readEach`): what is asked in one breath goes to a node as one request, a refusal is told apart from a node that did not answer, and a node that hangs
// holds nobody up. Over stand-in nodes: nothing is asked of a real one.
//   node --test tests/json-rpc-each.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonRpc, readEach, forgetRests } from '../dapp/json-rpc.js';

// a node: `answer(data)` gives a call's result, or throws; `batches` false refuses a list; `down` answers nothing at all; `hang` never answers
function node(name, answer, o = {}) {
  const asked = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body), list = Array.isArray(body) ? body : [body];
    asked.push(list.map((c) => (c.method === 'eth_call' ? c.params[0].data : c.method)));
    if (o.hang) return new Promise(() => {});
    if (o.down) throw new TypeError('Failed to fetch');
    if (o.status) return { status: o.status, json: async () => ({ error: 'busy' }) };
    if (Array.isArray(body) && o.batches === false) return { status: 200, json: async () => ({ jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } }) };
    const say = (c) => { if (c.method === 'eth_blockNumber') return { id: c.id, result: '0x10' }; try { return { id: c.id, result: answer(c.params[0].data) }; } catch (e) { return { id: c.id, error: { code: 3, message: e.message } }; } };
    return { status: 200, json: async () => (Array.isArray(body) ? list.map(say) : say(list[0])) };
  };
  return Object.assign(jsonRpc([`https://${name}.test`], fetchImpl), { asked });
}
const echo = (who) => (d) => { if (d === '0xno') throw new Error('execution reverted'); return `${who}:${d}`; };
const TO = '0x' + '11'.repeat(20);

test('what is asked in one breath goes to each node as one request, with the block number, and comes back in order', async () => {
  const a = node('a', echo('a')), b = node('b', echo('b')), c = node('c', echo('c')), read = readEach([a, b, c]);
  const late = Promise.resolve().then(() => read(TO, '0x4'));   // (asked a turn later, as a price worked out from another is: still the same breath)
  const got = await Promise.all([read(TO, '0x1'), read(TO, '0xno'), read(TO, '0x3'), late]);
  assert.deepEqual(got, [['a:0x1', 'b:0x1', 'c:0x1'], [null, null, null], ['a:0x3', 'b:0x3', 'c:0x3'], ['a:0x4', 'b:0x4', 'c:0x4']]);
  for (const n of [a, b, c]) assert.deepEqual(n.asked, [['0x1', '0xno', '0x3', '0x4', 'eth_blockNumber']]);
});
test('one read alone is a plain request; reads asked one after another are not held for each other', async () => {
  const a = node('a', echo('a')), read = readEach([a]);
  assert.deepEqual(await read(TO, '0x1'), ['a:0x1']); assert.deepEqual(await read(TO, '0x2'), ['a:0x2']);
  assert.deepEqual(a.asked, [['0x1'], ['0x2']]);
});
test('what is asked twice in one breath goes once, and both who asked are answered', async () => {
  const a = node('a', echo('a')), b = node('b', echo('b')), read = readEach([a, b]);
  const [x, y, z] = await Promise.all([read(TO, '0x1'), read(TO, '0x2'), Promise.resolve().then(() => read(TO, '0x1'))]);
  assert.deepEqual([x, y, z], [['a:0x1', 'b:0x1'], ['a:0x2', 'b:0x2'], ['a:0x1', 'b:0x1']]); assert.notEqual(x, z, 'each has a list of its own');
  assert.deepEqual(a.asked, [['0x1', '0x2', 'eth_blockNumber']]);
});
test('a node that answers some of them and is then busy is not asked for the rest one by one', async () => {
  const asked = [], tired = Object.assign(async () => { asked.push('one'); return '0x'; }, { batch: async (calls) => { asked.push(calls.length); return calls.map((c, i) => (i === 0 ? 't:0x1' : new Error('rate limited'))); } });
  const read = readEach([tired, node('b', echo('b'))]);
  assert.deepEqual(await Promise.all([read(TO, '0x1'), read(TO, '0x2')]), [['t:0x1', 'b:0x1'], [null, 'b:0x2']]); assert.deepEqual(asked, [3]);
});
test('more than a node takes at once goes as several requests', async () => {
  const a = node('a', echo('a')), read = readEach([a], { most: 3 });
  const got = await Promise.all(['0x1', '0x2', '0x3', '0x4', '0x5', '0x6', '0x7'].map((d) => read(TO, d)));
  assert.deepEqual(got.flat(), ['0x1', '0x2', '0x3', '0x4', '0x5', '0x6', '0x7'].map((d) => `a:${d}`));
  assert.deepEqual(a.asked.map((x) => x.length), [4, 4, 1]);
});
test('a node that takes no list is asked one by one; one that is busy or away is left alone', async () => {
  forgetRests();
  const plain = node('plain', echo('p'), { batches: false }), busy = node('busy', echo('b'), { status: 429 }), away = node('away', echo('w'), { down: true }), read = readEach([plain, busy, away]);
  assert.deepEqual(await Promise.all([read(TO, '0x1'), read(TO, '0xno'), read(TO, '0x3')]), [['p:0x1', null, null], [null, null, null], ['p:0x3', null, null]]);
  assert.equal(plain.asked.length, 4); assert.equal(busy.asked.length, 1); assert.equal(away.asked.length, 1);
  await Promise.all([read(TO, '0x1'), read(TO, '0x2')]);
  assert.equal(plain.asked.length, 6, 'and it is not asked for a list again');
});
test('a node that hangs is waited for a little once two have answered, whatever they answered', async () => {
  const hung = node('hung', echo('h'), { hang: true }), read = readEach([node('a', echo('a')), hung, node('c', echo('c'))], { slow: 30 }), t = Date.now();
  assert.deepEqual(await Promise.all([read(TO, '0x1'), read(TO, '0xno')]), [['a:0x1', null, 'c:0x1'], [null, null, null]]);
  assert.deepEqual(await read(TO, '0xno'), [null, null, null]);   // (one alone, refused by both: they answered)
  assert.ok(Date.now() - t < 2000);
});
test('a node that was not in by then costs the wait once, and is waited for again when it is quick', async () => {
  let hold = true; const asked = [], free = [], slug = Object.assign(async (_m, p) => { asked.push(p[0].data); if (hold) await new Promise((ok) => free.push(ok)); return `s:${p[0].data}`; }, {});
  const read = readEach([node('a', echo('a')), slug, node('c', echo('c'))], { slow: 300 }), timed = async (d) => { const t = Date.now(), got = await read(TO, d); return [got[1], Date.now() - t]; };
  let [got, ms] = await timed('0x1'); assert.equal(got, null); assert.ok(ms >= 290, `${ms} ms`);
  [got, ms] = await timed('0x2'); assert.equal(got, null); assert.ok(ms < 250, `${ms} ms`);
  hold = false; await timed('0x3'); await new Promise((ok) => setTimeout(ok, 20));   // (quick, and seen to be)
  let slower; hold = true; setTimeout(() => { hold = false; free.at(-1)(); }, 120); slower = await timed('0x4'); assert.equal(slower[0], 's:0x4', 'waited for again');
  assert.deepEqual(asked, ['0x1', '0x2', '0x3', '0x4'], 'and it is asked every time');
});
test('with fewer than two answers in, the rest are waited for', async () => {
  let free; const slow = Object.assign((_m, p) => new Promise((ok) => { free = () => ok(`s:${p[0].data}`); }), {});
  const away = node('away2', echo('w'), { down: true }), read = readEach([node('a', echo('a')), away, slow], { slow: 10 });
  let got = null; const p = read(TO, '0x1').then((x) => { got = x; });
  await new Promise((r) => setTimeout(r, 80)); assert.equal(got, null);
  free(); await p; assert.deepEqual(got, ['a:0x1', null, 's:0x1']);
});
test('a read that has to go by itself does, and holds none of the others', async () => {
  const a = node('a', echo('a')), read = readEach([a], { alone: (d) => d === '0xmine' });
  assert.deepEqual(await Promise.all([read(TO, '0x1'), read(TO, '0xmine'), read(TO, '0x3')]), [['a:0x1'], ['a:0xmine'], ['a:0x3']]);
  assert.deepEqual(a.asked, [['0xmine'], ['0x1', '0x3', 'eth_blockNumber']]);
});
