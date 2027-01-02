// A count read from a node's answer is only as large as what the answer can hold. A node the page asks first (reads hedge to whichever answers) can say any number, and a loop or an
// array of that size hangs the tab. A multicall answers once for each call, and a call's legs cannot outnumber the words of its calldata.
//   node --test tests/remote-count-bounds.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';

// the page imports by site path (/zrouter-guard.js): each is read from dapp/
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) { if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx); return next(spec, ctx); }`));

const word = (v) => BigInt(v).toString(16).padStart(64, '0');
const R = await import('../dapp/swap/route.js');
const { legsOf } = await import('../dapp/swap/aggregate.js');
const ADDR = '0x' + '11'.repeat(20);
const fast = async (f) => { const t = Date.now(); const r = await f(); assert.ok(Date.now() - t < 500, `it answered at once (${Date.now() - t} ms)`); return r; };

test('a multicall that claims four billion answers is read as the calls that were asked', async () => {
  const forged = async () => '0x' + word(32) + word(4_000_000_000);
  assert.equal(await fast(() => R.readToken({ ethCall: forged, keccak256: () => new Uint8Array(32), address: ADDR })), null, 'a token whose reads came back empty is no token');
  const a = await fast(() => R.readAccess({ ethCall: forged, token: ADDR, owner: ADDR }));
  assert.deepEqual(a, { balance: 0n, allowed: 0n, permit2: 0n, nonce: null }, 'and no balance is read from it');
});

test('a multicall that answers as it should still reads', async () => {
  // aggregate-style result for 4 calls: [success, returnData] each; the balance call returns 7
  const entry = (data) => word(1) + word(64) + word(data.length / 2) + data.padEnd(Math.ceil(data.length / 64) * 64, '0');
  const rets = [word(7), word(0), word(0), word(0)].map(entry);
  let off = 4 * 32, heads = '', tails = '';
  for (const e of rets) { heads += word(off); tails += e; off += e.length / 2; }
  const ok = async () => '0x' + word(32) + word(4) + heads + tails;
  const a = await R.readAccess({ ethCall: ok, token: ADDR, owner: ADDR });
  assert.equal(a.balance, 7n);
});

test('a symbol that turns the text around is shown without the characters that do, and its token is approved, not signed for', async () => {
  const str = (s) => { const b = Buffer.from(s, 'utf8'); return word(32) + word(b.length) + b.toString('hex').padEnd(Math.ceil(b.length / 32) * 64, '0'); };
  const entry = (data) => word(1) + word(64) + word(data.length / 2) + data;
  const many = (rets) => { let off = rets.length * 32, heads = '', tails = ''; for (const e of rets.map(entry)) { heads += word(off); tails += e; off += e.length / 2; } return '0x' + word(32) + word(rets.length) + heads + tails; };
  const read = (sym, name) => R.readToken({ ethCall: async () => many([str(sym), word(18), str(name), '00'.repeat(32), word(0)]), keccak256: () => new Uint8Array(32), address: ADDR });
  const turned = await read('\u202ECDSU\u202C\u200B', 'USD\u2066 Coin');
  assert.deepEqual([turned.sym, turned.name, turned.permit], ['CDSU', 'USD Coin', null]);
  const plain = await read('USDC', 'USD Coin');
  assert.deepEqual([plain.sym, plain.name, plain.permit], ['USDC', 'USD Coin', '1'], 'a name shown as it stands can still be signed for');
  assert.equal((await read('\u202E\u200B', 'x')).sym, '???', 'nothing left to show is no symbol');
});

test('the legs of a call count at most what its calldata has words for', async () => {
  const forged = '0xac9650d8' + word(32) + word(4_000_000_000);
  const legs = await fast(async () => legsOf(forged));
  const words = Math.floor((word(32) + word(4_000_000_000)).length / 64);
  assert.ok(Array.isArray(legs) && legs.length <= words, `a count of four billion in a calldata of ${words} words yields ${legs.length} legs`);
  // two real legs still come apart
  const leg = (hex) => word(hex.length / 2) + hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
  const a = 'aa'.repeat(40), b = 'bb'.repeat(10);
  const la = leg(a), lb = leg(b);
  const two = '0xac9650d8' + word(32) + word(2) + word(64) + word(64 + la.length / 2) + la + lb;
  assert.deepEqual(legsOf(two), ['0x' + a, '0x' + b]);
  assert.deepEqual(legsOf('0x12345678aabb'), ['0x12345678aabb'], 'a call that is not a multicall is its own leg');
});
