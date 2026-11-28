// dapp/pq-payee.js: a payee's post-quantum key from the announcer's logs (every announcement under the scheme, kept only by its own hash), a range a
// node refuses read in smaller ones, and a send that asks before an ordinary memo goes to an address that names a key.
//   node tests/pq-payee.test.mjs
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));
const { makePqPayee, announcedKey, PQ_FROM, PQ_SCHEME, T_ANNOUNCE } = await import('../dapp/pq-payee.js');
const { pqKeys, kemHash } = await import('../dapp/evm-pool-pq.js');
let n = 0;
const check = async (name, fn) => { await fn(); n++; console.log(`ok - ${name}`); };
const w = (x) => BigInt(x).toString(16).padStart(64, '0'), hx = (b) => Buffer.from(b).toString('hex');
const logOf = (ek, block) => ({ blockNumber: '0x' + block.toString(16), topics: [T_ANNOUNCE, PQ_SCHEME], data: '0x' + w(64) + w(64 + 32 + Math.ceil(ek.length / 32) * 32) + w(ek.length) + hx(ek).padEnd(Math.ceil(ek.length / 32) * 64, '0') + w(0) });
const A = pqKeys(new Uint8Array(32).fill(1)), B = pqKeys(new Uint8Array(32).fill(2));
const HEAD = PQ_FROM + 120_000;

await check('an announcement\'s key is read from its log; one of another length is not a key', () => {
  assert.equal(hx(announcedKey(logOf(A.ek, PQ_FROM + 5))), hx(A.ek));
  assert.equal(announcedKey(logOf(new Uint8Array(40), PQ_FROM + 5)), null);
});
await check('a key is found by its hash among every announcement; a made-up one under another hash is not taken for it; ranges a node refuses are read smaller', async () => {
  const logs = [logOf(B.ek, PQ_FROM + 10), logOf(A.ek, PQ_FROM + 90_000), logOf(new Uint8Array(1184).fill(7), PQ_FROM + 95_000)];
  const asked = [];
  const getLogs = async (f) => { const a = parseInt(f.fromBlock, 16), b = parseInt(f.toBlock, 16); asked.push(b - a + 1); if (b - a + 1 > 10_000) throw new Error('range exceeds limit of 10000'); return logs.filter((l) => { const x = parseInt(l.blockNumber, 16); return x >= a && x <= b; }); };
  const P = makePqPayee({ getLogs, head: async () => HEAD });
  assert.equal(hx(await P.find(A.hash)), hx(A.ek));
  assert.equal(hx(await P.find(hx(B.hash))), hx(B.ek));
  assert.equal(await P.find(new Uint8Array(32).fill(9)), null, 'read through, none: null');
  assert.ok(asked.some((x) => x > 10_000) && asked.filter((x) => x <= 10_000).length > 0, 'refused ranges were read in smaller ones');
});
await check('a chain that cannot be read: undefined, not null (nothing said of whether a key is there)', async () => {
  const P = makePqPayee({ getLogs: async () => { throw new Error('down'); }, head: async () => HEAD });
  assert.equal(await P.find(A.hash, 2000), undefined);
});
await check('a send to an address that names a key: sealed with the key when found; else asked first, and nothing sent on a no', async () => {
  const P = makePqPayee({ getLogs: async () => [logOf(A.ek, PQ_FROM + 1)], head: async () => HEAD, confirmFn: () => false });
  let got = null;
  await P.send({ kemHash: A.hash }, async (k, plain) => { got = { ek: k.ek && hx(k.ek), plain }; return 'h'; });
  assert.deepEqual(got, { ek: hx(A.ek), plain: false });
  const ran = [];
  const refuse = async (k, plain) => { ran.push(plain); if (!plain) throw Object.assign(new Error('x'), { pqPlain: true }); return 'h2'; };
  await assert.rejects(P.send({ kemHash: B.hash }, refuse), /Nothing was sent/);
  assert.deepEqual(ran, [false]);
  const Y = makePqPayee({ getLogs: async () => [], head: async () => HEAD, confirmFn: () => true });
  ran.length = 0;
  assert.equal(await Y.send({ kemHash: B.hash }, refuse), 'h2');
  assert.deepEqual(ran, [false, true], 'a yes sends it with an ordinary memo');
  assert.equal(kemHash(A.ek).length, 32);
});
console.log(`${n} checks passed`);
