# Round-five source review and repin

The reviewed Tacit snapshot is
[`8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45`](https://github.com/z0r0z/tacit/tree/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45)
on `starfish-spec`. It contains the previous proof delivery
`4d812ae553970b280fa16ea548ec973d99a28e9b` and the upstream deposit-cost
adaptations. The previous lock identified production source at
`f818d3562ad6d63bdcda027eb569a26e15e5c780`.

All 35 local inputs were compared both with their previous locked bytes and
with the reviewed commit. Exactly ten file hashes changed; the other 25
are byte-identical. All 35 now name the new reviewed commit. The 46 external
inputs retain their own immutable revisions. The complete before/after hashes,
unchanged paths, classifications and notes are in
[round5-source-review.json](validation/round5-source-review.json).

## Changes reviewed

Paths below are relative to `contracts/starfish/`, except `docs/QUANTUM-STATUS.md`
at the repository root.

| Input | Review and model action |
|---|---|
| `block/src/lib.rs` | Deposits retain the funded amount in their record but put only the rounded-up share cost into pool intake. Existing upstream cost/refund proofs are retained; new results connect record, cost, refund, overflow guards and cap accumulators. The proof-size comment is descriptive only. See [ROUND5_BLOCK.md](ROUND5_BLOCK.md). |
| `spend/src/lib.rs` | The query count changes from 30 to 32. Security arithmetic and codec bounds now derive from the shared `SpendShape.queries` constant. |
| `spend/src/relation.rs` | The relation description and ID change with 32 queries. The executable binding check hashes the actual description, compares the literal and artifact pin, and rejects deliberate mismatches. See [ROUND5_SPEND_SECURITY.md](ROUND5_SPEND_SECURITY.md). |
| `src/TacitBlocksV2.sol` | Early reclaim uses share cost; landing removes full pending funding and splits cost/refund; exodus depends on queued-head age; bind commitments include chain ID. The old last-landed freeze claim is retired. See [ROUND5_CONTRACT.md](ROUND5_CONTRACT.md). |
| `wallet/src/keys.rs` | Only the `signature_root` doc comment changes. Removing the affected `///` documentation lines leaves byte-identical files. No key-derivation executable or theorem changes are required. |
| `programs/pins.json` | Observed program, runtime, kernel and Ziren pins are recorded. Internal application/program-key and recursion-root equality checks pass. Independent derivation and final release identity are separate. |
| `ziren-block/host/Cargo.toml` | Both Ziren SDK/build revisions move to `df22272f0501ff5e83c33a3bcafbd308f2cea8c8`, matching `pins.json`. This does not revalidate the historical mathematical Ziren input at that newer revision. |
| `docs/QUANTUM-STATUS.md` | The changed spend paragraph is read with its grinding-credit qualification. The new calculation distinguishes fixed-m raw floor 93 from reoptimized zero-credit floor 95. Reported measured sizes and the separate “grinding counted only”112 statement are not promoted to new formal guarantees. |
| `test/fixtures/ziren-streaming-entry.hex` | The exact 15,452-byte current runtime is checked against `ziren.entry_codehash` using Ethereum Keccak-256. The 13 positive/rejection cases are retained in a new report. |
| `programs/ziren-entry.sh` | The delta adds build provenance, an independent first-root input, mandatory build/runtime comparisons, pin syntax checks and guarded writes. This round records its hash after review; the release build/deploy/`--write` workflow was not executed. |

The pin helper `programs/pins.sh` also gained a first-root check after the
previous delivery. The `ziren-entry-code` branch and its checker are unchanged;
the current helper and checker hashes are recorded with the runtime test.
This does not add a proof of the new first-root workflow.

## Wallet message boundary

The comment now requires a signature of `v2IdentityMessage` from
[`dapp/identity-message.js`](https://github.com/z0r0z/tacit/blob/8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45/dapp/identity-message.js),
whose text identifies the v2 wallet and `purpose: tacit-v2-wallet-seed`.
The Rust function still receives a 65-byte signature and applies the same
`tacit-v2-identity-root` PRF label. It does not receive or check the signed
message. Correct caller message selection, signature secrecy and PRF security
remain outside this mathematical model; the doc correction supplies no new
entropy or cryptographic theorem. The JS file is contextual evidence, not an
additional file silently added to the 81-input lock.

## Keep the two Ziren revisions distinct

| Purpose | Revision |
|---|---|
| Reviewed mathematical accounting, private geometry and stripe certificates | `6a9a8f27af5573394a4ee6965e16056d7e473a7d` |
| Theorem 4.4 accounting introduction | `16fd2fe734f8d172569ebe6baaa8df52258b671a` |
| Host and observed artifact pin in this Tacit snapshot | `df22272f0501ff5e83c33a3bcafbd308f2cea8c8` |

`source-lock.json.current_ziren` retains the mathematical revision and adds an
explicit scope. `observed_artifact_ziren` records the newer artifact revision.
The existing private-fold and stripe results are not reinterpreted as checks
of the newer build. Establishing that correspondence requires review of its
source, generated keys and actual plan.

## Evidence and release status

The aggregate [verification.log](validation/verification.log) records the
source hash check, clean Lean build, axiom audit, theorem documentation check,
source differentials, actual spend probe/tests, compiler checks and pin test.
[round5-entry-pin.json](validation/round5-entry-pin.json) records the supplied
runtime equality and current checker/helper hashes.

The requested source repin is complete. `final_pin_commit` remains null and
`release_artifacts_final` remains false: no separately designated final
release, independently regenerated key map/plan, or deployed code identity
was supplied or established by this delta review. Hash equality identifies
bytes; it is not a Rust/Solidity extraction proof, full build attestation,
cryptographic soundness theorem or deployment check.
