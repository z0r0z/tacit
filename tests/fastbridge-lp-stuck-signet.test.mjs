#!/usr/bin/env node
// The signet runner (fastbridge-lp-stuck-signet.mjs) offline, on the simulated chain and order book of lib/stuck-chain.mjs, which answers for the bridge as signet does: with nothing.
// The runs that finish. What it refuses and what it catches: fastbridge-lp-stuck-signet-guards.test.mjs
// Run: node tests/fastbridge-lp-stuck-signet.test.mjs
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { hex, chain, book } from './lib/stuck-chain.mjs';
import { PLAN } from './fastbridge-lp-stuck-signet.mjs';
import { mem, setup, go, test, why, done } from './lib/stuck-signet-world.mjs';

for (const restart of [false, true]) await test(`the whole run from one ${PLAN.needSats} sat drip${restart ? ', started afresh after every look' : ''}`, async () => {
  const s = setup('whole' + restart), before = chain.sent.length, { r, i, plan } = await go(s, { restart });
  assert.ok(r, why(s)); assert.ok(r.ok, JSON.stringify(r.checks.filter((c) => !c.ok)));
  assert.equal(chain.spends.has(`${plan.split}:${plan.lots.stuck.vout}`), false); assert.equal(r.checks.length, 6);
  assert.equal([...book.values()].filter((x) => x.asset_id === plan.asset).filter((x) => !chain.spends.has(`${x.asset_outpoint.txid}:${x.asset_outpoint.vout}`)).length, 0, 'nothing is left on the book');
  const fees = chain.sent.slice(before).reduce((a, t) => a + chain.txs.get(t).fee, 0);
  console.log(`      ${i} looks, ${chain.sent.length - before} transactions, ${fees} sats of fees, ${r.transactions.sales.length} sales`);
});
await test('no secret is written or said', async () => {
  const s = setup('secret'), { r } = await go(s); assert.ok(r, why(s));
  const all = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? all(join(d, f)) : [readFileSync(join(d, f), 'utf8')]));
  const text = [...all(s.dir), ...s.logs, ...mem.values()].join('\n');
  for (const x of [s.seed.trim(), hex(s.who.trader.priv), hex(s.who.provider.priv)]) assert.equal(text.includes(x), false);
});
done();
