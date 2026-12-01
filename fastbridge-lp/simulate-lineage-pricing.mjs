// Offline, deterministic accounting only: never connects to a chain, signs, or sells a note.
// node fastbridge-lp/simulate-lineage-pricing.mjs
import assert from 'node:assert/strict';
import { makeLineagePricing } from '../dapp/fastbridge-lineage-pricing.js';
const U = 100000000n, G = 100n * U, START = 10000n * U;
const cfg = { haircutBps: { clean: 0, long: 1000, pool: 2500 }, costUnits: String(U / 10n), marginBps: 30 };
const policy = makeLineagePricing(cfg, async () => new Map());
const fmt = n => { const sign = n < 0n ? '-' : ''; const a = n < 0n ? -n : n; return sign + (a/U) + '.' + String(a%U).padStart(8, '0'); };
const rows = [];
for (const count of [0, 10, 100]) {
  let legacy = START, priced = START, clean = 0n, stuck = 0n, recovery = 0n, costs = 0n, stressRecovery = 0n;
  // 80% clean, 10% long, 10% pool-origin. Assume immediate take/burn are supported, no extra splits.
  for (let i = 0; i < count; i++) {
    const kind = i%10 === 8 ? 'long' : i%10 === 9 ? 'pool' : 'clean';
    const old = G - G*30n/10000n - U/10n;
    const payout = policy.maxPayout(G, kind);
    assert.ok(legacy >= old && priced >= payout, 'scenario has enough actual EVM inventory');
    legacy -= old; priced -= payout; costs += U/10n;
    if (kind === 'clean') clean += G;
    else {
      stuck += G;
      recovery += G*(10000n-BigInt(cfg.haircutBps[kind]))/10000n;
      stressRecovery += G/2n; // market recovers only 50%, worse than the operator assumed
    }
  }
  const assetValue = clean + recovery;
  rows.push({ bridges: count, legacyEvm: fmt(legacy), pricedEvm: fmt(priced), cleanBitcoin: fmt(clean), stuckBitcoinFace: fmt(stuck), assumedStuckRecovery: fmt(recovery), costs: fmt(costs),
    legacyModelNet: fmt(legacy+assetValue-costs-START), pricedModelNet: fmt(priced+assetValue-costs-START),
    pricedStressNet: fmt(priced+clean+stressRecovery-costs-START) });
}
console.log(JSON.stringify({ assumptions: cfg, grossTacPerBridge: fmt(G), startingEvmTac: fmt(START), rows }, null, 2));
