# p3-uni-stark

A minimal univariate STARK framework: proving and verification of a single
AIR over a two-adic field, generic over the polynomial commitment scheme.

Key items:

- `prove` / `verify` (and `*_with_preprocessed` variants) — the prover and verifier entry points
- `StarkConfig` / `StarkGenericConfig` — ties together field, PCS and challenger
- `SymbolicAirBuilder` — symbolic constraint evaluation for degree inference
- `Proof`, `VerificationError` — proof object and typed verifier errors

The verifier is designed to reject malformed proofs with a typed error, but
panics on adversarial inputs are not yet ruled out; see the repository
README's known-issues section.

Part of [Plonky3](https://github.com/Plonky3/Plonky3), dual-licensed under MIT and Apache 2.0.

## This copy

Vendored for TacitBlocks v2 from Plonky3 at `0d803737b681774186cd283b1fd2d8e493655c82` (`uni-stark/src`, unchanged) with one
addition in `src/verifier.rs`: `verify_with_preprocessed_cached`, which takes the AIR's symbolic analysis
(`AirConstraints`) instead of recomputing it on every call, and which `verify_with_preprocessed` now calls with `None`. A
verifier that checks many proofs of one AIR (a block program) analyses it once. `Cargo.toml` names the workspace
dependencies explicitly.
