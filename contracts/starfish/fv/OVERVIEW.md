# Formal verification of Tacit V2, in plain words

Start here if you want to know what has been checked about Tacit V2, how strongly, and where the details are. Everything below
is a summary of the reports in this folder; each section names the file that carries the exact statements, and those files win
wherever this page and they differ.

State: 922 Lean theorems about the beta contracts and programs at the `main` commits pinned in
[`lean/source-lock.json`](lean/source-lock.json), and the tool checks in [`RESULTS.md`](RESULTS.md). The beta is live on
Ethereum mainnet: TacitBlocksV2 `0x000000000000001a8f86d612db457d7c0252a282` ([source](../src/TacitBlocksV2.sol)),
deployed in block 26,645,808.

## The short version

| Kind of check | What it is | Result | Details |
| --- | --- | --- | --- |
| Lean theorems | Machine-checked proofs about Lean models of the block program's and the contract's rules | 922 theorems, kernel-checked; only Lean's three standard axioms; no `sorry`, no `native_decide`, no axiom of our own | [`lean/LIMITATIONS.md`](lean/LIMITATIONS.md), [`lean/README.md`](lean/README.md) |
| Symbolic checks (Halmos) | Proofs over symbolic inputs, run on the real compiled contract, for the functions named | 28 of 28 pass (Halmos 0.3.3 with the one-line SHA-256 fix in the repository): solvency of `withdraw`, `deposit`, `reclaim` and `refundForced`, verifier refusal, the freeze and lag rules, governance access, the TAC switch's refusals, the SP1 leg | [`RESULTS.md`](RESULTS.md) |
| Adversarial fuzzing | The caller picks every verifier answer, block word and list | 12,000,000 calls on the chain suite pass (three campaigns, one scripted test short of the final suite), plus 2,000,000 each on the boxes and the zap and 100,000 runs per test on both verifier legs (see `RESULTS.md`) | [`RESULTS.md`](RESULTS.md) |
| Mutation testing | Deliberate bugs planted in the contracts, to show the tests catch them | 129 of 129 contract mutants killed in the final run, across the core, the boxes, the zap and both verifier legs; the kills per check are tabulated in `RESULTS.md` | [`RESULTS.md`](RESULTS.md) |
| Spend and block programs (Kani, proptest, cargo-fuzz) | Bounded proofs and property tests on the Rust programs | spend value balance and limbs verified (Kani); decoder totality, `nf_insert`, `Notes::append` at small sizes and one pricing helper verified at stated bounds; B1, B4 and B6 tested only, with no Kani verdict | [`RESULTS.md`](RESULTS.md) |

What is **not** established, in the words of [`lean/LIMITATIONS.md`](lean/LIMITATIONS.md): "Nothing here establishes that the
protocol, its privacy or its deployment is formally verified." In particular, none of this proves privacy, quantum security, or
the soundness of the proof systems themselves (Ziren, SP1, Plonky3).

## How to read a Lean result

- **Models, not the code itself.** Each Lean definition is transcribed by hand from the Rust block program
  (`contracts/starfish/block`) or the Solidity contract (`contracts/starfish/src/TacitBlocksV2.sol`). No tool turns either into
  Lean, so a theorem reaches the deployed code only through that transcription.
- **The transcription is tested.** Differential tests run the real Rust against the Lean models: the pricing functions agree in
  156,751 comparisons with no mismatch, and there are further differentials for statements, nullifiers, the byte codec, spend
  layout and block selection (`lean/validation/*-differential.json`). Source files are pinned by hash (`lean/source-lock.json`).
  These are strong tests, not refinement proofs.
- **Premises are stated, not hidden.** Where a theorem needs an assumption (a hash has no collision, a token transfers exactly
  what it says), the assumption is a named parameter of the theorem, listed as M1 to M21 in [`lean/AXIOMS.md`](lean/AXIOMS.md).
  A hash collision shows up as an explicit alternative in the conclusion, not as a silent gap.

## What the 922 theorems cover

| Area | Lean modules | Theorems | What is shown, in plain words |
| --- | --- | ---: | --- |
| Funds and accounting | `Pricing`, `Conformance`, `CurrencySolvency`, `Contract`, `ContractDelta`, `ContractRefinement`, `EntryPoints`, `ForcedQueue`, `HouseTransfer`, `SeatsStakes` | 271 | Deposit cost and refunds, fee, tip and exit arithmetic with its overflow guards; every asset stays solvent over any finite history of contract calls, including the one-time TAC switch; exodus payouts are scaled within what is held; the escrow of queued forced entries, the seats contract's stake claim and the house transfer. |
| What a block may do | `Block`, `BlockControlFlow`, `BlockRefinement`, `Statement`, `LandAdmission` | 117 | The order a block takes spends in (its own before queued ones), cap and conflict rejection, queue order, a block's effects, the checks `land` makes before it verifies a proof, and the encoding of its 18 public words. |
| Landing and liveness | `Settlement`, `SettlementLiveness` | 62 | Staged settlement clears before it advances, rolls back on failure and refuses replays; under explicitly stated fairness premises, a block that can land eventually does. Elapsed time is not bounded. |
| Trees and openings | `MerkleRefinement`, `NullifierTree`, `BuilderCache`, `AuthenticatedOpening`, `ApplicationHash` | 88 | Note-tree and sorted nullifier-tree updates keep their invariants; an accepted opening is either genuine or exhibits a concrete hash collision. |
| Spend relation and encoding | `Spend`, `SpendAir`, `SpendShape`, `SpendEncoding`, `SpendByteCodec`, `SpendByteParser`, `ByteCodec`, `KoalaBear` | 152 | The spend constraints' value balance and limb ranges, the KoalaBear field prime, and byte codecs that round-trip and parse canonically. |
| Security-parameter arithmetic | `SecurityBudget`, `SecurityComposition`, `CurrentParameters`, `CurveCertificates`, `DKT26`, `PrivateGeometry`, `StripeBounds`, `SpendSecurity` | 214 | The finite arithmetic behind the proof systems' parameters: query counts, folding geometry and list-decoding floors. Arithmetic only; it does not prove the proof systems sound. |
| Memos | `Memo` | 14 | The memo encoding is unambiguous, plus the classical counting lemmas a secrecy argument would use. Memo secrecy itself is not proven. |
| Bookkeeping | `Obligations` | 4 | Query-budget accounting for composed extraction; asserts no cryptographic bound. |

For q6 and private, the charged batching floor is the finite interpolation certificate (114.21 and 115.21 raw bits); the Remark 6.1 curve bound alone gives 110.51 and 111.57 raw bits; the code charges the better of the two, and both are checked in `Tacit/CurveCertificates.lean`. The certified floors of every profile are in [`lean/README.md`](lean/README.md).

The full index, one plain-English line and a pinned source link per theorem, is in [`lean/README.md`](lean/README.md).

## What is not covered

From [`lean/LIMITATIONS.md`](lean/LIMITATIONS.md) and [`lean/REMAINING.md`](lean/REMAINING.md):

- The Rust and Solidity code themselves, the compilers and the EVM: matched by hand and by tests, not by proof.
- Soundness of the proof systems, the Ziren and SP1 verifiers, and Poseidon2 and SHA-256 (treated as abstract). Hiding
  (zero-knowledge) is covered separately and only in part, in `contracts/starfish/fv/privacy` (its README section 6 lists what it
  does not cover).
- Privacy and quantum security: no theorem in `lean/` states either. The separate hiding package checks only parts of the
  zero-knowledge question, in a stated model, and is not a proof of privacy.
- Networking, censorship resistance, gas and liveness beyond the conditional settlement theorems.
- Token behaviour beyond exact transfers, price or incentive models, and the honesty of the governance multisig.
- Deployment identity: the Lean checks that one observed entry-code pin equals a file; it does not tie the theorems to the
  deployed build. (The deployed Ziren entry's code hash, `0x1d831543...22de`, equals the pin in `programs/pins.json`.)
- Symbolic results from Kontrol, and from Halmos on the generated Ziren verifier: the harnesses compile, no solver results are recorded.

## Check it yourself

From `contracts/starfish/fv/lean` (Lean 4.19.0):

```sh
lake build                              # kernel-checks every theorem
python3 scripts/audit_axioms.py         # lists the axioms each theorem uses; fails on anything but the three standard ones
python3 scripts/check_documentation.py  # every theorem has a plain-English index entry and a source link
python3 scripts/differential.py         # reruns the pricing differential against the real Rust (needs rustc)
```

The contract tool checks run from the repository root: `contracts/starfish/fv/halmos/run.sh` and the other `run.sh` scripts listed
in [`README.md`](README.md). Each fails closed when its tool is missing.

## Map of this folder

| File | Read it for |
| --- | --- |
| `OVERVIEW.md` | this page |
| [`README.md`](README.md) | the tool package: which tool checks what, and how to run it |
| [`RESULTS.md`](RESULTS.md) | every tool result, per property, with versions and bounds |
| [`lean/LIMITATIONS.md`](lean/LIMITATIONS.md) | what the Lean proves and does not, the trust base, how to check |
| [`lean/AXIOMS.md`](lean/AXIOMS.md) | the premises M1 to M21, per theorem family |
| [`lean/README.md`](lean/README.md) | the inputs, then the index of every theorem |
| [`lean/CONTRACT.md`](lean/CONTRACT.md) | each beta contract function, the Lean definitions that model it and the proofs about it |
| [`lean/REMAINING.md`](lean/REMAINING.md) | open work, by area |
| `lean/validation/` | machine-readable evidence: axiom audit, differentials, source and pin checks, logs |
