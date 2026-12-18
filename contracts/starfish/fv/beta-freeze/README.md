# Beta freeze timing

This standalone Lean 4.19.0 model covers the first two guards of
`freeze(s, i)` in [TacitBlocksV2.sol](../../src/TacitBlocksV2.sol) at
`a3fc2b0ed225b1fd05fd8c2707cc690d5e6efb06`. Run from this directory with
the toolchain named in [lean-toolchain](../lean/lean-toolchain).

```sh
echo '5b31bf4c558990120d06c7d1ecae8038098113ce13130a8ef9b6de113980f857  ../../src/TacitBlocksV2.sol' | shasum -a 256 -c - &&
lean Freeze.lean
```

The source hash identifies the reviewed input. The model is handwritten.
It does not change the historical round-five target, lock or claims.

## What opens the time gate?

For a fixed snapshot, clamp the requested index to at least the queue head.
An already frozen chain or an index beyond the last entry always fails.
For an unserved entry, let D be its posting time plus FORCE_DELAY plus 30 days.
The theorem `exact_boundary` proves that the first eligible second is

- D if a pass-over run is active, the head has reached runFrom and the entry
  became overdue strictly before lastSkipped plus 30 days.
- Otherwise, max(D, min(D + stored lag, lastLanded + 8 days)).

This follows from the executable guard, modeled on lines 1359–1361 and
1391–1400. The age floor survives from round five. The old unconditional
deadline does not. In particular, the inactivity clock can change the answer
before lag expires. A landing can also change the snapshot.

## Proof scope

- `nextLag` models lines 977–985 for a new index at or above the head.
  `unpack` uses division and remainder for the low 40 bits and bits 71–95.
  It assumes the additive representation of the disjoint fields at line 967.
  The time and fee must fit 40 and 31 bits respectively. The poster is a
  160-bit address in Solidity. The model uses natural numbers and assumes
  representable Solidity arithmetic. It does not prove EVM bitwise semantics.
- `posted_bound` derives the 335-day lag cap and therefore sufficiency
  365 days after the force delay for a still-pending selected posting on a
  live chain. It assumes the stored word has the stated form. No history
  invariant, successful transaction or eventual freeze is asserted.
- The final examples use [flood test](../../test/TacitBlocksV2Flood.t.sol)
  timing inputs for the 100-entry burst prefix and 300-entry inactivity case.
  The pass-over example uses synthetic snapshots to check strict inequality
  and the runFrom boundary. These examples do not execute Solidity.
- State authentication, callbacks, payout accounting, the validity of input
  storage, and correspondence to deployed bytecode are outside this proof.
