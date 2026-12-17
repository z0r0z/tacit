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

Vendored for TacitBlocks v2 from Plonky3 at `0d803737b681774186cd283b1fd2d8e493655c82` (`uni-stark/src`, unchanged except
`src/verifier.rs`) with one addition there: `QuotientSizing` (the AIR's next-row check and quotient chunk count, which depend on the AIR
and the trace height alone) and `verify_with_preprocessed_cached`, which takes a `QuotientSizing` worked out beforehand and uses it
when it is for the proof's height (otherwise works it out as upstream does); `verify_with_preprocessed` calls it with `None`.
Upstream works the sizing out on every verify, which walks every constraint: about 78M instructions in a zkVM. `Cargo.toml` names
the workspace dependencies explicitly.
