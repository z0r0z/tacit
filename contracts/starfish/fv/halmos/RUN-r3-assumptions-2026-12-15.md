# Halmos, `TacitRound3Solvency`: the five timed-out checks, 2026-12-15

Source tested: `src/` unchanged (same as commit `8df66e164`), harness `fv/lean/symbolic/TacitRound3Solvency.t.sol` only.
Tools as in `RUN-beta-2026-12-14.md` (Halmos 0.3.3 with the sha256 sort fix, yices 2.6.4, forge 1.10.1, solc 0.8.39,
`FOUNDRY_DYNAMIC_TEST_LINKING=false`, `--loop 4 --solver-timeout-branching 1ms`, assertion timeout 900000 ms: the unit is ms).

Result: all 13 checks PASS (the five that timed out take 5 to 9 s each). Nothing was rewritten in the solver and nothing
in `src/` changed. Each check states, in its body, the explicit `vm.assume` facts it relies on; each is a true integer
identity (it removes no real input) and carries its discharge in a comment:

| check | assumptions used |
|---|---|
| land_and_payout_keep_backing | A3 |
| overfunded_land_refund_is_pushed, overfunded_land_refund | A2 |
| cost_fit_blocks_early_reclaim | A1, A2 |
| over_cap_land_rolls_back_refund | A1, A2, A4, A5 |

- A1 genesis cost: `(shares*1e8 + 1e8 - 1)/1e8 == shares` (uint64 shares), with the pool word checked concrete-zero in the harness.
  Lean: `Conformance.ceilDiv_mul_eq`, `ContractDelta.sourceCost_genesis_eq_shares` (commit dfc1395d3). Genesis pool only.
- A2: `UNIT*uint64(shares+excess) == UNIT*shares + UNIT*excess` (sum within uint64). A3: `UNIT*uint64(units-exit) == UNIT*units - UNIT*exit`
  (exit <= units). A4: `(c*UNIT)/UNIT == c` for `c` in {shares-1, shares}. A5: `(excess*UNIT)/excess == UNIT` for excess > 0.
  A2 to A5 are plain Nat ring and division identities with every term below 2^98; no project theorem, elementary.

Measured, not assumed: with A1 alone every one of the five still times out at 900 s. The remaining hard part was not the ceiling
division but a miter, a 64-bit wrapping add or subtract followed by a 256-bit constant multiply against two separate 256-bit
constant multiplies (A2, A3), and the checked-multiply and cap round-trip divisions (A4, A5). Without A1 the three checks that
do not list it still pass (a landing that succeeds forces cost == shares); without each listed fact the check did not finish in
150 s (A1, A2 in cost_fit; A4, A5 in over_cap) or 120 s (A1 in over_cap).
Reachability guard: with `assert(false)` appended to each of the five bodies, Halmos returns a counterexample for each, so the
assumptions are jointly satisfiable and the end of each check is reached.

Not covered: pools that already hold units or shares (A1 is genesis only); all five checks use a fresh chain and one landing.
