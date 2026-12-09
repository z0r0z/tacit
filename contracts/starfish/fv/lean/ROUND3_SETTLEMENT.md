# Round three: streaming settlement state machine and symbolic specifications

## Checked claim and source

`Tacit/Settlement.lean` contains **42 Lean theorems** about the streaming
contract state machine. This addresses task L2 in the round-three brief and the
settlement portion of task L6. Its claim level is a checked **contract model
(L0), with source-directed partial L2 correspondence**, not a proof of the EVM,
the generated cryptographic stages, or the final release deployment.

The source is Tacit
[`d26310b301a38dbaf3d936671218566ec77bcf45`](https://github.com/z0r0z/tacit/tree/d26310b301a38dbaf3d936671218566ec77bcf45):

- [`ZkStreamBase.sol:51–63`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/zk/ZkStreamBase.sol#L51-L63): begin, index/state guards, authenticated record and deletion.
- [`ZkStreamBase.sol:66–85`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/zk/ZkStreamBase.sol#L66-L85): full plan execution, final ACCEPT check, verified flag or next record.
- [`IZkStage.sol:14–20`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/zk/IZkStage.sol#L14-L20): view stage interface and exact acceptance word.
- [`ZirenBlockVerifier.sol:19–28`](https://github.com/z0r0z/tacit/blob/d26310b301a38dbaf3d936671218566ec77bcf45/contracts/starfish/src/ZirenBlockVerifier.sol#L19-L28): explicit distinction between entry code identity, module identity and initial storage.

## Model structure

The model keeps the **actual hashed storage key** abstract. `Config.key i c`
stands for `keccak256(abi.encode(c.digest, i, keccak256(digest || ctx)))`.
`Store.recorded` and `Store.verified` are Boolean mappings. There is no assumed
global injectivity of Keccak and no hidden equality between a hash and its
preimage.

`Config.execute` is a checked interface for one complete transaction-plan
index: chunk length, field runs, every selected STATICCALL segment, and the
resulting context. `none` represents any failure. `advance` publishes no new
record until this whole operation succeeds. `step` supplies `clear(oldKey)`
to `advance`; `transact` restores the original store on failure. The final
branch accepts only the exact modeled ACCEPT bytes. All earlier branches
record the digest, plan index and hash of the carried state.

`Prefix cfg digest k ctx` is an inductively checked chain from plan 0 through
plan k, with each output context fed into the next execution. `Invariant`
connects every active recorded key to a prefix and every true verified flag to
a complete accepting prefix. The invariant holds for the empty mapping state
and is preserved over arbitrary finite histories.

The module is parameterized by the number of later step calls. `begin` remains
one call, with its entire index-0 plan represented by a single `execute` call.
It does not introduce a split-begin protocol. A zero-step configuration is
handled correctly: begin itself is final. The no-early-verification statements
explicitly require a positive step count or a genuinely intermediate index.

## Main results

| Property | Lean result and exact boundary |
|---|---|
| Guards and ordering | `step_success_iff` exposes the index bound, existing key and execution on the cleared store. `accepted_step_has_prior_prefix` derives the predecessor's complete ordered prefix under local record-key binding. |
| No skipped plan index | `verified_checks_every_index` proves a successful execution witness for every transaction-plan index from 0 through the configured final index. `Prefix` also links their contexts in order. |
| Record consumed before replacement | `step_consumes_of_binding` derives that the old record is false after success; the final-step version needs no hash-separation premise. Other records are unchanged except a newly written key. |
| No immediate replay | `no_replay_of_binding` rejects another use of that consumed record until something records it again. This is a per-incarnation property. |
| Failure atomicity | `failed_transaction_unchanged` and `failed_stage_rollback` preserve the entire original store, including the record that was tentatively deleted. |
| Verified only at the end | `finish_verified_only_last`, `begin_does_not_verify`, `intermediate_step_does_not_verify`, and `final_step_consumes_and_verifies` identify the exact final ACCEPT transition. |
| Anyone can call | `caller_neutral` states identical state transitions for identical calls by any caller, within the stated caller-neutral execution interface. There is no owner, submitter or permit field in the entry model. |
| Completed verification persists | `transaction_verified_monotone` and `stranger_preserves_verified` show that no modeled call, including a failed call or restart, revokes an existing verified flag. |

## Authentication and implementation premises

1. **Local record binding.** `InputBinds` says that the supplied index/context
   agrees with any successful prefix provenance for the active equal key.
   This is a local collision/binding requirement over the active operation,
   not an assertion that a finite hash is globally injective. It separately
   covers the outer key hash and the carried-state hash. Under this premise,
   recorded provenance implies the supplied state has the required prior prefix.
2. **Stage and plan correspondence.** The real fixed plan, field checks,
   segment order and stage return/revert behavior must refine `execute`.
   A valid prefix means the declared stages accepted it; it does not by itself
   establish cryptographic soundness or knowledge extraction.
3. **Caller neutrality of the execution interface.** The base passes no caller
   parameter to a stage, and its entry guards do not inspect `msg.sender`.
   A stage being `view` alone does not prove it ignores `tx.origin`, block
   environment or unrelated storage. The actual generated stages and fixed
   environment must justify the caller-neutral `execute` interpretation.
4. **Byte and integer representation.** `Carry` represents a successfully
   decoded `digest || ctx`. The typed `Digest` is the canonical unsigned
   bytes32 interpretation; source uint256 bounds and the exact key encoding
   remain source-correspondence obligations. The `none` state branch models
   the explicit short-state rejection. `Config.accept` must be exactly the
   32-byte encoding of `ZkCtx.ACCEPT`.
5. **EVM semantics and deployment identity.** The transaction wrapper assumes
   normal all-or-nothing EVM rollback and immutable, correctly bound stage
   modules. The empty initial-state theorem requires the actual constructor's
   fresh zero mappings; runtime code hash alone does not establish initialization.
   No gas-cap, compiler-correctness or final release-key theorem is supplied.

These are theorem interfaces or interpretation obligations, not project-defined
Lean axioms. The standalone audit checked all 42 dependency lists and found only
the project's ordinary logical foundations.

## Replay and griefing scope

A successful `begin` can recreate exactly the same record after a previous
step consumed it. `begin_rerecords` proves this behavior. Therefore a statement
that the same digest/index/state can **never** be used twice would be false for
the modeled source. There is no global single-use proof-session identifier.
The supplied no-replay result is valid between recording and consumption of
one record incarnation.

Strangers must follow the same checked transitions, cannot erase records with
failed calls, and cannot revoke completed verification. A stranger may execute
an accepted continuation first, consume the pending record and make the
original caller's duplicate call revert. The framework alone does not prove
uniqueness or eventual extendibility of accepted partial continuations. Thus it
does not establish front-running immunity, gas-cost fairness or liveness. Those
claims would need properties of the actual stages and network scheduling.
This is a scope boundary, not a claimed production proof-forgery or funds-loss
vulnerability.

## Compiled symbolic specifications

[`symbolic/SettlementHalmos.t.sol`](symbolic/SettlementHalmos.t.sol) imports the
**actual** `ZkStreamBase`. It uses a small two-step plan and deterministic test
stages which intentionally verify no cryptographic proof. Its ten `check_*`
functions cover fresh-record rejection, begin-only recording, no skipped index,
consumed-record replay, failed-call rollback, final-only verification, wrong
ACCEPT rejection, stranger completion, allowed restart and persistent verified.
Each check includes the corresponding Lean theorem names.

The harness compiled successfully with official **solc 0.8.39**, optimizer 200,
via-IR and Prague EVM settings. The exact source and compiled-runtime hashes are
in [validation/settlement-specs.json](validation/settlement-specs.json), and actual
compiler report output is in
[validation/settlement-solidity-compile.log](validation/settlement-solidity-compile.log).
Reproduce compilation from this Lean project directory with:

```sh
python3 scripts/settlement_specs.py --solc /path/to/solc-0.8.39
```

**Halmos and Kontrol were not executed in this delivery.** The included
`symbolic/foundry.toml` is an isolated test configuration for both harnesses.
With compatible Foundry/Halmos installed, the intended commands from this Lean
project directory are:

```sh
forge build --root symbolic
halmos --root symbolic --contract SettlementHalmos --function 'check_'
```

These runner invocations and tool-version compatibility were not executed here.
Use the symbolic engine's pinned supported release and retain its invocation,
solver/hash-model settings, paths explored and timeout status. Hash binding in
the symbolic engine is a modeling assumption, not a Keccak security proof.
The harness exercises the actual framework with test stages; final stage/plan
integration needs a separate run against the release artifacts.

At the reviewed Tacit pin, checked-in `ZkShrinkStream.sol` is an illustrative
begin-plus-two-step entry and `ZkShrinkStream.t.sol` explicitly uses stub stages.
Those files do not establish the release generator's pending code hash, final
step list or real-stage gas measurement. The generic Lean step-count model and
the concrete framework specs are intentionally separated from those release
claims.
