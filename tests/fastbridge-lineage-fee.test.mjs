// PROTOTYPE: a provider that screens TAC by its history can name a price for a note the bridge's proof cannot follow (`lineageBps`).
// The price (fastbridge-price.js), the quote it seals (version 02, fastbridge-provider.js), the screen that lets such a lock through
// (fast/wire.js lineageScreen), the terms and the signed ad that carry it, and the bridger's ask for it (fastbridge-client.js quoteAll).
//   node tests/fastbridge-lineage-fee.test.mjs        (Node 22)
import { register } from 'node:module';
register('data:text/javascript,' + encodeURIComponent(`const D = ${JSON.stringify(new URL('../dapp', import.meta.url).href)};
export async function resolve(spec, ctx, next) {
  if (spec.startsWith('/') && !spec.startsWith('//')) return next(D + spec.split('?')[0], ctx);
  return next(spec, ctx);
}`));
import assert from 'node:assert/strict';
import { feeOf, lineageFeeOf, offersLineage } from '../dapp/fastbridge-price.js';
import { makeQuoter } from '../dapp/fastbridge-provider.js';
import { termsOf } from '../dapp/fastbridge-client.js';
import { signAd, checkAd, AD_MEMBERS } from '../dapp/fastbridge-board.js';
import { secp, bytesToHex } from '../dapp/vendor/tacit-deps.min.js';
const { lineageScreen, noteId, pricedLineage } = await import('../dapp/fast/wire.js');

let ran = 0, passed = 0;
async function test(name, fn) { ran++; try { await fn(); passed++; console.log(`  ok - ${name}`); } catch (e) { console.log(`  FAIL - ${name}\n${e.stack}`); process.exitCode = 1; } }
const T0 = 1_800_000_000, TAC = 10n ** 8n;
const params = { minAmount: 1, maxAmount: 10n ** 15n, feeBps: 30, flatFee: TAC, claimPub: '02' + 'ab'.repeat(32), btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), csvBlocks: 144, evmWindowSecs: 14400, minConfsFor: () => 1, validSecs: 600 };
const mac = new Uint8Array(32).fill(7);
const quoterOf = (extra = {}, macKey = mac) => makeQuoter({ store: { put: async () => {}, get: async () => null }, now: () => T0, macKey, params: { ...params, ...extra } });

await test('the price: the lineage rate is on top of the fee, and a provider with none offers none', () => {
  const terms = { feeBps: 30, flatFee: TAC, lineageBps: 200 }, a = 1000n * TAC;
  assert.equal(offersLineage(terms), true);
  assert.equal(lineageFeeOf(terms, a), 20n * TAC, '2% of 1,000');
  assert.equal(feeOf(terms, a), 4n * TAC, 'without it the fee is as it was');
  assert.equal(feeOf(terms, a, { lineage: true }), 24n * TAC, 'with it, 3 + 1 + 20');
  for (const bad of [null, 0, -5, 1.5, 10001, '200']) assert.equal(offersLineage({ lineageBps: bad }), false, String(bad));
  assert.equal(feeOf({ feeBps: 30, flatFee: TAC }, a, { lineage: true }), 4n * TAC, 'a provider with no price keeps no more');
});

await test('the quoter: a lineage quote pays out less by the rate, is sealed as version 02, and reads back as one; a provider with no rate refuses to quote it', async () => {
  const q = quoterOf({ lineageBps: 200 }), a = 1000n * TAC;
  const plain = await q.quote(a), priced = await q.quote(a, { lineage: true });
  assert.equal(BigInt(plain.btcValue) - BigInt(plain.evmAmount), 4n * TAC);
  assert.equal(BigInt(priced.btcValue) - BigInt(priced.evmAmount), 24n * TAC);
  assert.ok(plain.id.startsWith('01') && !plain.lineage);
  assert.ok(priced.id.startsWith('02') && priced.lineage === true);
  assert.equal((await q.get(priced.id)).lineage, true, 'read back from its id alone');
  assert.ok(!(await q.get(plain.id)).lineage);
  // the version byte is under the MAC: a 01 quote cannot be turned into a 02 one (or the reverse) to change what the screen lets through
  const flip = (id) => (id.startsWith('01') ? '02' : '01') + id.slice(2);
  assert.equal(q.sealed(flip(plain.id)), false); assert.equal(q.sealed(flip(priced.id)), false);
  assert.equal(q.lineageBps, 200);
  await assert.rejects(() => quoterOf().quote(a, { lineage: true }), /does not take TAC with a history/);
  assert.equal(quoterOf().lineageBps, 0);
  assert.equal(quoterOf({ lineageBps: 99999 }).lineageBps, 0, 'a rate out of range is no rate');
});

await test('a quoter with no key stores the flag with the quote', async () => {
  const kept = new Map(), q = makeQuoter({ store: { put: async (r) => kept.set(r.id, r), get: async (id) => kept.get(id) || null }, now: () => T0, macKey: null, params: { ...params, lineageBps: 100 } });
  const made = await q.quote(500n * TAC, { lineage: true });
  assert.equal((await q.get(made.id)).lineage, true);
});

await test('the screen: a lock for a lineage quote goes through for a note the proof cannot follow; a note that could not be read still asks again', async () => {
  const n = (c) => ({ txid: c.repeat(64), vout: 0 });
  const screen = (table) => lineageScreen(async (ns) => new Map(ns.map((x) => [noteId(x), table[x.txid[0]]]).filter(([, v]) => v)));
  const tbl = { 1: { state: 'tracked' }, 2: { state: 'unprovable', through: 'shielded' } };
  assert.match((await screen(tbl)([n('1'), n('2')])).why, /does not follow/, 'as before, with no price');
  assert.match((await screen(tbl)([n('1'), n('2')], { lineage: false })).why, /does not follow/);
  assert.equal(await screen(tbl)([n('1'), n('2')], { lineage: true }), null, 'priced for it: let through');
  const unread = await screen({ 1: { state: 'tracked' } })([n('1'), n('2')], { lineage: true });
  assert.equal(unread.retry, true, 'a price does not excuse a note nobody read');
});

await test('class floors apply to the whole lock, including mixed inputs and old underpriced quotes', async () => {
  const notes = ['clean', 'long', 'exit', 'other', 'boundary', 'edge', 'unread'].map((txid) => ({ txid, vout: 0 }));
  const [clean, long, exit, other, boundary, edge, unread] = notes;
  const verdicts = new Map([
    [noteId(clean), { state: 'tracked' }],
    [noteId(long), { state: 'long' }],
    [noteId(exit), { state: 'unprovable', through: 'shielded' }],
    [noteId(other), { state: 'unprovable', through: 'pool' }],
    [noteId(boundary), { state: 'traced', hops: 254, max: 255 }],
    [noteId(edge), { state: 'traced', hops: 253, max: 255 }],
  ]);
  const vet = async () => verdicts;
  const policy = pricedLineage(vet, { longHistoryBps: 200, poolExitBps: 500 });
  const paid = (fee) => ({ lineage: true, quote: { btcValue: '10000', evmAmount: String(10000 - fee) } });
  assert.equal(policy.lineageBps, 500);
  assert.equal(await policy.screen([clean, edge]), null);
  assert.match((await policy.screen([long])).why, /haircut/);
  assert.equal(await policy.screen([clean, long, boundary], paid(200)), null);
  assert.match((await policy.screen([clean, exit], paid(499))).why, /haircut/);
  assert.equal(await policy.screen([long, exit], paid(500)), null);
  assert.match((await policy.screen([other], paid(500))).why, /no price/);
  assert.equal((await policy.screen([exit, unread], paid(500))).retry, true);
  const onlyLong = pricedLineage(vet, { longHistoryBps: 200 });
  assert.match((await onlyLong.screen([exit], paid(500))).why, /no price/);
});

await test('terms and the signed ad: lineageBps is read only from a provider that screens, and only in range', () => {
  const base = { claimPub: '02' + 'ab'.repeat(32), minAmount: '1', maxAmount: '2', feeBps: 1, flatFee: '0' };
  assert.equal(termsOf({ ...base, lineageBps: 200 }).lineageBps, 200);
  assert.equal(termsOf(base).lineageBps, null);
  assert.equal(termsOf({ ...base, anyTac: true, lineageBps: 200 }).lineageBps, null, 'one that takes any TAC has no use for a price');
  for (const bad of [0, -1, 1.5, 10001, '200']) assert.equal(termsOf({ ...base, lineageBps: bad }).lineageBps, null, String(bad));
  assert.ok(AD_MEMBERS.includes('lineageBps'));
  const priv = secp.utils.randomPrivateKey(), pub = bytesToHex(secp.getPublicKey(priv, true)), gw = bytesToHex(secp.getPublicKey(secp.utils.randomPrivateKey(), true));
  const ad = (over = {}) => signAd({ claimPub: pub, gateway: gw, btcAsset: 'ab'.repeat(32), evmAsset: 'ab'.repeat(32), minAmount: '1000', maxAmount: '100000', available: '5000', feeBps: 30, flatFee: '200', csvBlocks: 144, evmWindowSecs: 14400, name: 'p', at: T0, until: T0 + 300, ...over }, priv);
  assert.ok(checkAd(ad({ lineageBps: 200 }), T0));
  for (const bad of [0, 10001, 1.5, '200']) assert.throws(() => checkAd(ad({ lineageBps: bad }), T0), /lineageBps is out of range/, String(bad));
});

console.log(`\n${passed}/${ran} lineage fee checks passed`);
process.exit(process.exitCode || 0);
