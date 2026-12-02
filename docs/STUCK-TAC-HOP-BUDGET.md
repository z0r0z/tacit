# Stuck TAC: do not build the lock that makes a burnable note unburnable

Reward address: `0xccE56f9D3820a920cC4f6ca1be0dE9aDbDaEE917`

A fast-bridge take is two confidential transfers before the provider holds anything. The holder locks its notes (`lockTransfer` in `dapp/adaptor-btc-tx.js`) and the provider claims that lock into its own wallet (`claimTransfer`). Each is one hop of the burn proof. The page burns a note of at most 255 hops (`MAX_HOPS_SOURCE` in `dapp/burndep-ux.js`). The guest refuses a provenance blob of more than 256 transfers (`ncx > 256` in `contracts/sp1/confidential/cxfer-core/src/burn_deposit.rs`). The page's own limit is the one a provider's bridge-home actually runs.

The page treats a source note of 255 hops as followed (`hops <= 255` is `traced`). After the lock and the claim the provider holds 257 hops, and the page will not burn it. A note of 254 hops becomes 256, which the proof would accept and the page will not. A note of 253 hops becomes 255, which the page still burns. Two notes of 200 hops, spent in one lock, become one note of up to 402 hops when the histories do not overlap: the proof counts the transfers in the whole history, and a split does not reset a count. A note the proof can follow, spent in the same lock as a pool exit (`0x6d`) or a history already past 255, becomes a note the proof cannot follow. The followable value is stuck with the rest.

`dapp/fast/hop-budget.js` classes a verdict and judges the notes a lock would spend. `begin` in `dapp/fast/wire.js` runs that judgment before anything is locked, for a provider that screens and for one that takes any TAC.

- **direct** (254 or 255 hops). The holder can still burn it. The lock is not built. The fast bridge is not offered as a way around the regular bridge.
- **split.** Each counted note would survive the two hops alone, and the sum of their hop counts would not. They are not spent in one lock. When a verdict carries `txids`, the count is the size of the union, so notes that share their history still lock together.
- **poison.** A followable note is not spent in the same lock as a pool exit or a history already past 255. The exit, on its own, is still offered to a provider that takes any TAC.
- **over** (more than 255 hops) stays the provider's rule. This does not price it and does not refuse it.
- A **tracked** verdict carries no hop count, so it is not refused. An unread history stops the lock.

The check is on the page, before the lock. Refusing the same lock from the provider after it is confirmed would refund through another transfer and can stick the holder's change. `lineageScreen` is unchanged for that reason.

## What a provider holds

Units are pool units (10^8 to the TAC). The provider starts with 10,000 TAC and bridges 100 times, 100 TAC at a time, at 30 bps. Ninety bridges spend a note of at most 253 hops. Five spend a note of 255 hops. Five spend two notes of 200 hops that the amount needs together. No pool exits in this run. These five-and-five counts are a worked example, not a count of mainnet notes. The brief's count is a different set: on 2026-11-22, 230 of 4,546 unspent notes were already over the history limit, and pool exits were not in that count.

| | lendable | stuck | bridges taken |
|---|---:|---:|---:|
| Without the budget | 9,030 | 1,000 | 100 |
| With the budget | 10,027 | 0 | 90 |

Without it, the ten bad locks are taken. The provider pays 997 TAC and holds 1,000 TAC it cannot burn. The ninety good locks return home and leave the 27 TAC of fees. With it, those ten locks are not built. The holder still has the five 255-hop notes, which the regular bridge can burn, and the ten 200-hop notes, which each fit in a lock of their own (202 hops). The provider's lendable balance is the 10,000 it started with plus the 27 TAC of fees.

An exit is still taken. Five more bridges of 100 TAC that are pool exits, on top of the same ninety, leave the provider 500 TAC stuck and 9,528.50 TAC lendable. The fee on an exit does not bring it home.

A lock that mixed 90 TAC the proof follows with 10 TAC from a pool exit used to stick all 100. The budget does not build that lock. Bridging the two notes separately, the exit to a provider that takes any TAC and the rest to anyone, leaves 10 TAC stuck instead of 100, and the 90 comes home.

## Assumptions

The hop count the trace returns is the number of transfers in the provenance, which is the `ncx` the guest bounds. The lock and the claim are each one such transfer. A tracked note's own depth is unknown here, so a lock that spends one is judged on the counted notes only. Without `txids`, a combination is refused when the sum of the hop counts plus two exceeds 255, which is exact when the histories are disjoint and stricter when they overlap.

## Risks, and what was not tested

No Bitcoin was signed or broadcast, and no note was read from a live explorer. The classes were checked against the verdicts the page already produces, not against a mainnet trace. A tracked note that is itself near 255 hops can still be combined with another note and go over the cap, because the verdict does not carry the count. The split path (`sweepOffer`) is unchanged: it asks only providers that take any TAC and does not look at hops, so a direct note can still be put in a part. A provider opened with no history reader is unchanged. Nothing in the pool, the verifying key, or a deployed contract is touched. Ads and quotes gain no field.
