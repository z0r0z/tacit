# TacitV2StableZap2 audit (and re-audit of the deployed TacitV2StableZap)

Scope: `src/TacitV2StableZap2.sol` (new, not deployed) and `src/TacitV2StableZap.sol` (deployed at
`0x0000000000016243148c63Bf552735cb4C57c562`, read from source, **not edited**).
Method: line-by-line read, mock unit tests, fuzz and invariant runs, and Foundry tests against a mainnet fork.
Static analysis: no slither, aderyn, mythril, halmos, echidna, medusa or solhint is installed on this machine.
The only analyzer available was `forge lint` (forge 1.5.1). It was run on both zaps and gave style notes only (see section 5).
Nothing here was run on a deployed `TacitV2StableZap2`: it has no address yet.

## 1. What `TacitV2StableZap2` does

One entry point, `depositStableWithPermit2`, takes USDe or BOLD (18 decimals) from the caller by Permit2 signature,
swaps to DAI, and deposits exactly `d.amount * UNIT` DAI into the chain (`TacitBlocksV2`). Any DAI above that goes to `d.refund`.

| Coin | Route |
|---|---|
| USDe | Curve ng pool `USDE_POOL`, coin 0 (USDe) to coin 1 (DAI), one swap |
| BOLD | `BOLD_POOL` coin 0 (BOLD) to coin 1 (USDC), then `POOL3` (Curve 3pool) coin 1 (USDC) to coin 0 (DAI) |

`quote(token, amountIn)` is the view the dapp subtracts its tolerance from. For BOLD it chains the two pools' own `get_dy` views.

## 2. Threat model

- **Caller** is untrusted. They may pass any `Deposit`, any `minDy`, any refund address.
- **Pools** (USDe/DAI, BOLD/USDC, 3pool) are third-party contracts. They may be thin, depegged, manipulated inside the same block,
  or (in the worst case) hostile. Their addresses are immutables checked at construction.
- **Permit2** is trusted for signature checking. A signature is bound to owner, spender, token, amount, nonce and deadline.
- **The chain** (`TacitBlocksV2`) is trusted only through what the zap verifies: it pulls exactly `d.amount * UNIT` DAI or reverts.
- **MEV searchers** can sandwich the swap. The only defense is the caller's floor.
- **Out of scope:** the chain's own logic, the Permit2 contract, the token contracts' upgrade risk (USDe, BOLD, USDC and DAI are as safe as their issuers).

## 3. Invariants and the test that checks each

| # | Invariant | Checked by |
|---|---|---|
| I1 | The zap holds no USDe, BOLD, USDC or DAI after any call (landed or reverted) | `TacitV2StableZap2InvariantTest.invariant_theZapHoldsNothingAndAllowsNothing` (2000 runs, depth 50, 100,000 calls), `afterInvariant` requires both landed and reverted calls happened; `testFuzz_depositEitherLandsExactlyOrRevertsCleanly` (4000 runs) |
| I2 | The zap leaves no allowance: USDe to USDE_POOL, BOLD to BOLD_POOL, USDC to POOL3, DAI to the chain | same invariant test and fuzz test |
| I3 | The chain receives exactly `d.amount * UNIT` DAI | `test_usdeDepositsExactDai`, `test_boldDepositsExactDaiThroughTwoHops`, fork `test_fork_usdeAtSeveralSizes`, `test_fork_boldAtSeveralSizes` |
| I4 | All surplus DAI goes to `d.refund` | `test_excessAboveTheDepositIsRefundedForBoth`, fork `test_fork_surplusAboveTheDepositIsRefunded` |
| I5 | The caller pays exactly `amountIn` (and nothing if the call reverts) | fuzz test; `test_aSizeBeyondThePoolsDepthRevertsAndMovesNothing` |
| I6 | The floor `minDy` is enforced on the final DAI (not on an intermediate leg) | `test_aWorsePriceThanTheFloorRevertsForUsde`, `test_aWorsePriceAtEitherHopOfBoldRevertsOnTheFinalFloor`, fork `test_fork_aFloorAboveTheLiveQuoteReverts` |
| I7 | A swap that returns less DAI than the deposit needs reverts, whatever `minDy` is | `test_swapShortOfTheDepositReverts` |
| I8 | A pool that ignores its own floor is still caught by the zap's own check | `test_aHostilePoolThatIgnoresItsFloorIsCaughtByTheZapsOwnCheck` |
| I9 | Only DAI deposits; only USDe or BOLD are accepted; refund cannot be the zap | `test_onlyDaiIsDeposited`, `test_onlyUsdeOrBoldAreAccepted`, `test_badRefundReverts`, fork `test_fork_wrongAssetAndTokenAndZeroAreRefused` |
| I10 | A Permit2 signature works once, for one caller, one token and one amount | `test_aSignatureCannotBeSpentByAnotherCaller`, `test_aSignatureIsSpentOnce`, `test_aSignatureForOneAmountOrTokenDoesNotCoverAnother`, `test_anExpiredSignatureIsRefused`, fork `test_fork_aSignatureIsBoundToItsSpenderAndCaller` |
| I11 | No reentrancy during a swap | `test_aPoolThatReentersTheZapIsRefused` (transient lock) |
| I12 | The pool wiring is right at construction (coin order, code at every address) | `test_constructorChecksEachPoolsCoins` |
| I13 | No owner, no admin, no upgrade, no payable function | by reading the source: none exists |

## 4. Risks and what covers them

**Reentrancy.** `depositStableWithPermit2` carries a transient-storage lock; a pool calling back in gets `Reentered` (I11). The chain's `deposit` is called last, after all swaps.

**Approvals left behind.** Every approval is for the exact amount about to be spent, and each is checked and cleared after the call that should have used it (I2). USDT-style tokens are handled by solady's `safeApprove`. No unlimited approval is ever given.

**Stranded tokens.** The zap measures DAI and USDC by balance difference, so tokens someone donates to the zap are never counted for or against a caller. They stay stranded (nobody can take them out, and nobody is hurt by them). Not a loss for users.

**Permit2 misuse.** The signature names this zap as spender, so a signature for any other contract cannot be spent here, and one for this zap cannot be spent by another caller (the zap pulls for `msg.sender` only). Tested in I10. The zap has no permit path for USDe or BOLD themselves, so there is no permit front-running to grief.

**Malicious or depegged pool.** Pools are fixed at construction. If one pays less than the floor the call reverts whole (I6, I8). If one is drained or manipulated, the worst a user suffers is a reverted call and the gas, not a loss. A pool that pays more than expected only produces a larger refund.

**Rounding and decimals.** USDe and BOLD have 18 decimals, DAI has 18, and the chain's value unit `UNIT` is read from the chain at construction. `base = d.amount * UNIT` uses checked arithmetic (an overflow reverts). The fuzz test covers odd input sizes; the fork tests cover 20, 500, 5,000 and 12,000 DAI.

**Sandwiching.** The zap cannot stop it. Only the caller's `minDy` bounds it, and the zap checks that against the final DAI. The dapp's job is to set a sensible tolerance; a caller who passes `minDy = 0` accepts any price.

**Floor on the final amount for BOLD.** The first BOLD swap uses a floor of 0 on purpose: only the final DAI matters, and the 3pool itself reverts below `minDy`, then the zap checks `got < minDy` again. A bad BOLD/USDC price on its own cannot lose funds unless it also drives the final DAI below the floor.

## 5. Findings

| ID | Severity | Finding | Status |
|---|---|---|---|
| Z2-1 | Informational | The contract enforces no depth limit. Curve pools do not revert on a size beyond their depth, they pay what they have. On a fork, 200,000 USDe quotes about 59,681 DAI (the whole DAI side of the pool). With `minDy = 0` the deposit still succeeds and the remainder is refunded. The caller's floor is the only guard. | Documented. The wallet adds a depth check (`stableRoom`, 75% of the pool's DAI, or its USDC for BOLD) that protects users who use the dapp. Test: fork `test_fork_aSizeBeyondThePoolsDepthFailsTheCallersFloor`. |
| Z2-2 | Informational | Donated tokens strand in the zap. | By design, no user funds are at risk. |
| Z2-3 | Informational | Permit2 is the only entry. USDe and BOLD have no direct permit path here. | By design. |
| Z2-4 | Informational | The live DAI deposit cap on the chain (1e13 units, about 100k DAI) limits real deposits (`OverCap()` above about 14.4k DAI headroom at the time of the fork run). That is the chain, not the zap. | Not a zap fault. |
| Z2-5 | Low (dapp side, not the contract) | The zap-out for BOLD uses two Curve calls and a USDC minimum of 1 (the wallet's intent check requires every output minimum above zero). If hop 1 pays exactly its floor there is no USDC dust and the run reverts whole and safe. | Documented in the wallet code. Not a loss path. |

No critical, high or medium finding. Nothing was changed in the contract as a result of this audit.

`forge lint` on `TacitV2StableZap2.sol`: only `mixed-case-function` (the Curve interface names `get_dy`) and informational notes.

## 6. Re-audit of the deployed `TacitV2StableZap`

Read from `src/TacitV2StableZap.sol`. Routes: USDC through Curve 3pool (EIP-2612 permit or Permit2), USDT through Curve 3pool (Permit2), USDS through one Uniswap V3 pool (Permit2).

| ID | Severity | Finding |
|---|---|---|
| Z1-1 | Informational | `depositUsdcWithPermit` passes over a failed permit (`try ... catch {}`) and then needs the caller's allowance to cover `amountIn`. A front-run permit by anyone only consumes the signature; the call still works on the resulting allowance. No loss, no grief beyond the one signature. |
| Z1-2 | Informational | `uniswapV3SwapCallback` pays the pool from the zap's own balance and is gated by `msg.sender == USDS_POOL`. The swap direction is fixed in the constructor, so the DAI side never owes tokens in the exact-input direction. The callback is not `nonReentrant` (it must run inside the locked call). An outside `swap` naming the zap as recipient calls back on its own caller, not on the zap. Sound as written. |
| Z1-3 | Informational | USDS has no minimum parameter on Uniswap V3, so the zap checks `got < minDy` after the swap. That reverts the whole call, including the Permit2 pull. Sound. |
| Z1-4 | Informational | The USDS/DAI pool is thin: on mainnet about 65 DAI and 62 USDS were in it when checked. Any size beyond that pays the caller less and relies on the caller's floor. A user setting `minDy = 0` through a custom client could lose value to price impact. The dapp's thin-pool guard (`usdsRoom`, the 2% under-par rule) blocks it for normal use. |
| Z1-5 | Informational | `forge lint` `unsafe-typecast` at `uint256(amount0Delta)` and `uint256(amount1Delta)` is guarded by `> 0`, safe. `int256(amountIn)` is not reachable with a value of 2^255 or more, because Permit2 must pull that many tokens first. |
| Z1-6 | Informational | Same stranding behavior for donated tokens as Zap2. |

No critical, high or medium finding. Not edited.

## 7. Tests run for this audit

- `forge test` with `FOUNDRY_FUZZ_RUNS=4000`, `FOUNDRY_INVARIANT_RUNS=2000`, `FOUNDRY_INVARIANT_DEPTH=50`: 41 tests passed, 0 failed, 0 skipped across five suites (the old zap's 17, Zap2's 21 and its invariant, and the new fuzz and invariant file covering the old zap's four routes: USDC permit, USDC Permit2, USDT, USDS).
- Fork suite `TacitV2StableZap2ForkTest` against the real pools: 7 passed.
- Both invariant tests assert the zap holds zero of every token and zero allowance after each call.

## 8. What was NOT exercised or could not be checked

- No deployed `TacitV2StableZap2` exists, so nothing ran against its real address.
- No static analyzer other than `forge lint` was available (no slither, aderyn, mythril, halmos, echidna, medusa).
- No formal proof.
- Sizes above 12,000 DAI were not run on the fork because of the chain's deposit cap.
- The hostile-pool and reentrancy cases use mocks, not real hostile pools.
- The old zap's USDC permit path and the USDS route were fuzzed with mocks; the USDS fork route was not re-run here beyond what existed before.
- Gas costs were not optimized or measured against a budget.
- No review by anyone other than the author of this file.
