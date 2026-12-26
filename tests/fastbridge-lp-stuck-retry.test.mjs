#!/usr/bin/env node
// The stuck TAC loop when a purchase goes wrong, offline (lib/stuck-daemon.mjs): its second transaction refused, the private route down, the sale changed after it was priced.
// Run: node tests/fastbridge-lp-stuck-retry.test.mjs   (needs jsdom, as the other wallet tests; the wallet is loaded by worker-relay/src/lib/btc-pool-transparent.js)
import assert from 'node:assert/strict';
import { sim, hex, rev, chain, follow } from './lib/stuck-chain.mjs';
import { TAC, tacit, person, note, fund, sell, provider, turn, test, refuse, TOTAL, cycle, done } from './lib/stuck-daemon.mjs';

await test('the second transaction of a purchase is refused: the purchase is tried again later, and is paid for once', async () => {
  let no = 1, seen = 0;
  const { p, lot } = await cycle({ name: 'refused', route: 'followed', before: (x, l) => { const k = rev(l.txid); refuse((h) => { if (!h.includes(k) || !h.includes(hex(x.who.pub))) return false; seen++; return no-- > 0; }); } });
  refuse(null);
  assert.equal(TOTAL(p), 600n * TAC); assert.ok(seen >= 2, 'the refusal was never met');
  const st = await p.state(); assert.equal(st.totals.boughtTac, String(600n * TAC)); assert.equal(st.late.length, 0);
  assert.equal(st.spent, 600 * 1800 + 2 * 10_000, 'one price, and a fee reserve for each try');
  const buys = [...chain.txs.values()].filter((t) => t.hex && t.vin.some((i) => i.txid === lot.txid)); assert.equal(buys.length, 1);
});
await test('the private route is down: nothing is bought or sent for it, and the purchase is made when it is back', async () => {
  tacit.bridgeUx().forgetKeys?.();
  let looks = 0, after = 0, early = null;
  const { p, lot } = await cycle({ name: 'route', route: 'followed', tick: (x) => {
    if (looks < 25 && after < 3 && x.p.took.every((t) => chain.spends.has(`${t.txid}:0`))) { looks++; if (x.p.alerts.some((a) => /locked coins/.test(a.error))) after++; sim.routeDown = true; return true; }   // everything is sold: the loop could buy now
    if (sim.routeDown) { early = chain.spends.has(`${x.lot.txid}:0`); sim.routeDown = false; }
  } });
  assert.equal(after, 3, 'it never tried to buy'); assert.equal(early, false); assert.ok(p.alerts.some((a) => /locked coins/.test(a.error)), 'it says why: ' + JSON.stringify(p.alerts.map((a) => [a.msg, a.error]))); assert.equal(TOTAL(p), 600n * TAC); assert.ok(chain.spends.has(`${lot.txid}:0`));
  assert.ok([...sim.carried].some((x) => /scripthash/.test(x)) && [...sim.carried].some((x) => /keeper\/rpc$/.test(x)), 'the key\'s own reads went by the route');
});
await test('a sale that changed after it was priced is not signed for', async () => {
  const seller = person('changed-seller'), buyer = person('changed-buyer'); for (let i = 0; i < 8; i++) fund(buyer, 500_000);
  const lot = note(seller, 600); follow(lot); await sell(seller, lot, 1700);
  const p = await provider('changed', { stuck: [100, 100, 100, 100, 100, 100, 100] });
  sim.changed = (s) => (s.asset_outpoint.txid === lot.txid ? { ...s, min_price_sats: s.min_price_sats + 100_000 } : s);
  for (let i = 0; i < 24; i++) await turn(p, { buyer: i % 2 ? buyer : null });
  sim.changed = null;
  assert.ok(!chain.spends.has(`${lot.txid}:0`)); assert.ok(p.alerts.some((a) => /not the one that was looked at/.test(a.error)));
  const st = await p.state(); assert.equal(st.spent, 0); assert.equal(st.buy, null);
});
done();
