// What a vault's private buy asks for and hands over (dapp/shop/vault-starfish.js), on the vault and pool as recorded in tests/fixtures/shop-vault-2026-12-29.json.
//   node --test tests/shop-vault-hop.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

// the page's own imports start at the site's root
registerHooks({ resolve: (name, ctx, next) => next(/^\/[^?]*\.js(\?|$)/.test(name) && ctx.parentURL?.includes('/dapp/') ? new URL(`../dapp${name}`, import.meta.url).href : name, ctx) });
const { planHop, hopDesk } = await import('../dapp/shop/vault-starfish.js'), { planStar } = await import('../dapp/shop/vault-core.js');

const E = 10n ** 18n, live = JSON.parse(readFileSync(new URL('./fixtures/shop-vault-2026-12-29.json', import.meta.url), 'utf8'), (k, v) => (typeof v === 'string' && /^-?\d+$/.test(v) ? BigInt(v) : v));
const S = live.done.find((d) => d.what === 'take one with ETH').S, name = { symbol: 'vHABIT', one: 'nun', many: 'nuns' }, terms = { relay: '0x' + '5e'.repeat(20), bounty: E / 1000n }, fees = { eth: 3n * E / 1000n, tac: 3n * E, into: { eth: E / 1000n, tac: E / 2n } };
const ask = (o) => planHop(S, { pay: 'eth', amount: E / 20n, slip: 10, name, terms, fees, ...o });

test('all three fees come off before the shares are priced, and the least shown is under the quote', () => {
  const p = ask(), left = ((E / 20n - 4n * E / 1000n) * 994n) / 1000n - terms.bounty, q = planStar(S, { what: 'token', pay: 'eth', amount: left, slip: 10, name });
  assert.equal(p.error, undefined); assert.equal(p.fees, 5n * E / 1000n); assert.equal(p.got, q.got); assert.equal(p.least, (q.least * 994n) / 1000n); assert.ok(p.least < p.got);
});
test('less than the fees, no amount, or fees that could not be read are no buy', () => {
  assert.match(ask({ amount: 5n * E / 1000n }).error, /less than the fees/); assert.match(ask({ amount: 0n }).error, /Name an amount/);
  assert.match(ask({ fees: { eth: E, tac: E, into: { eth: null, tac: null } } }).error, /could not be read/); assert.match(ask({ terms: null }).error, /could not be read/); assert.match(ask({ fees: null }).error, /could not be read/);
});
test('the buy handed over spends what arrives less the relay’s fee, and refuses a payout under what was agreed', async () => {
  const to = '0x' + 'b7'.repeat(20), d = hopDesk({ kind: 'habit', name, state: async () => S, slip: () => 10, now: () => 1_000_000 }), wei = E / 20n, priced = await d.price(1, wei - terms.bounty);
  const f = d.fields({ from: 1, terms, to, priced }), { calls } = await f.plan(wei);
  assert.equal(calls.length, 1); assert.equal(BigInt(calls[0].value), wei - terms.bounty); assert.ok(calls[0].data.toLowerCase().includes('b7'.repeat(20)), 'to the address named'); assert.ok(calls[0].data.includes(priced.floor.toString(16)), 'at least what was agreed'); assert.equal(f.bounty, terms.bounty);
  await assert.rejects(f.plan(wei / 2n), /less than this buy was agreed for/); await assert.rejects(f.plan(terms.bounty), /less than this buy/);
});
