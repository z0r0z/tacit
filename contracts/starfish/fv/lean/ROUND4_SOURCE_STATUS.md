# Round four M2: reviewed source and runtime pin checks

## Reviewed snapshot, pending final pin

The current reviewed Tacit source is
`f818d3562ad6d63bdcda027eb569a26e15e5c780`. The round-four brief named
`bb9cc015b5f42e07a917e280441bcb76c93956d4`; the subsequent `f818d35` changes
only `docs/QUANTUM-STATUS.md` and `docs/V2-AUDIT-GUIDE.md` to qualify spend
grinding credit and event accounting. The 28 previously locked local source
inputs remain byte-for-byte identical, and their bytes were checked against
the named Git snapshot before repinning.

The brief explicitly reserves a separately named **final pin commit** after
the key-map rerun and regenerated program keys, entry code hash and codePins.
That commit has not been supplied. Accordingly `source-lock.json` contains
`final_pin_commit: null` and `release_artifacts_final: false`. The current
bundle is a review package against the latest reviewed source; it is not the
requested final-release repin. This missing external input is preserved as
an open gate rather than inferred from the PR branch head.

Ziren remains pinned to `6a9a8f27af5573394a4ee6965e16056d7e473a7d`, with the
accounting introduction at `16fd2fe734f8d172569ebe6baaa8df52258b671a`.
Historical resolver fixtures remain explicitly attached to `7b8ba29`.
The earlier calculator snapshot remains an immutable historical input with
the private-fold convention now resolved in `ROUND4_PRIVATE_GEOMETRY.md`.
No new whole-Ziren build or runtime qualification is implied by selected
fragment execution or the byte identity of source files.

## What was changed

`programs/check-entry-code.py` implements an exact file-to-pin check.
`programs/pins.sh` exposes it as:

```sh
bash programs/pins.sh ziren-entry-code /path/to/runtime.hex \
  --cast /path/to/cast
```

By default it uses the adjacent `programs/pins.json`; `--pins /path/to/pins.json`
can select a reviewed alternate file. The command never writes a pin. It
accepts a nonempty, even-length hexadecimal byte sequence, optionally prefixed
by `0x`, with whitespace allowed. It rejects artifact JSON, unresolved
placeholders, invalid bytes, missing/short/zero pins, and malformed JSON object
shapes. Pin failures and backend failures return structured JSON errors.

The exact supplied bytes are hashed with **Ethereum Keccak-256**, including
any patched immutable values and metadata that are part of that runtime.
They are not hashed with standardized SHA3-256. The checker exercises known
empty-input and `abc` Keccak vectors before comparing the runtime hash, uses
stdin to avoid shell interpolation and argument-size limits, and validates
the backend's complete digest output.

| Exit | Meaning |
|---|---|
| 0 | Exact supplied runtime hash equals the complete nonzero pin. |
| 1 | Hash comparison completed and differs. |
| 2 | Invalid input, malformed configuration or failed hash backend. |

The output identifies expected and actual Keccak hashes, byte length,
SHA-256 of the runtime and source hex file, pins-file SHA-256, backend version,
and the explicit `deployment_identity_verified: false` scope. `pins.sh`
propagates checker rejection. Existing program-key and application/recursion
binding commands retain their prior behavior.

## Observed fixture result

The checked-in `test/fixtures/ziren-streaming-entry.hex` contains **13,338
runtime bytes** and matches the currently observed pin:

```text
Keccak-256:
0xcb04bb9a489b4ab750707177b9fee0a3a388514927cf98f80e08da4e7d6fee06
Runtime SHA-256:
e3a66c0b6ca6701a10e0680a3225bc23b1bced62dcec971bc903d49a44e6fdd0
Hex-file SHA-256:
31bd6027505d0cc13a94a98881152e00111e6d9f3e3281051d7bab348b3e9d15
Observed pins.json SHA-256:
c602109e4d0464bd2f9f648c6c21ceb952447816b412569f491c603b8c535368
```

This is deliberately a **supplied-file equality** result. Hex syntax cannot
tell whether a user has supplied runtime bytes, creation bytes, a compiler
template, or bytes from another chain. The input's origin must be established
separately. A match does not prove a deployed address contains those bytes,
that the build incorporated the final key map, or that the runtime implements
the intended program and settlement plan.

`scripts/check_entry_pin.py` exercises 13 reproducible cases: the real fixture
match; a changed-runtime mismatch; empty, odd, nonhex and JSON runtime inputs;
missing, zero and short pins; list-valued pins, a null Ziren object and invalid
JSON; and a deliberately SHA3-derived pin. The actual output is in
`validation/round4-entry-pin.json`. An independent review also exercised
backend rejection paths; no backend error was accepted as a match.

## Tool provenance and source-lock boundaries

`scripts/setup_pin_checker.py` downloads Foundry cast v1.10.1 for Linux x86-64,
checks the complete release archive SHA-256, extracts only the regular cast
member, and verifies a cached binary against its receipt. The reviewed archive
hash is:

```text
577ba5548f74748c7e75bd324a98084b8812b1a34001b5c9527c832975ad06bc
```

The reported Foundry commit is
`7c15a1dd0ca75f2b4d6d7961ac55aacbe5cf6378`. The helper does not replace an
unexpected existing cache. Other platforms may supply their native cast;
the checker still runs the Keccak vectors, and that backend's identity is
recorded. Test vectors are a conformance guard, not a proof of the binary's
complete implementation.

The main source lock records 81 reviewed inputs and their exact hashes.
Supplemental manifests identify the codec, geometry and spend/stripe inputs.
`validation/round4-source-repin.json` records the old/new local pin comparison
and the upstream `pins.sh` hash. Because `pins.sh` is modified by this
deliverable, its edited bytes are not falsely attributed to the upstream
commit. The checker-validation report records the actual edited tool hashes.
New proof/validator files are identified by the deliverable commit and archive
manifest rather than by a fabricated upstream source pin.

## Closing the final artifact gate

When the named final commit is available, compare its affected source,
configuration, key-map, plan and runtime inputs with this reviewed snapshot.
Revisit any affected model or certificate before updating source hashes.
Then reproduce the actual build/key-map outputs, run the existing
`ziren-entry` application/recursion-root binding check, and run the new
`ziren-entry-code` check on the exact final runtime bytes. Record the full
final source/keys/plan/code identities and re-run the relevant validations.

If deployment identity is claimed, independently fetch the actual runtime
from the specified chain/address and compare those bytes with the pinned
runtime; a local fixture is insufficient. No deployment, final key-map build,
codePins authentication, schedule digest regeneration or final gas measurement
was performed by this package. The symbolic-result and native stripe-cap
gates are independently tracked in their round-four reports.
