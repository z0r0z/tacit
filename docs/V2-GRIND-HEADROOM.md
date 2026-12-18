# LogUp-GKR grinding headroom

The lookup argument's error, before any grind, is `lookup_raw_bits(num_lookups, log_rows, num_columns)` in `crates/pcs/src/logup_gkr.rs` (Ziren fork, tag `starfish-beta`, commit `9dad0989`). It follows LogUp-GKR (eprint 2023/1284) Propositions 1 and 2, over the degree-5 extension of the 31-bit field. The grind, `GKR_GRINDING_BITS = 22`, is added to it, and queries cannot buy this term. The interaction and column counts below are the census figures that file carries (the doc comment above `GKR_GRINDING_BITS` and the test `lookup_term_matches_the_paper_bound_at_the_census_sizes`).

| Machine | Interactions | Rows | Columns | Raw bits | After the 22-bit grind |
|---|---:|---|---:|---:|---:|
| core | 23,264 | 2^22 | 108 | 115.63 (code comment: 115.7) | 137.63 (comment: 137.7) |
| compress | 78 | 2^20 | 7 | 127.05 (comment: 127.2) | 149.05 |
| wrap | 66 | 2^20 | 7 | 127.29 (comment: 127.4) | 149.29 |

- Reaching 128 on core needs 128 - 115.63 = 12.4, so 13 grind bits. The 22 shipped leave 137.63 - 128 = 9.6 bits of headroom (the comment says 9.7).
- The loss grows by about one bit each time the core interaction count or the 2^22 row cube doubles. The first term is proportional to `(M + 1) * 2^n`, so doubling either one costs one bit (checked: 23,264 to 46,528 interactions gives 114.63; 2^22 to 2^23 rows gives 114.63).
- Compress and wrap sit just under 128 raw, so they rely on the grind too.
- In the fork's `crates/pcs` and `crates/prover` the formula is called only by the test `lookup_term_matches_the_paper_bound_at_the_census_sizes` and `crates/prover/scripts/soundcalc_params.rs`. `gkr_grinding_bits()` returns the constant `GKR_GRINDING_BITS` unless the build is a test build or has the `zk-test-hooks` feature; it is a constant of the verifier key.

How this was checked: the function was re-evaluated outside Rust (KoalaBear p = 2130706433, degree 5) from the source above. Core, compress and wrap reproduce to within the code's own test ranges (115.5 to 115.7, 127.0 to 127.3, 127.2 to 127.4). The doc comment's one-decimal figures 115.7, 127.2 and 127.4 do not reproduce exactly (115.63, 127.05, 127.29), so the headroom is 9.6 rather than 9.7. The conclusion, 13 bits needed and 22 shipped, is unchanged. The field being KoalaBear was taken from `kb31_poseidon2::InnerVal`, not run.
