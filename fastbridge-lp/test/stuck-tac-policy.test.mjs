import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyTacNote,
  evaluateStuckTacQuote,
} from "../lib/stuck-tac-policy.mjs";
import {
  StuckTacRebalanceLoop,
  simulateNBridges,
} from "../lib/stuck-tac-rebalance.mjs";

test("classifies 255 transfers as clean, >255 as long_history, and 0x6d as pool_exit", () => {
  assert.equal(classifyTacNote({ amount: 10, transferCount: 255, exitOpcode: null }), "clean");
  assert.equal(classifyTacNote({ amount: 10, transferCount: 256, exitOpcode: null }), "long_history");
  assert.equal(classifyTacNote({ amount: 10, transferCount: 3, exitOpcode: "0x6d" }), "pool_exit");
});

test("quote never drops below configured floor price", () => {
  const quote = evaluateStuckTacQuote(
    { amount: 50, transferCount: 10, exitOpcode: "0x6d" },
    1.0,
    {
      floorPriceRatio: 0.92,
      classHaircutBps: { clean: 0, long_history: 500, pool_exit: 3000 },
    }
  );
  assert.equal(quote.accepted, true);
  assert.equal(quote.quotedPrice, 0.92);
});

test("rebalance loop skips sale and emits alert when orderbook bid is below quoted floor", async () => {
  const loop = new StuckTacRebalanceLoop({ config: { dryRun: true } });
  const res = await loop.runCycle({
    nowMs: 1_700_000_000_000,
    referencePrice: 1.0,
    orderBookBestBid: 0.7,
    btcNotes: [{ id: "n1", amount: 100, transferCount: 300, exitOpcode: null }],
  });

  assert.equal(res.status, "ok");
  assert.equal(res.processed.length, 0);
  assert.equal(res.skipped[0].reason, "bid_below_quoted_floor");
  assert.equal(res.alerts.length, 1);
});

test("N-bridge simulation reflects expected stuck balance and reusable ETH capacity", () => {
  const without = simulateNBridges({
    nBridges: 100,
    lendAmountPerBridge: 100,
    stuckProbability: 0.05,
    withPolicyAndRebalance: false,
  });

  const withRule = simulateNBridges({
    nBridges: 100,
    lendAmountPerBridge: 100,
    stuckProbability: 0.05,
    withPolicyAndRebalance: true,
  });

  assert.equal(without.stuckBtcTac, 500);
  assert.equal(withRule.stuckBtcTac, 0);
  assert.ok(withRule.reusableEthCapacity > without.reusableEthCapacity);
});
