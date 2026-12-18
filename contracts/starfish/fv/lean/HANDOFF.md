# Handoff

This is a Lean 4.19.0 project (`tacit-proofs`) with the scripts and evidence that tie its models to the sources they read. This page says how to validate it, how to move it when a source changes, and where the evidence is.

## Validate

From `contracts/starfish/fv/lean`:

```sh
python3 scripts/setup_symbolic.py
python3 scripts/setup_pin_checker.py
python3 scripts/validate.py --clean --fetch-external \
  --solc "$PWD/.cache/tools/solc-0.8.39" \
  --cast "$PWD/.cache/tools/cast-v1.10.1"
```

`validate.py` checks the pinned sources, builds and audits the proofs, checks the documentation index, reruns the differentials against the real Rust and Solidity, regenerates the parameter and spend-security reports, compiles the symbolic harnesses and checks the entry-code pin. It stops at the first failing step; `validation/verification.log` keeps the output and exit status of each step. `.github/workflows/tacit-lean.yml` runs the same command on every change to a pinned source.

Tools are Lean 4.19.0, Rust 1.100.1, Python 3, solc 0.8.39, Solady v0.1.26 and Foundry cast 1.10.1. The setup helpers install the pinned Linux x86-64 binaries; on another platform pass a native solc and cast. The full validation downloads immutable dependencies.

The proofs alone: `lake build`, then `python3 scripts/audit_axioms.py` and `python3 scripts/check_documentation.py`.

## Move the pins after a source change

[source-lock.json](source-lock.json) names, for each `z0r0z/tacit` file the models read, the last public commit that changed it and the file's sha256 at that commit; `current_tacit` is the newest of those commits. The external inputs (Ziren, Plonky3, the calculator gist) are pinned at one revision each. `scripts/check_sources.py` fails when a file differs from its pin, and a failure means a model may no longer describe its source. It also fails when the Ziren commit of the lock differs from a `rev` in `ziren-block/host/Cargo.toml` or from the Ziren commits in `programs/pins.json`, because the parameter models read the Ziren tree the block program is built from.

1. Review the models against the new bytes: list the functions that changed, update the Lean definitions and the theorems that read them, rebuild. A pin records which bytes were read, so it moves only after this review.
2. Rebase onto `origin/main`, then run `python3 scripts/repin.py --fetch`. It refuses unless the working tree holds exactly the public bytes of every pinned file; it then rewrites the lock entries and `validation/source-review.json` and reruns the source and relation-binding checks. With `--solc S --solady-dir D [--cast C]` it also refreshes the compiled reports. `--check` changes nothing and exits 1 when the lock or `validation/source-review.json` differs from what a re-pin would write.
3. Run `scripts/validate.py` as above; it rewrites the remaining reports that record the source commit.
4. Regenerate the theorem index with `python3 scripts/check_documentation.py --write`, and confirm the counts quoted in [README.md](README.md), [LIMITATIONS.md](LIMITATIONS.md) and [../OVERVIEW.md](../OVERVIEW.md) against `validation/theorems.json`.

## Evidence

| File | Records |
| --- | --- |
| `validation/theorems.json`, `validation/axioms.txt` | every theorem, and the axioms each depends on |
| `validation/source-review.json` | the public git object each pinned source was read at |
| `validation/*-differential.json` | corpus size, source hashes and mismatches of each differential against the real Rust and Solidity |
| `validation/current-parameters.json`, `validation/private-geometry.json` | the parameter tables and private-stage values, reproduced from the pinned Ziren sources |
| `validation/spend-security.json` | the 32-query spend accounting and the probe of the real AIR |
| `validation/relation-binding.json`, `validation/entry-pin.json` | the spend relation against its source, and the entry-code check |
| `validation/settlement-specs.json`, `validation/solvency-solc.json`, `validation/symbolic-evidence.json` | the compiled symbolic harnesses and their mapping to Lean statements ([SYMBOLIC.md](SYMBOLIC.md)); no solver result is recorded |

## Boundaries

The logical foundations are `propext`, `Classical.choice` and `Quot.sound`; there is no project-defined axiom and no proof hole. Source hashing and finite tests are correspondence evidence: they do not change a theorem's premises. [AXIOMS.md](AXIOMS.md) lists the premises, [LIMITATIONS.md](LIMITATIONS.md) says what is not proved, and [REMAINING.md](REMAINING.md) lists the open work.
