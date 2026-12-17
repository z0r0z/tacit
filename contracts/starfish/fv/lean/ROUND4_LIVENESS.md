# Round-four settlement continuation and conditional liveness

## Checked result and source scope

`Tacit/SettlementLiveness.lean` adds 20 kernel-checked theorems to the
source-directed `Settlement` model. Under a viable continuation policy and
local binding of consumed record keys, any finite history of calls preserves
the ability to finish the statement. A successful call that consumes the
protected continuation advances its index or verifies the statement. Actual
eventual verification additionally needs an explicit inclusion/recovery
fairness condition. These are L0 results with a documented L2 application
boundary; they do not establish an unconditional production liveness claim.

The reviewed framework is [ZkStreamBase.sol](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/src/zk/ZkStreamBase.sol).
Its bytes are unchanged from the round-three source pin. The generated Ziren
entry runtime is a separate artifact and is not identified with this framework
merely because both settle a stream in several transactions. A final entry
artifact/plan and its semantic correspondence remain release obligations.

## The continuation policy is explicit

For a fixed configuration `cfg` and statement digest `d`, `Policy cfg d`
contains a predicate `good i ctx` and three local conditions:

| Field | Exact requirement | Operational meaning |
|---|---|---|
| `ready` | A good context is at an index below `cfg.steps` and has a successful-prefix witness. | The frontier comes from the intended stream, with a step still to execute. |
| `closed` | Every successful execution from a good context at a nonfinal step produces another good context. | A caller cannot use an accepted alternate chunk to leave a recorded, permanently unfinishable continuation. |
| `enabled` | Every good context has some chunk and successful output; at the final step that output is `ACCEPT`. | At least one accepting continuation is available at each viable frontier. |

`closed` quantifies over **all** successful intermediate outputs, not only
chunks chosen by an honest prover. It allows distinct bytes and distinct
contexts with viable continuing semantics; bytewise uniqueness is unnecessary.
`enabled` is existential. It does not prove that a participant can efficiently
find, download, afford, or include the witness chunk. Neither condition has
been instantiated for the final production stages in this package.

The initial premise is also explicit. `begin_establishes_progress` proves that
a successful begin which returns a policy-good context establishes the initial
frontier. It does not assume that every digest admits a proof or every begin
output is good. Supplying an empty `good` predicate cannot establish this
initial premise for an unfinished statement.

## What a stranger can change

`Progress cfg d p s k` means either `verified[d]` is true, or the store contains
a good recorded context at some index at least `k`. Old records and records
recreated by another begin may coexist. They do not reduce this lower bound
on the surviving viable frontier.

`transaction_preserves_progress` considers every modeled call:

1. A rejected call rolls back and leaves the same frontier available.
2. A begin or a step consuming a different key preserves the protected record.
3. A successful step consuming the protected key advances that viable
   continuation or completes verification.

Case 3 uses `Settlement.CallBinds`: among the recorded, ready carries relevant
to this call, equality of record keys identifies the same index and carry.
This is a local computational binding interface, not global injectivity of a
finite hash. The existing `History` type carries this condition per call.
The model also makes calls caller-neutral through a fixed `cfg.execute`;
caller-dependent stage behavior must be ruled out or represented before
applying the theorem to a runtime.

`stranger_preserves_progress` and `history_preserves_progress` lift the result
to an arbitrary caller and arbitrary finite interleavings. Under the same
policy, `completion_after_interference` proves an existential completion using
at most `cfg.steps - k` additional successful continuation calls. The bound
does not count failed calls, restarts, unrelated traffic, transaction fees,
reorganizations, or elapsed time. It is not an efficient strategy theorem.

This is the precise sense in which a stranger cannot destroy completion
ability beyond executing a valid continuation. It does not preserve a
particular prover's preferred byte string, reimburse a failed raced call, or
guarantee censorship resistance.

## Eventual completion needs execution and fairness

`Execution cfg states calls` states that each next state is the result of the
modeled transaction. `ContinuationFair` states that, from every unfinished
viable frontier, some later included call successfully advances a viable
record at least that far. The caller of that successful call can be the
original participant or a stranger. This is an assumption about actual
inclusion, availability, and recovery after races, not about submission alone.

`continuation_fair_implies_progress_fair` derives increasing progress from
that call-level condition. `eventual_verified_of_continuation_fairness` then
proves that verification is reached and remains true at all later modeled
times. The proof has no finite unwind bound. The fixed number of stream
indices supplies the terminating rank.

To instantiate these results, establish that the stage code, plan, inputs,
environment and behavior represented by `cfg` stay fixed or continue to meet
the policy; that successful continuations remain available; that enough gas
and transaction resources exist; and that valid calls are eventually included
on the chain whose history is being modeled. If stages depend on mutable
external state, caller identity, block conditions, or later code replacement,
the current fixed-function interface needs a corresponding refinement.

## Returned context and public recovery

`nonfinal_returns_viable_carry` proves that nonfinal success returns the exact
good context whose successor key was recorded. Public recovery of that return
value is separate. The reviewed `ZkStreamBase.sol` declares only `Verified`;
it does **not** emit `StateRecorded`. Ordinary transaction receipts therefore
do not supply a context event from this framework. Recovery may instead use
the input/state plus deterministic re-execution, a suitable trace service,
or a separately checked runtime that actually emits the context.

The [generated-entry script](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/programs/ziren-entry.sh)
and [frontrun diagnostic](https://github.com/z0r0z/tacit/blob/f818d3562ad6d63bdcda027eb569a26e15e5c780/contracts/starfish/fv/ziren/frontrun.py)
refer to `StateRecorded` in another generated runtime. That diagnostic is not
silently reused as evidence of an event in `ZkStreamBase`, and no new
front-running experiment is claimed here.

## Replay scope and remaining work

Replay refusal remains per recorded attempt. A new successful begin can
recreate a consumed key. Neither the safety nor the liveness model asserts
that one statement/state may be recorded only once forever. Recreated old
records do not revoke an already true verified flag or erase the continuing
frontier under the stated conditions.

Remaining: instantiate the policy for the final plan and real stages; relate
their Rust/bytecode behavior to `cfg.execute`; establish local key/statement
binding, public continuation availability, resources and fairness; and
reconcile these source-level facts with the final generated entry. Symbolic
tests of the two-step fixture can check its concrete storage behavior, but do
not discharge these production-stage and scheduler premises.

The exact theorem inventory is in `round4-liveness-map.json`, the complete
project index in `README.md`, and transitive logical dependencies in
`validation/axioms.txt`. There are no new project-defined axioms.
