// The one-file dapp's RPC reader sets aside, for a few minutes, an endpoint the browser cannot reach at all (a CORS refusal shows as a TypeError),
// so it is not asked on every read; it is still asked when nothing else is left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsonRpc, readEach, onlyBacking, agreedRead } from '../build/tacit-v2-dapp/src/rpc.js';

const ok = (result) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, result }) });

test('an endpoint that throws a TypeError is set aside; one that answers an HTTP error is not', async () => {
  const asked = [];
  const fetchImpl = async (u) => { asked.push(new URL(u).host); if (u.includes('cors')) throw new TypeError('Failed to fetch'); if (u.includes('busy')) return { ok: false, status: 503, json: async () => ({}) }; return ok('0x1'); };
  const urls = ['https://cors.example/', 'https://busy.example/', 'https://good.example/'];
  const rpc = jsonRpc(urls, { fetchImpl });
  for (let i = 0; i < 6; i++) assert.equal(await rpc('eth_blockNumber'), '0x1');
  assert.equal(asked.filter((h) => h === 'cors.example').length, 1, 'asked once, then set aside');
  assert.ok(asked.filter((h) => h === 'busy.example').length > 1, 'an HTTP error is not a reason to set it aside');
  const each = await readEach(urls, 'eth_blockNumber', [], { fetchImpl });
  assert.deepEqual(each.map((x) => x.host), ['busy.example', 'good.example']);
});

test('a contract\'s refusal keeps what it carried: the error thrown when every endpoint refused has the revert data', async () => {
  const refuse = (data) => ({ ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', ...(data ? { data } : {}) } }) });
  const rpc = jsonRpc(['https://one.example/', 'https://two.example/'], { fetchImpl: async () => refuse('0xf6596278') });
  const e = await rpc('eth_call', [{ to: '0x' + '00'.repeat(20), data: '0x' }, 'latest']).then(() => null, (x) => x);
  assert.equal(e.data, '0xf6596278', 'a caller can tell which refusal it was');
  assert.match(e.message, /execution reverted/);
  // an endpoint that fails some other way, or gives something that is not hex, adds no data
  const plain = jsonRpc(['https://three.example/'], { fetchImpl: async () => refuse('<html>') });
  assert.equal((await plain('eth_call', []).then(() => null, (x) => x)).data, undefined);
  const down = jsonRpc(['https://four.example/'], { fetchImpl: async () => ({ ok: false, status: 503, json: async () => ({}) }) });
  assert.equal((await down('eth_call', []).then(() => null, (x) => x)).data, undefined);
});

test('when every endpoint is set aside, they are all asked again', async () => {
  let n = 0;
  const fetchImpl = async () => { n++; throw new TypeError('Failed to fetch'); };
  const rpc = jsonRpc(['https://gone1.example/', 'https://gone2.example/'], { fetchImpl });
  await assert.rejects(rpc('eth_blockNumber'));
  await assert.rejects(rpc('eth_blockNumber'));
  assert.equal(n, 4);
});

test('an endpoint only the registry lists can back a trusted answer, never outvote it or stand in for it', () => {
  const urls = ['https://a.example/', 'https://b.example/', 'https://x.example/', 'https://y.example/', 'https://z.example/'];
  const trusted = new Set(urls.slice(0, 2)), good = '0x' + '11'.repeat(32), evil = '0x' + '22'.repeat(32);
  assert.deepEqual(onlyBacking(urls, trusted, [good, good, evil, evil, evil]), [good, good, null, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [good, null, good, evil, null]), [good, null, good, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [null, null, evil, evil, evil]), [null, null, null, null, null]);
  assert.deepEqual(onlyBacking(urls, trusted, [good, evil, evil, evil, evil]), [good, evil, null, null, null]);
  // answers of more than one word (a pool's two figures, a name's text record: a string's first word is the same whatever it says) are compared whole
  const text = (s) => '0x' + '20'.padStart(64, '0') + s.length.toString(16).padStart(64, '0') + Buffer.from(s).toString('hex').padEnd(64, '0');
  const mine = text('tacit2:' + 'ab'.repeat(12)), theirs = text('tacit2:' + 'cd'.repeat(12));
  assert.deepEqual(onlyBacking(urls, trusted, [mine, null, theirs, theirs, theirs]), [mine, null, null, null, null], 'the registry\'s endpoints cannot bring an answer of their own');
  assert.deepEqual(onlyBacking(urls, trusted, [mine, null, mine.toUpperCase().replace('0X', '0x'), theirs, null]), [mine, null, mine.toUpperCase().replace('0X', '0x'), null, null], 'the same answer in another case still backs');
});

test('a read an irreversible step stands on is taken only when two endpoints give it and more than give any other', async () => {
  const yes = '0x' + '00'.repeat(31) + '01', no = '0x' + '00'.repeat(32);
  const answers = (by) => async (u) => {
    const a = by[new URL(u).host];
    if (a === undefined) return { ok: false, status: 503, json: async () => ({}) };
    if (a?.revert) return { ok: true, status: 200, json: async () => ({ jsonrpc: '2.0', id: 1, error: { code: 3, message: 'execution reverted', data: a.revert } }) };
    return ok(a);
  };
  const urls = ['https://a.example/', 'https://b.example/', 'https://c.example/'];
  const ask = (by, need = 2, opts = {}) => agreedRead(urls, need, 'eth_call', [{}, 'latest'], { fetchImpl: answers(by), ...opts });
  assert.equal(await ask({ 'a.example': yes, 'b.example': yes, 'c.example': yes }), yes);
  assert.equal(await ask({ 'a.example': yes, 'b.example': no, 'c.example': no }), no, 'one endpoint that says a commitment is in a block does not make it so');
  await assert.rejects(ask({ 'a.example': yes }), /Too few Ethereum endpoints agreed/, 'one endpoint alone is not taken');
  await assert.rejects(ask({ 'a.example': yes, 'b.example': no }), /Too few Ethereum endpoints agreed/, 'nor is a split');
  await assert.rejects(ask({}), /Too few Ethereum endpoints agreed/);
  assert.equal(await ask({ 'a.example': yes }, 1), yes, 'a reader who trusts one node of their own is answered by it');
  // a contract's refusal that two endpoints report alike is thrown with what it said
  const e = await ask({ 'a.example': { revert: '0xf6596278' }, 'b.example': { revert: '0xF6596278' } }).then(() => null, (x) => x);
  assert.equal(e.data.toLowerCase(), '0xf6596278');
  // one endpoint's refusal against two answers: the answers stand
  assert.equal(await ask({ 'a.example': { revert: '0xf6596278' }, 'b.example': yes, 'c.example': yes }), yes);
  // blocks are compared by what matters (number, hash, time), whatever else an endpoint adds
  const block = (more) => ({ number: '0x10', hash: '0x' + 'ab'.repeat(32), timestamp: '0x65', ...more });
  const got = await ask({ 'a.example': block({ size: '0x1' }), 'b.example': block({ size: '0x2' }), 'c.example': block({ timestamp: '0x999999' }) }, 2, { pick: (b) => [b.number, b.hash, b.timestamp] });
  assert.equal(got.timestamp, '0x65', 'a block time one endpoint alone gives is not taken');
});
