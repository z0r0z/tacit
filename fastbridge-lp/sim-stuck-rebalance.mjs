#!/usr/bin/env node
// Deterministic offline simulation comparing a fast-bridge TAC provider's Ethereum-side lendable TAC and
// stranded stuck Bitcoin TAC after N bridges, with and without the stuck-TAC rebalance loop.
//   node fastbridge-lp/sim-stuck-rebalance.mjs

import { simulateProviderBridges } from './lib/stuck-rebalance.mjs';

function printTable(title, opts) {
  console.log(`\n=== ${title} ===`);
  const res = simulateProviderBridges(opts);
  const rows = [res.baseline, res.deskOnly, res.reversePlusDesk, res.floorBreach];
  console.log(
    'scenario'.padEnd(14),
    'endEthTAC'.padStart(11),
    'ethDelta'.padStart(11),
    'stuckHeld'.padStart(11),
    'revHeld'.padStart(9),
    'rebalanced'.padStart(11),
    'haircut'.padStart(9),
    'floorRef'.padStart(9),
  );
  console.log('-'.repeat(92));
  for (const r of rows) {
    console.log(
      r.scenario.padEnd(14),
      String(r.endEthTac).padStart(11),
      String(r.ethDeltaTac).padStart(11),
      String(r.stuckHeldTac).padStart(11),
      String(r.reverseHeldTac).padStart(9),
      String(r.totalRebalancedTac).padStart(11),
      String(r.totalHaircutTac).padStart(9),
      String(r.floorRefusals).padStart(9),
    );
  }
}

printTable('N = 100 bridges x 100 TAC (start 10,000 ETH TAC; 5.06% long + 3.0% pool-exit = 8.06% stuck; floor 150 bps)', {
  bridges: 100, bridgeAmountTac: 100, startEthTac: 10000, longHistoryShare: 0.0506, poolExitShare: 0.03,
});
printTable('N = 250 bridges x 100 TAC (start 10,000 ETH TAC; 8.06% stuck; floor 150 bps)', {
  bridges: 250, bridgeAmountTac: 100, startEthTac: 10000, longHistoryShare: 0.0506, poolExitShare: 0.03,
});
printTable('N = 500 bridges x 100 TAC (start 10,000 ETH TAC; 8.06% stuck; floor 150 bps)', {
  bridges: 500, bridgeAmountTac: 100, startEthTac: 10000, longHistoryShare: 0.0506, poolExitShare: 0.03,
});
printTable('Stress: N = 250 bridges x 100 TAC (20% stuck rate: 12% long + 8% pool-exit; floor 150 bps)', {
  bridges: 250, bridgeAmountTac: 100, startEthTac: 10000, longHistoryShare: 0.12, poolExitShare: 0.08,
});
