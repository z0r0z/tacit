# Round-two agent handoff

## Start here

This is a checked partial implementation bridge for the [round-two brief](https://gist.github.com/z0r0z/85b55607c656a90613f34f33ce19f0cf).
The Git bundle is based on **c04d14c19557d446b238364cfff8e128645e3aea** and carries branch
**proof/lean-round2-2026-12-09**. Production source is unchanged. All changes are
under `contracts/starfish/fv/lean/` plus its read-only GitHub Actions workflow.

Read these files in order:

1. [README.md](README.md): task levels, exact source pins, validation and the complete theorem index.
2. [AXIOMS.md](AXIOMS.md): the logical foundations and every named implementation/cryptographic premise.
3. [REMAINING.md](REMAINING.md): precise residual tasks, distinguishing completed slices from open connections.
4. [FINDINGS.md](FINDINGS.md): the TAC currency-projection mismatch, generalized-height scope and stale final-mix prose.
5. The domain notes: [spend](SPEND_BRIDGE.md), [block](ROUND2_N3.md), [Merkle](ROUND2_MERKLE.md), [statement/contract](ROUND2_STATEMENT_CONTRACT.md), [resolver/security](validation/round2-security.md).

## Import the bundle into an existing Tacit clone

First make sure the exact base commit exists in the local clone. From its root,
with the bundle downloaded beside the clone, run:

```sh
git bundle verify ../tacit-v2-lean-round2.bundle
git fetch ../tacit-v2-lean-round2.bundle refs/heads/proof/lean-round2-2026-12-09:refs/heads/proof/lean-round2-2026-12-09
git switch proof/lean-round2-2026-12-09
cd contracts/starfish/fv/lean
python3 scripts/validate.py --clean --fetch-external
```

If that branch already exists with unrelated work, fetch to a new local branch
name rather than force-updating it. The bundle needs the stated base history;
it is not a clone of the entire upstream repository.

The ZIP provides the proof project, pinned local source inputs, Rust crates
needed by the focused checks, and its CI workflow in the same relative layout.
It omits Git history, build caches and dependency downloads. Lean 4.19.0 can
check the Std-only proofs offline once installed. Complete validation also
needs Python 3, Rust 1.100.1, and network access or populated Cargo caches for
locked Rust dependencies; source alignment and resolver input retrieval use
immutable public source URLs.

## What changed

There are 343 checked theorem declarations, 208 more than round one. Mathematical
M9 is closed by the concrete primality and no-zero-divisors proofs. The new
shared application hash is the actual feed-forward construction.

N2 now proves conservation from the source-ordered non-chip AIR transcription,
plus local wiring, selector and position consequences, shape metadata and
public-value encoding facts. The Poseidon chip, proof acceptance, fixed-key
identity, actual codec and full witness assembly boundaries remain named.

N3 now derives the numerical effects/flow/settlement projection, ordered indexed
insertion, freshness and duplicate refusal. The generic two-write Merkle proof
derives updated roots and complete record-array correspondence for genuine
paths. Builder caches and adversarial authentication remain open.

N4 proves exact 18-word / 576-byte encoding and all field packing, plus injective
seven-list preimages. Its byte comparison executes copied actual Rust bodies;
the Solidity adapter is handwritten and source-guarded. Digest-to-list binding
and compiler/EVM semantics are not proved by these encoding results.

N5 adds record-to-aggregate accounting, freeze/exodus scaling, finite aggregate
payout bounds, commit/bind timing, skip/stuck arithmetic and one-time TAC backing.
Full entry-point/revert/token semantics and currency-aware switched histories
remain open.

N6 adds actual selected resolver execution across heights 4–26 and exact
certificates for 138 query minima and 547 fold floors. The 27-event union example
is explicitly conditional, including an assumed batching bound. No new L3 or
L4 security reduction is claimed.

## Validation records

The common driver writes actual command output to [verification.log](validation/verification.log).
The axiom audit writes [axioms.txt](validation/axioms.txt) and the complete
[theorem inventory](validation/theorems.json). Per-check JSON reports and the
resolver source harness are retained in `validation/`.

The checks cover pricing (134,304 comparisons), spend arithmetic (3,767 vectors),
all 1,792 fixed-layout cells, four focused actual spend tests, nullifier insertion
(768 cases), statement encoding (346 cases), and all 50 returned resolver
configurations. Finite comparisons provide implementation evidence; they do not
replace universal semantic or cryptographic proofs.

## Suggested continuation

Continue with the concrete residuals in `REMAINING.md`: full spend witness
assembly and key/decoder correspondence; full block control flow and builder
cache refinement; then storage/EVM/currency-history refinement. Obtain the exact
corrected batching theorem before claiming its numerical result. Keep every
new theorem's individual English statement, source link and axiom audit current.
Do not promote this delivery to a whole-program, whole-contract or quantum
security claim.
