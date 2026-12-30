// dapp/wei-names.js: which names it will show. The batched reads themselves run in tests/govern-page.mjs (and the encoders are evm-pool-tokens.js's own).
import assert from 'node:assert/strict';
import { readWeiNames, weiTag } from '../dapp/wei-names.js';

const word = (n) => BigInt(n).toString(16).padStart(64, '0');
const str = (s) => { const h = Buffer.from(s, 'utf8').toString('hex'); return word(32) + word(h.length / 2) + h.padEnd(Math.ceil(h.length / 64) * 64, '0'); };
const A = (n) => '0x' + String(n).repeat(40).slice(0, 40);
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('  ok  ' + name); };

// a chain stand-in: claims[address] = what reverseResolve returns; owners[name] = what the name points at; `fail` fails that claim's call
const chain = ({ claims = {}, owners = {}, fail = [], short = false }) => {
  const asked = [];
  return {
    asked,
    namehash: (n) => '0x' + Buffer.from(n).toString('hex').padStart(64, '0').slice(-64),
    encode: (calls) => calls,
    call: async ({ data }) => { asked.push(data.length); return data; },
    decode: (hex) => {
      const calls = hex.split(',');
      const out = [];
      for (let i = 0; i < calls.length; i += 2) {
        const d = calls[i + 1];
        if (d.startsWith('0x9af8b7aa')) { const a = '0x' + d.slice(-40); out.push({ ok: !fail.includes(a), data: str(claims[a] ?? '') }); }
        else { const name = Object.keys(owners).find((n) => d.endsWith(Buffer.from(n).toString('hex'))); out.push({ ok: true, data: (name ? owners[name].slice(2) : '').padStart(64, '0') }); }
      }
      return short ? out.slice(1) : out;
    },
  };
};

await test('a name that points back at its address is shown, lowercased', async () => {
  const d = chain({ claims: { [A(1)]: 'Alice.wei' }, owners: { 'alice.wei': A(1) } });
  assert.equal((await readWeiNames([A(1)], d)).get(A(1)), 'alice.wei');
  assert.equal(d.asked.length, 2);
});
await test('one that points somewhere else, or nowhere, is not', async () => {
  const d = chain({ claims: { [A(1)]: 'famous.wei', [A(2)]: 'ghost.wei' }, owners: { 'famous.wei': A(3) } });
  const got = await readWeiNames([A(1), A(2)], d);
  assert.deepEqual([got.get(A(1)), got.get(A(2))], ['', '']);
});
await test('other endings, odd characters, an empty claim and a failed call give no name, and none is checked', async () => {
  const claims = { [A(1)]: 'alice.eth', [A(2)]: '<img src=x>.wei', [A(3)]: 'аlice.wei' /* a Cyrillic а */, [A(4)]: '', [A(5)]: 'eve.wei' };
  const d = chain({ claims, owners: { 'eve.wei': A(5) }, fail: [A(5)] });
  assert.deepEqual([...(await readWeiNames([A(1), A(2), A(3), A(4), A(5)], d)).values()], ['', '', '', '', '']);
  assert.equal(d.asked.length, 1);
});
await test('a .gwei name is shown only where asked for, and only when there is no .wei one', async () => {
  const claims = { [A(1)]: 'bob.gwei' }, owners = { 'bob.gwei': A(1) };
  assert.equal((await readWeiNames([A(1)], chain({ claims, owners }))).get(A(1)), '', 'the first registry may not claim a .gwei name');
  // two registries: what each says for the same address
  const two = (first, second) => {
    const a = chain(first), b = chain(second), pick = (calls) => (/^(0x)?9d51/i.test(calls[0]) ? b : a);
    return { gwei: true, namehash: a.namehash, encode: (c) => c, call: async ({ data }) => data, decode: (hex) => pick(hex.split(',')).decode(hex) };
  };
  assert.equal((await readWeiNames([A(1)], two({}, { claims, owners }))).get(A(1)), 'bob.gwei');
  assert.equal((await readWeiNames([A(1)], two({ claims: { [A(1)]: 'bob.wei' }, owners: { 'bob.wei': A(1) } }, { claims, owners }))).get(A(1)), 'bob.wei');
  assert.equal((await readWeiNames([A(1)], two({}, { claims, owners: { 'bob.gwei': A(2) } }))).get(A(1)), '');
});
await test('an answer short of the questions is an error, not "no name"', async () => {
  await assert.rejects(readWeiNames([A(1), A(2)], chain({ short: true })), /short/);
});
await test('no addresses, no call', async () => {
  const d = chain({});
  assert.equal((await readWeiNames([], d)).size, 0);
  assert.equal(d.asked.length, 0);
});
await test('only an address is tagged; anything else is drawn as it was', async () => {
  assert.equal(weiTag('02abc', 'key'), 'key');
  assert.match(weiTag(A('a').toUpperCase().replace('0X', '0x'), 'short'), /^<span class="wei" data-wei="0xa{40}"><span class="wei-a">short<\/span><\/span>$/);
});
console.log(`\n${passed} passed`);
