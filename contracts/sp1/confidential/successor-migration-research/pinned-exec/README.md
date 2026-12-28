# Pinned reflection-ELF execution for the V2 research transition (Milestone 12.6D)

Research only. Nothing here is deployed, proves anything on-chain or changes a production guest, contract, verifying key
or dependency. Successor activation and recovery stay disabled.

## What is bound

`src/pinned_exec.rs` binds each live block of a V2 cycle (`src/transition.rs`) to one run of the committed
reflection guest `contracts/sp1/confidential/elf/reflection-prover` (SHA-256 `55b5ccff…2c5b`, built from `9e043071`)
in the SP1 executor. The binding checks, in order:

1. the receipt's ELF hash equals the pin (the executor also refuses to run anything else);
2. the receipt's `inputSha256` is the SHA-256 of the input bytes supplied with it (the input assembled independently
   of the executor, by `gen-inputs.mjs`, and the file the executor read);
3. the committed public values are exactly the canonical ABI encoding of `BitcoinReflectionPublicValues`: the lead
   offset, 24 head words, seven dynamic tails at their canonical offsets with in-range lengths and canonical elements
   (`uint8`, `uint64`, right-padded `bytes16`), and no trailing bytes;
4. `priorDigest` = the current `ScanReflection::digest()`, which chains executions so a substituted, skipped or
   reordered one is refused;
5. `bitcoinHeight` = the block, while `bitcoinPrevHash` / `bitcoinTipHash` = the block's prev field and hash in the
   cycle's verified ancestry (passed in by the transition);
6. `rebasedFromDigest` = 0 and `chainBinding` = the V2 context's;
7. the caller's independently reconstructed post-state hashes to `newDigest` and matches the committed roots and
   counters;
8. the shared consumed accumulator and the Ethereum consume count are unchanged by the reflection;
9. every receipt is used exactly once; leftovers are refused.

The receipt reflector is private to `cycle_with_pinned_execution` (a compile-fail doctest checks that it can't be
named). It lives for one call, so its cursor can't outlive a failed transition, and a retry starts from the first
receipt.

## Execution validation is not proof authentication

A receipt is an executor's report that it ran the pinned ELF on a given input file and the guest committed these
bytes. No SP1 proof is produced or verified, and no verifying key is checked: **the executor operator is trusted**.
`ReflectionEvidence` has no proof variant and `is_proof_authenticated()` is always `false`. Ethereum and relay
authentication remain the assumed stand-ins (`AssumedEthView`, `AssumedRelayTip`).

## Fixtures

Both scenarios run on the A2 harness history (etch at 900,000, S1..S3, `TestGen`: no successor activation). Every
block is complete: tx[0] is a real coinbase with a BIP141 commitment, the header commits the txid root with proof of
work against its own bits, and the chain links to the settled tip.

- `fixtures/` (scenario A, live-only, unchanged): three coinbase-only blocks 900,265..900,267 after a state settled at
  900,264. The carried state is the assembler genesis at that height, whose digest must equal the V2 digest.
- `fixtures/state-change/` (scenario B). The predecessor holds live notes N1 and N2; the V2 state is settled at
  900,261 with A2 lagging. The next cycle:
  1. folds the Ethereum consume of N1 (N1 leaves the live set; its nullifier and outpoint enter the spent and
     consumed sets);
  2. A2 processes S1..S3, with X2, T and the S3 shield (900,262..900,264) overlapping the live range. Each is reflected
     by the pinned ELF before A2 scans it, and A2 inserts S3's shield input into the shared consumed set after S3's
     reflection;
  3. block 900,265 spends N1 and N2 in one transaction. N1 was already consumed on Ethereum, so only N2 is nullified:
     spent count 2→3, a new spent root, live 1→0.

  `world.json` carries, for every block, the **exact carried V2 state** before it (live entries, spent and
  consumed-outpoint IMT links, counts, height), each component checked against the V2 scan at export. The generator
  loads it into the assembler and requires its digest. Between blocks it allows only A2's consumed-outpoint inserts.
  It requires the assembler's `newDigest` to equal the post-state reconstructed independently in Rust (`cxfer-core`
  `scan_tx_spends` + `fold_spent`, test `Reconstruct`), never taken from the assembler.

Everything is deterministic. Regenerate with:

```
PINNED_EXEC_DIR=<dir> cargo test --release --locked --lib export_pinned_exec -- --ignored   # in the crate dir
node pinned-exec/gen-inputs.mjs <dir>
node pinned-exec/gen-inputs.mjs <dir>/state-change
node pinned-exec/selfcheck.mjs                                                              # generator self-check
```

## Acceptance (SP1 host)

`bash pinned-exec/accept.sh` does the following:

1. runs the suite;
2. regenerates and compares both fixture sets;
3. builds `reflect-execute-v2`, a new bin in `contracts/sp1/reflect-exec` that reuses `reflect_stdin::write_stdin`,
   with no new dependency and the lockfile unchanged;
4. executes the pinned ELF on all seven blocks;
5. checks that a tampered ELF is refused;
6. binds the real receipts and input files to both V2 cycles, including refusals and a failure-then-retry.

## Limits

- Scenario B's only reflection effect is spending live notes. Blocks with Tacit envelopes (CXFER, burns, cBTC, AMM)
  need a reconstruction of their folds before they can be bound the same way.
- The Ethereum consume is folded by the research transition (as its Ethereum-first rule prescribes), and the ELF then
  runs forward batches from the post-consume state. The guest's own Mode-B path (in-guest consume folding behind a
  verified Ethereum-reflection proof) is not exercised: it needs a real Ethereum-reflection SP1 proof.
- One execution per block. Head words follow the guest's ABI as of `9e043071`; `reflect.rs` and `cxfer-core` logic
  are unchanged since then at this baseline.
