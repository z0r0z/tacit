# Settlement payouts and fallback credit

[Payouts.lean](Payouts.lean) models one asset at a time in base units, after
the contract has prepared the payout list. It covers the accounting effects
of the payout loop and withdrawal in [TacitBlocksV2.sol](../../src/TacitBlocksV2.sol)
at `18df60f57215585ec21bdb00e00256c12668ec95`.

Use Lean 4.19.0 as specified in [lean-toolchain](../lean/lean-toolchain).
Run these checks from this directory. The historical Lean workflow does
not run this standalone file.

```sh
echo '5b31bf4c558990120d06c7d1ecae8038098113ce13130a8ef9b6de113980f857  ../../src/TacitBlocksV2.sol' | shasum -a 256 -c - &&
lean Payouts.lean
```

## Recipient accounting

Each event names a recipient. A push carries an amount. A pull withdraws
that recipient's entire credit, regardless of who called withdraw. The
model records cumulative transfers in a separate field called paid.

| Contract | Net effect |
| --- | --- |
| Payout loop and _payOrCredit, lines 1186–1229 | Zero does nothing. Successful payment reduces cash without disturbing old credit. A dead end or failed push adds the amount to both recipient and aggregate credit. |
| withdraw and _pay, lines 1310–1340 | Successful withdrawal clears the recipient's credit, reduces totalOwed and pays the same amount. A rejected or reverted withdrawal leaves the original books intact. |

For any sequence, `recipient_history` proves each recipient's paid plus
outstanding amount grows by exactly the pushes addressed to them. This
counts repeated entries separately. `other_recipient` proves a single
operation cannot change another recipient's paid or outstanding amount.
`no_replay` shows that after a successful withdrawal, subsequent calls
cannot pay that credit again, even with intervening operations, provided
no new positive push is addressed to that recipient. The mixed example
includes two failed pushes to one address, a successful push, a reverted
withdrawal, a retry, a repeat withdrawal and a dead-end recipient.

## Funding assumptions and result

Use a duplicate-free roster covering all recipients with initial credit
and every event destination. Assume initial totalOwed equals the sum of
credits over that roster. Prefund the scheduled pushes alongside existing
credit and a nonnegative reserve for unrelated obligations.

Under these premises, `backed_step` preserves coverage at each step and
`backed_history` proves all three final accounting identities.

```text
totalOwed = sum of recipient credits
cash = totalOwed + unrelated reserve
cash + sum of cumulative transfers = its initial value
```

The per-recipient arithmetic alone does not establish funding. Use it
together with the backing results. An actual history must supply the funding
premise. The model permits arbitrary sequential interleavings and does not
assert that pulls can occur inside a landing.

## Scope

This handwritten model takes the recipient, amount, dead-end classification
and transfer result as inputs. It assumes a valid asset, representable
arithmetic, exact transfers on success and no net transfer on failure.
It treats a failed pull as transaction rollback and assumes no unrelated
balance changes. It does not verify list construction, recipient selection,
token behavior, gas, callbacks, storage layout, cross-asset interactions,
the origin of the payout budget or deployed bytecode. No claim is made
that every credit can be withdrawn. The contract rejects dead-end recipients.
