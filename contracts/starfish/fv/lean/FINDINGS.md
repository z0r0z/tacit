# Round-two findings and model boundaries

Tacit `c04d14c19557d446b238364cfff8e128645e3aea`; Ziren `7b8ba2963f8388ffa4d563ad05360007eb374665`. Production source is unchanged by this package. The items below concern proof scope, parameter accounting, and documentation; no production funds-loss vulnerability is established.

## R2-1 — TAC replacement needs a currency-aware financial projection

**Location:** [TacitBlocksV2.sol:643–650](https://github.com/z0r0z/tacit/blob/c04d14c19557d446b238364cfff8e128645e3aea/contracts/starfish/src/TacitBlocksV2.sol#L643-L650); round-one `Tacit/Contract.lean` cash/ghost bookkeeping and `Step.other`.

**Property that fails in the proposed model connection:** treating `switchTac` as an unchanged-cash `Step.other` while `book.cash` means holdings of the active TAC token.

**Concrete arithmetic example:** liabilities total 100 base units; the old token balance is 110 after a 10-unit donation. The source creates 100 replacement tokens for the contract and leaves the old 110 tokens there. Active-token cash becomes 100, whereas `Step.other` would retain 110. This is a currency projection mismatch, not a transfer of the old excess to an attacker.

**Suggested model fix:** track physical balances and funding histories by token, or specify a separate one-time currency-replacement transition. The new `switchTac_once`, `switchTac_preserves_liabilities` and `switched_supply_exact_backing` prove the actual liability/supply facts without claiming that this call is a financial no-op. Full EVM creation/mint semantics remain explicit premises.

## R2-2 — height-21 fold certificates cannot be generalized to every resolver input

**Location:** [core resolver, jagged.rs:268–310](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/jagged.rs#L268-L310); [fold formula:527–545](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/jagged.rs#L527-L545).

**Property that does not generalize:** every returned core schedule at every stacking height has at least 112 raw bits in every folding term. The resolver's own zero-credit-floor comment specifically concerns **query phases**; it does not promise this stronger property for all folds/heights.

**Concrete parameter calculation:** with default core parameters and height logarithm 26, round 3 step 1 has rate `1/1024`, code-domain size `1048576`, multiplicity 3. The source formula gives approximately **111.491597758180** raw bits. `ResolverFixtures.fold_floors_exact` certifies the integer floor 111, including failure at 112. The actual selected Rust resolver returns this configuration. This is a parameter calculation, not an accepted-proof or exploit trace.

**Production scope check:** [jagged_pcs.rs:97,118–139](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/jagged_pcs.rs#L97-L139) fixes the standard stacking height to 21, and [verification decoding:597–605](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/jagged_pcs.rs#L597-L605) rejects another committed height. The original height-21 all-fold certificate remains valid. No deployed parameter mismatch is inferred.

**Suggested specification treatment:** enumerate certified heights or add a fold-floor precondition when exposing a generic all-height claim. If supporting larger heights becomes a product requirement, recheck/retune that schedule or add an explicit raw-fold check. Do not relabel a query-only resolver guarantee as an all-fold guarantee.

## R2-3 — one final-mix comment still quotes the older geometry

**Location:** [whir/zk.rs:1592–1597](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/zk.rs#L1592-L1597).

**Failing property:** the prose attached to the current final-mix formula mentions a `2^-13.27` rate and about 107.6 raw bits. The current default uses maximum-degree rate `58/2^18`, with approximately 116.390452 raw bits.

**Concrete calculation:** the 59-coefficient final polynomial has degree 58; the exact certificate passes at 116 and fails at 117. The current source regression test itself checks 116.390452, and the pre-mix cap is 14.

**Suggested fix:** identify 107.6 as historical or update that paragraph to the current degree/rate. This comment discrepancy does not change runtime arithmetic.

## Resolved round-one findings

- **Final-mix regression test:** fixed. [Current test:2316–2322](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/whir/zk.rs#L2316-L2322) weakens the parameter to `ZK_FINAL_MIX_POW_BITS - 1`, rather than 20 above the 14-bit cap. The historical Lean equality `stale_final_mix_test` is retained as a regression fact, not a claim that the test remains broken.
- **`floor_bits` docstring:** fixed. [Current documentation:50–54](https://github.com/z0r0z/Ziren/blob/7b8ba2963f8388ffa4d563ad05360007eb374665/crates/pcs/src/zk_budget.rs#L50-L54) describes a conservative whole-bit estimate and includes the 51-cell counterexample. The generic conservative cardinality theorem remains applicable.
- **Simulation naming:** the current Ziren source calls the counted component `leaf_guess_bits` and states that it is only one component. The Lean compatibility name `simulationBits` now aliases `leafGuessBits`; its scope is equally restricted.

## Retained specification distinctions

**Forced inclusion:** a landing reaches every overdue entry or meets the 16-read work cap, subject to explicit skip rules. Reaching an entry is not a guarantee of executing its payload. The round-two brief now uses this wording.

**Nullifier tree:** `NfTree::insert` builds witnesses and does not itself promise duplicate rejection. The verified path is `nf_insert` plus the sorted key checks. Its freshness proof requires an authenticated predecessor in ordered records.

**Deposit refund:** the Rust record has four words; Solidity appends the refund word before hashing the key. The combined preimage is modeled accordingly.

**Output ownership:** the output AIR takes a salted-owner witness; it does not prove knowledge of that salted owner's preimage. The bridge proves the actual row relation and does not silently strengthen it.

**Batching:** the supplied audit guide and pinned FV results already identify the legacy `params.py` batching row as superseded. This round adds a conditional finite-event union theorem, but the 114-bit batching premise remains explicit. Rounded guide numbers alone cannot establish a corrected proximity theorem or its implementation arity. See [round2-security.md](validation/round2-security.md).
