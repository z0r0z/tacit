# Starfish beta ETH solvency

[Solvency.lean](Solvency.lean) follows aggregate ETH obligations from empty
books through settlement, freeze and exodus. The model uses
[TacitBlocksV2.sol](../../src/TacitBlocksV2.sol) at
`18df60f57215585ec21bdb00e00256c12668ec95`. From this directory, with
[Lean 4.19.0](../lean/lean-toolchain), run

```sh
echo '5b31bf4c558990120d06c7d1ecae8038098113ce13130a8ef9b6de113980f857  ../../src/TacitBlocksV2.sol' | shasum -a 256 -c - &&
lean Solvency.lean
```

This standalone file leaves the historical source lock intact. CI does
not run it. The digest identifies the input to the handwritten model.

## What is proved

For every finite history of modeled steps, `solvent` gives the ETH
coverage inequality used by the [books invariant](../../test/TacitBlocksV2Invariant.t.sol).
One value unit is 10¹⁰ wei. Cash and totalOwed are already in wei.

```text
inChain = pool - exodusTaken
kept = (pendingIn + forcedEscrow) × UNIT + totalOwed
cash ≥ kept + inChain × UNIT
```

In particular, even if all pushes succeed, settlement can fund them.
`prefunded` derives the budget before using any payment outcome. In ETH
units, the amount scheduled is

```text
(funded deposits − their cost) + exits + migrations + fees taken
```

The block removes the entire funded amount from pending, adds only cost to
the pool and deducts exits and migrations. Only fees for entries taken
leave escrow. The proof allows any split of the schedule between successful
payments and fallback credit. `landing_budget` shows that the schedule
plus remaining reserves and old credit equals pre-landing backing. Cash and
backing both fall by exactly the successful payments. `slack_preserved`
shows the surplus over counted obligations cannot decrease across any step.

After freeze, `exodus_solvency` also proves

```text
issued ≤ exodusHeld
cash ≥ kept + (exodusHeld − issued)
```

These are alternative bounds on the same funds. Do not add the two pool
reserves together. The ghost counter issued tracks all exodus credits ever
created, including those already withdrawn. Each note receives its rounded
down share of the original allocation. The proof uses the actual cumulative
rounding inequality, including a separate zero-pool case. It allows the
reported pool at freeze to differ from the previously counted pool.

## Contract mapping

| Lines | Aggregate transition |
| --- | --- |
| 784–833 | A deposit adds cash and pending units. A reclaim removes both, including after freeze. |
| 942–970, 1016–1026 | Posting adds whole-unit escrow. A frozen refund moves escrow into credit. |
| 1089–1198, 1215–1229, 1288–1305 | Settlement applies deposit costs, exits, migrations and taken fees, then pays or credits. |
| 1310–1318 | A successful withdrawal removes both credit and cash. |
| 1359–1383 | Freeze limits remaining units to the smaller pool and reserves pending, owed and escrow before computing exodusHeld. |
| 1451–1493 | Each fresh note consumes remaining units and creates proportional credit. Skipped notes have no effect. |

`worked_history` constructs a concrete path through the relation with mixed
settlement, freeze, reclaim, forced refund, withdrawal and note exit.

## Limits

This is an accounting projection at call boundaries. It assumes decoded
ETH amounts, correct aggregation of the accepted lists and fee slices,
representable arithmetic and exact net transfer outcomes. It abstracts
away pricing, signatures, proofs, timing, queue identity and authorization.
For example, any refund bounded by frozen escrow is allowed in this model.
Solidity additionally requires an eligible queue entry. Likewise a
withdrawal can consume any covered aggregate credit here. Separate
recipient and queue properties are outside this theorem.

Other ETH inflows can be modeled as donations and reverted calls as
unchanged books. The proof does not establish that these steps exhaust
deployed EVM behavior, model callbacks or prove bytecode correspondence.
It does not import the other beta models or verify token solvency.
