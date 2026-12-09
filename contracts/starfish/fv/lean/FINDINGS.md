# Round-three findings and claim qualifications

Sources: Tacit `d26310b301a38dbaf3d936671218566ec77bcf45`, Ziren `6a9a8f27af5573394a4ee6965e16056d7e473a7d`, and the user-supplied independent calculator. These findings concern model/source alignment and accounting assumptions. They do not establish an accepted-proof attack or a production funds-loss trace.

## R3-1 — private-fold coefficient convention differs

The independent calculator holds each private stage's coefficient count `K` fixed while its binary fold domain shrinks. The current source helper holds the stage rate fixed, so its supplied `K` changes with that domain. For example, the stage with 8,292 coefficients and folding factor 4 passes 66,336 coefficients at its first binary fold in the source, while the independent version uses 8,292. The minimum private fold result is therefore approximately 115.685306 in source arithmetic and 112.699374 under the independent convention. Both sets are independently recorded and exactly certified for their declared expressions. The report does not decide which geometry describes the intended protocol without a further connection to the actual folded polynomial.

## R3-2 — final mix has a separate degree/count difference

The final-mix source passes coefficient count 58 to a helper that then uses degree 57; the calculator passes 59 and uses degree 58. The resulting values are approximately 119.519545 and 119.544117, respectively. Both have exact integer floor 119. Agreement after integer rounding does not remove this source/calc difference. See `final_mix_conventions_differ` and `both_final_mix_floors_119`.

## R3-3 — curve batching requires a challenge-degree witness

The current source and calculator put curve degree into the ordinary exceptional-count expression while retaining the line interpolant's challenge degree. The [DKT26 paper](https://opencryptology.org/2026/2056.pdf), Lemma 4.3, Remark 6.1 and Eq. (18), treats that challenge degree as a separate obligation. Corollary 6.6 removes interleaving-width cost; it does not establish the line degree for a higher-degree curve.

The package therefore separates source-expression arithmetic from a stronger curve gate. An explicit finite interpolation construction yields sufficient `H` values 11504, 1102, 14156 and 14092 for core, compress, Q6 and private at stripe caps 544, 64, 544 and 544. Its certified raw floors are 116, 117, 113 and 114; all exceed 112. The source's smaller `H` values fail this particular sufficient surplus test. That failure is not a nonexistence theorem for a better interpolant. An alternative proof of the smaller `H`, or a different actual affine/curve relation, could change the conclusion. See `ROUND3_PARAMETERS.md` for the exact integer inequality and paper locations.

The guide's batching range of 119–124 bits also depends on stripe count. The source caps are larger than some illustrative actual arities. Deployment arity and the final protocol error ledger remain open. In particular, the historical conditional 114-bit batching premise is not discharged by a Q6 curve certificate whose floor is 113.

## R3-4 — settlement replay and stranger behavior need precise scope

A successful step consumes its recorded key before running the next plan, and a failed transaction restores it. The consumed record cannot be immediately replayed within that incarnation under the stated local key-binding conditions. A fresh successful `begin` can recreate the same record. Consequently “no replay” cannot mean that the same statement/state is forbidden forever.

The framework is permissionless: strangers execute the same checked transitions, with caller neutrality as stated in the model. It does not by itself prove that every valid continuation preserves every other party's preferred completion path. Stronger anti-griefing/liveness needs valid-continuation uniqueness or extendibility, stage semantics and execution availability. Source-order safety and eventual completion are distinct claims.

## R3-5 — currency-aware switching repairs the round-two donation projection

The old currency can retain both backing and donations when the contract creates the replacement TAC token. Modeling that operation as unchanged active-token cash was incorrect. `CurrencySolvency` now keeps physical balances, receipts, minting, donations and payouts separately for each token identity. Switching mints only the current chain and owed liability supply in a fresh token; the current source requires zero pending TAC. The old ledger remains unchanged through modeled contract continuations after the one permitted switch. Direct later donations to the retired token are outside this active-currency event vocabulary. Arbitrary finite guarded histories preserve currency-specific funding conservation and active liability backing.

This is a model repair, not a production token transfer. Exact token creation/transfer effects, authenticated storage inputs and revert atomicity remain implementation obligations.

## R3-6 — source pinning does not finalize release artifacts

The current source is pinned, but final program keys, vk-map, pins file and entry code hash remain pending according to the brief. The reported schedule digest and begin gas result were not independently reproduced. The compiled financial runtime is a compiler template, and settlement fixtures do not execute the real proof stages. See `ROUND3_SOURCE_STATUS.md`.

## Historical finding retained

The earlier height-26 core-fold result below 112 belongs to Ziren `7b8ba29`. It remains a regression datum for that historical resolver. It is not silently promoted to a finding about the current source. Current certificates are explicitly scoped to the frozen height-21 profiles and listed inputs.
