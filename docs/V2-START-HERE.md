# Tacit V2 (Starfish): start here

Every V2 document and code folder, grouped by what you want to do. Paths are relative to the repository root on the
`main` branch.

**Live since 16 December 2026.** TacitBlocksV2 `0x000000000000001a8f86d612db457d7c0252a282` on Ethereum mainnet (deploy block
26,645,808). Live state: [tacit.finance/starfish](https://tacit.finance/starfish/). How it works for
users, every deployed address and the parameters: [tacit.finance/starfish/docs](https://tacit.finance/starfish/docs/). The
deployed program pins: [`contracts/starfish/programs/pins.json`](../contracts/starfish/programs/pins.json). To rebuild the
program and check the deployed contracts against those pins, follow [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md)
([tacit.finance/starfish/docs/#researchers](https://tacit.finance/starfish/docs/#researchers)).

## Understand it

| Read | For |
| --- | --- |
| [`TacitV2.md`](TacitV2.md) | the short public overview |
| [`V2-README.md`](V2-README.md) | the complete guide, from the cryptography up: spends, blocks, both proof legs, contracts, how to run it |
| [`contracts/starfish/SOUNDNESS.md`](../contracts/starfish/SOUNDNESS.md) | what breaks if each part alone is wrong |

## The specification and the code

| Read | For |
| --- | --- |
| [`TACITBLOCKS-V2.md`](TACITBLOCKS-V2.md) | the full specification (long) |
| [`contracts/starfish/src/TacitBlocksV2.sol`](../contracts/starfish/src/TacitBlocksV2.sol) | the chain contract: landing, forced spends, exits, exodus, governance |
| [`contracts/starfish/src/`](../contracts/starfish/src/) | the other deployed contracts: both verifiers, the Ziren stream gate, the exodus hasher, seats, boxes, zap, calls, lens |
| [`contracts/starfish/block/`](../contracts/starfish/block/) | the block program, and the 18 public words a block commits to |
| [`contracts/starfish/spend/`](../contracts/starfish/spend/) | the spend relation (2 notes in, 2 out) |
| [`contracts/starfish/wallet/`](../contracts/starfish/wallet/) | keys, memos, scanning and the exodus calls |
| [`contracts/starfish/ziren-block/`](../contracts/starfish/ziren-block/), [`sp1-block/`](../contracts/starfish/sp1-block/) | the two proof legs |
| [`contracts/starfish/programs/`](../contracts/starfish/programs/) | pins and the scripts that rebuild and check them |

## Review its security

| Read | For |
| --- | --- |
| [`V2-AUDIT-GUIDE.md`](V2-AUDIT-GUIDE.md) | scope, invariants, attacker models and known issues; auditors start here |
| [`contracts/starfish/fv/OVERVIEW.md`](../contracts/starfish/fv/OVERVIEW.md) | the formal verification in plain words: what is proven, how strongly, what is not |
| [`contracts/starfish/fv/RESULTS.md`](../contracts/starfish/fv/RESULTS.md) | every tool result (Halmos, fuzzing, mutation, Kani), per property |
| [`contracts/starfish/fv/lean/`](../contracts/starfish/fv/lean/) | the Lean proofs: [limitations](../contracts/starfish/fv/lean/LIMITATIONS.md), [premises](../contracts/starfish/fv/lean/AXIOMS.md), [theorem index](../contracts/starfish/fv/lean/README.md) |
| [`QUANTUM-STATUS.md`](QUANTUM-STATUS.md) | which parts are post-quantum, and which are not yet |
| [`REPRODUCE-BETA.md`](REPRODUCE-BETA.md) | rebuild the proof program and the Ziren verifier entry, and check the deployed contracts against `pins.json` |
| [`contracts/starfish/e2e/README.md`](../contracts/starfish/e2e/README.md) | how real proofs of both legs are produced, and what a block cost on mainnet |
| [`STARFISH-SELF-HOST.md`](STARFISH-SELF-HOST.md) | run the one-file Starfish beta app yourself: check it, open it from disk, localhost or IPFS, your own node and leader |

## Run or operate it

| Read | For |
| --- | --- |
| [`V2-README.md`, section 8](V2-README.md#8-how-to-run-and-test-it) | build and test everything locally |
| [`V2-DEPLOY-RUNBOOK.md`](V2-DEPLOY-RUNBOOK.md) | the release, step by step |
| [`V2-LAUNCH-SETTINGS.md`](V2-LAUNCH-SETTINGS.md) | the leader's settings: tips, batching |
| [`starfish-leader/`](../starfish-leader/) | the leader service that builds and lands blocks |

## History

Kept for the record; the files above supersede them.

| File | What it was |
| --- | --- |
| [`STARFISH-V2.md`](STARFISH-V2.md) | the first spec draft (its proof options were not built) |
| [`STARFISH-V2-MIN.md`](STARFISH-V2-MIN.md) | the scope draft of 2026-12-07 |
| [`V2-FV-BRIEF.md`](V2-FV-BRIEF.md), [`V2-UI-BRIEF.md`](V2-UI-BRIEF.md) | working briefs of 2026-12-07 for the verification and UI work |
| [`V2-GRIND-HEADROOM.md`](V2-GRIND-HEADROOM.md) | a working note on the lookup argument's grinding margin |
