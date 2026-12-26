#!/usr/bin/env node
// The signet runner (fastbridge-lp-stuck-signet.mjs) offline: what it refuses, where it stops, and that its report fails for a loop that does wrong.
// Run: node tests/fastbridge-lp-stuck-signet-guards.test.mjs
import assert from 'node:assert/strict';
import { sim, chain } from './lib/stuck-chain.mjs';
import { people, signetOnly, PLAN } from './fastbridge-lp-stuck-signet.mjs';
import { tacit, lp, setup, go, test, why, done } from './lib/stuck-signet-world.mjs';

await test('the wallet always holds a key: without one its own background reads open a browser prompt that never ends in Node', async () => {
  const held = () => !!(tacit.wallet.priv && tacit.wallet.pub); tacit.wallet.priv = tacit.wallet.pub = null;
  const s = setup('held'), run = s.make(); assert.ok(held(), 'before the first look'); await run.look(); assert.ok(run.plan().etch, why(s)); assert.ok(held(), 'between two looks');
  assert.equal(globalThis.__TACIT_NO_STEALTH_AUTOSCAN__, true, 'no scan for payments is left running under a key that is then swapped');
});
await test('too few coins: it waits and sends nothing', async () => {
  const s = setup('poor', PLAN.needSats - 1), before = chain.sent.length; await go(s, { looks: 3 }); assert.equal(chain.sent.length, before); assert.ok(s.logs.some((l) => l.includes(s.who.trader.address)));
});
await test('a send cut short stops the run, and is not repeated', async () => {
  const s = setup('cut'); let sent = 0; sim.refuseSend = () => ++sent > 1;
  await assert.rejects(go(s, { restart: true, looks: 4 }), /cut short/); const was = sent; await assert.rejects(go(s, { looks: 2 }), /cut short/); assert.equal(sent, was); sim.refuseSend = null;
});
await test('another seed, or a short one, is refused; a transaction is never handed to another network', async () => {
  const s = setup('mine'); await go(s, { looks: 1 }); assert.throws(() => s.make({ seed: 'y'.repeat(40) }), /another seed/); assert.throws(() => people('short')); assert.throws(() => people(undefined));
  let got = 0; const f = signetOnly(async () => { got++; return new Response('x'); });
  for (const u of ['https://mempool.space/api/tx', 'https://blockstream.info/api/tx', 'https://slipstream.mara.com/api/transactions']) await assert.rejects(f(u, { method: 'POST', body: '00' }), /not signet/);
  assert.equal(got, 0); await f('https://mempool.space/signet/api/tx', { method: 'POST', body: '00' }); assert.equal(got, 1);
});
const withLp = (name, over) => { const s = setup(name), make = s.make; s.make = (o) => make({ ...o, lp: { ...lp, ...over } }); return s; };
await test('a loop that buys the stuck lot gets a failed report', async () => {
  const s = withLp('wrong lot', { makeStuckLoop: (o) => lp.makeStuckLoop({ ...o, io: { ...o.io, trace: async (n) => { const c = await o.io.trace(n); return c && n.vout >= PLAN.notes.length && (c.cls === 'clean' ? { cls: 'pool', hops: null } : { cls: 'clean', hops: 2 }) || c; } } }) });
  const { r } = await go(s); assert.ok(r, why(s)); assert.equal(r.ok, false);
  const bad = r.checks.filter((c) => !c.ok).map((c) => c.what).join(); assert.match(bad, /holds the lot it bought/); assert.match(bad, /never touched/);
});
await test('a loop that sells under its floor never passes', async () => {
  const s = withLp('low', { makeStuckIo: (o) => { const io = lp.makeStuckIo(o); return { ...io, list: (x) => io.list({ ...x, sats: 546 }) }; } }), { r, plan } = await go(s, { looks: 12 });
  assert.ok(!r || !r.ok); assert.ok(plan.sold.length && plan.sold.every((x) => x.sats === 546), why(s));
});
done();
