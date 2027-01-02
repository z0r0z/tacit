#!/usr/bin/env node
// The stuck TAC loop (fastbridge-lp/lib/stuck.mjs, stuck-live.mjs) through whole cycles, offline: notes a provider took, sold with a real presigned sale, the proceeds spent by a real
// purchase, and the bought note sent into the real bridge (lib/stuck-daemon.mjs).
// Run: node tests/fastbridge-lp-stuck-cycle.test.mjs   (needs jsdom, as the other wallet tests; the wallet is loaded by worker-relay/src/lib/btc-pool-transparent.js)
import assert from 'node:assert/strict';
import { chain } from './lib/stuck-chain.mjs';
import { TAC, settings, test, TOTAL, cycle, done } from './lib/stuck-daemon.mjs';

for (const [route, restart] of [['followed', false], ['traced', false], ['traced', true]]) await test(`a whole cycle, the bought note ${route} by the bridge${restart ? ', with a restart after every look' : ''}`, async () => {
  const { p, buyer, lot, bad } = await cycle({ name: route + restart, route, restart });
  assert.equal(TOTAL(p), 600n * TAC, 'the lot did not come home: ' + JSON.stringify({ stages: p.bridges().map((r) => [r.stage, r.lastError?.message]), alerts: p.alerts.slice(-3), st: await p.state() }, (k, v) => (typeof v === 'bigint' ? String(v) : v)).slice(0, 1800));
  assert.ok(chain.spends.has(`${lot.txid}:0`) && !chain.spends.has(`${bad.txid}:0`), 'the cheaper lot the bridge cannot carry is left alone');
  for (const t of p.took) { const by = chain.spends.get(`${t.txid}:0`); if (by) assert.ok(chain.txs.get(by).vout[1].value >= 100 * settings.floor, 'sold under the floor'); }
  assert.ok(buyer.bought >= 600n * TAC);
  console.log(`      sold ${buyer.bought / TAC} stuck TAC, brought home ${TOTAL(p) / TAC}; alerts ${p.alerts.length}`);
});
done();
