# Option C · Price recovery and limit outstanding exposure

A provider should accept pool-exit or long-history TAC only when it has a fresh recovery bid that covers the proposed fill and room under a gross TAC inventory cap. Price the fill at the largest applicable haircut, add the fixed recovery cost and a configured slippage reserve, round the surcharge up, and refuse if the effective surcharge exceeds the provider's ceiling. Missing or unread lineage fails closed. Clean TAC flows through the normal pricing path.

## Provider integration

Enable the policy through the browser provider's programmatic settings, for example:

```js
await provider.start({
  settings: {
    stuckTac: {
      exposureCap: '50000000000', // 500 TAC
      existingExposure: '0',
      maxFeeBps: 400,
      reserveBps: 25,
      fixedCost: '30000000', // 0.30 TAC
      bids: {
        'long-history': { haircutBps: 50, capacity: '50000000000', expiresAt },
        'pool-exit': { haircutBps: 200, capacity: '50000000000', expiresAt },
      },
      reconciledSwapIds: [],
    },
  },
});
```

Set `expiresAt` to the actual bid expiry in Unix seconds. Bid size is shared conservatively across outstanding accepted amounts. Existing off-policy inventory counts through `existingExposure`. The screens accept only the two supported stuck classes and traceable TAC. The provider quotes the highest enabled class for the existing boolean lineage request, then checks the actual lock before acceptance. The surcharge travels in a stored quote with the existing quote-ID format. The offer admission queue serializes checking exposure and persisting accepted swaps for one running provider instance. Quotes themselves make no promise of recovery capacity, so an offer can be refused if recovery changes after the quote.

Exposure comes from the persistent swap journal. Confirmed refunds free it. For a completed swap, add the swap ID to `reconciledSwapIds` after confirming recovery. Use one accepting provider per store, and keep the swap journal. The implementation uses operator-supplied bid snapshots and does not reserve or execute the external bid. Disable acceptance when there is no verified route to recovery.

## 100 bridge comparison

Start with 10,000 TAC in Ethereum lending capacity. Process 100 fills of 100 TAC each, with 95 clean fills, three long-history fills, and two pool-exit fills. Assume the three long-history fills cost 50 bps each to recover, the two pool exits cost 200 bps each, and each stuck fill costs an additional 0.30 TAC. Assume clean fills return at par and stuck fills recover before another stuck fill arrives. Existing bridge fees and costs are held equal.

| Policy | Ethereum capacity after 100 fills | Bitcoin TAC awaiting recovery |
| --- | ---: | ---: |
| Accept all, no recovery | 9,500 TAC | 500 TAC |
| Recover stuck TAC without a surcharge | 9,993 TAC | 0 TAC |
| Cover recovery cost and include a 25 bps reserve | 10,001.25 TAC | 0 TAC |

The mix and rates are illustrative. If bids disappear, the policy rejects new stuck fills and the exposure cap limits the amount already committed. A fresh bid can still vanish before recovery. Limits bound exposure, while fees cover the estimated recovery cost. A whole-fill surcharge can overprice mixed inputs when only a portion is stuck.

## Verification

Run `node --test tests/stuck-tac-policy.test.mjs`. The tests cover pricing, rounding, capacity and stale bids, missing lineage, fee ceilings, reservation arithmetic, and the 100-fill example. The prototype has no chain or network calls. The offline tests exercise the quote and screening callbacks and replay exposure from serialized swaps. Browser and chain execution, bid execution, and concurrent operation across separate provider instances were not tested. No daemon or provider settings UI is included.

[Official bounty brief](https://github.com/z0r0z/tacit/blob/main/docs/STUCK-TAC-BOUNTY.md)
