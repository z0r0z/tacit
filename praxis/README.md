# Tacit Praxis

An early, in-progress implementation of the witness-encryption scheme from ["Praxis: Practical Witness Encryption for NP"](https://eprint.iacr.org/2026/2971) (Tse, Vanjani, Vesely), built in layers that follow the paper section by section, each tested before the next.

**Status: it encrypts to a Groth16 verifier and opens with a proof, once, at full size.** On BN254 with the sample SP1 proof made with the Praxis ceremony's key, a message was encrypted to the verifier's equations (849,401 Boolean unknowns) and opened again. On a 56-core machine encryption took 27 minutes and decryption 17, the ciphertext was 17.1 GiB, and memory peaked near 120 GB.

- `enc` — equations modulo the verifier's base field as exact Boolean constraints
- `g16` — a Groth16 verifier on BN254 written with them: 849,401 Boolean unknowns, 5,688 constraints, at most 704 products in one (the paper reports 391,693 unknowns for its own encoding)
- `system` — Boolean quadratic systems (the statements Praxis encrypts to), Section 2.1 / Definition 4.1
- `template` — the rank template (one table, a test mask, a key in the corner, the search), Section 2.2
- `opening` — the factored table over a QAP and pairings, Section 2.3
- `weights` / `weights2` — the weights and ties that shorten the search, Section 2.4
- `grid` — shared factors across tied copies, Section 2.5
- `lock` / `file` — shares of a Bitcoin key, each encrypted to the statement, and a lock as a file
- `coset`, `ext`, `poly`, `fastpoly`, `pairing`, `search`, `forms`, `sp1` — supporting field, polynomial, pairing, search and input code
- [`sol/`](sol/) — claims on locks, on Ethereum

The paper's parameters were chosen for its own encoding and have not been re-derived for this one. There is no `praxis-gate` program yet — the piece that would turn this into a lock on an actual condition.

This is not a security review, and nothing here should be used to protect real value. It extends the Groth16 setup from Tacit's [Praxis ceremony](https://tacit.finance/praxis/), which added 265 public contributions to Succinct's original 18 for SP1 v6.1.0's verifier circuit.

```
cargo test --release

# encode a verifier and check a proof against it (about 5 minutes, one core)
cargo run --release --example sp1proof -- Groth16Verifier.sol sample-proof.json

# encrypt and open at full size (needs a large machine)
cargo run --release --features parallel --example fullsize -- Groth16Verifier.sol sample-proof.json
```

The two files for the Praxis ceremony's key are in [ceremony-phase2/final](../ceremony-phase2/final). `praxis share` and `praxis open` (`src/bin/praxis.rs`) make and open a share of a lock.

[Praxis on signet](https://tacit.finance/praxis/signet/) records each lock's run: the signet end is `tools/praxis-signet.mjs` and the Sepolia end `tools/praxis-gate.mjs`.

Paper: Tse, Vanjani, Vesely, "Praxis: Practical Witness Encryption for NP", ePrint 2026/2971. The paper's own formal proofs (Lean 4) are at [psivesely/praxis-lean](https://github.com/psivesely/praxis-lean); this is a separate, from-scratch implementation.
