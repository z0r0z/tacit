# Pricing stuck TAC from settled recovery lots

A 1:1 TAC fast bridge LP can set `"recoveryReceipts": "recovery-receipts.json"` in its daemon config. The path is relative to that config. The LP charges its usual fee for clean TAC. For a long history or a shielded pool exit, it adds a fee based on how much lendable TAC the LP actually recovered from comparable Bitcoin lots. The wallet sends only the class at quote time and checks its selected notes again before locking. The LP independently checks the locked inputs before funding the swap.

## Operator inputs

The daemon reads the local file at startup. Restart to load newly reconciled lots. Times are Unix seconds and amounts are decimal strings in pool units (100,000,000 per TAC).

```json
{
  "policy": { "maxAgeSecs": 604800, "minReceipts": 2, "marginBps": 50, "maxBps": 450 },
  "receipts": [
    { "id": "lot-7", "kind": "pool-exit", "closedAt": 1796256000,
      "originalUnits": "10000000000", "netRecoveredUnits": "9700000000" }
  ]
}
```

Record each closed lot once, including write-offs, with a class of `long` or `pool-exit`. Deduct all costs, including the TAC value of fees paid in other assets. Use zero or negative net proceeds when appropriate. Each class needs enough fresh lots between one and two times the quoted amount. The surcharge covers the largest observed **absolute** loss divided by the quoted amount, rounded up, plus the margin (at least one basis point for a risky quote). Above the ceiling or with insufficient evidence, the LP declines that class. A mixed lock needs both classes and pays the higher rate. Unclassified inputs cannot obtain a recovery quote.

## Inventory after ten requests

The offline replay starts with 10,000 Ethereum TAC and requests 100 TAC every minute. Each accepted lot settles 150 seconds later. Four synthetic 100-TAC receipts return 100 and 99 TAC for long histories, and 98 and 97 for pool exits. The total fees are 0.3% for clean, 1.8% for long, and 3.8% for exits. The comparison LP charges 0.3% throughout.

| Scenario | Filled / requested | Lendable after request 10 | Pending Bitcoin face value | Lendable after all settlements |
|---|---:|---:|---:|---:|
| Ordinary fee | 10/10 | 9,692 | 300 | 9,987 |
| Recovery pricing | 10/10 | 9,712 | 300 | 10,007 |
| Ordinary fee, one exit written off | 10/10 | 9,595 | 300 | 9,890 |
| Recovery pricing, same write-off | 8/10 | 9,710.4 | 200 | 9,908.4 |

Once the write-off settles and enters the sample, only further pool exits lose their quotes. A cold start with no receipts fills the two clean requests and finishes at 10,000.6 TAC. Reproduce the figures with Node 22.

```sh
node --test tests/fastbridge-lp-recovery-replay.test.mjs
node fastbridge-lp/stuck-recovery.mjs recovery-receipts.json 10000000000
```

The replay assumes users accept quoted fees and reconciled receipts become available before subsequent quotes. Slow or missing losses can understate the surcharge. The ceiling limits the fee per quote, not aggregate inventory exposure. The lineage test replays a recorded mainnet pool exit and its child through the daemon reader and local reflection worker. Direct exit recognition needs the updated worker. Live demand, realized recovery proceeds, and funded chain settlement have not been tested.
