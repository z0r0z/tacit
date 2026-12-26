#!/usr/bin/env bash
# Milestone 12.6D acceptance (run on the SP1-capable host, e.g. WSL). Read-only with respect to the repository: all
# outputs go to $PINNED_EXEC_DIR. Stops at the first failure.
#
#   bash contracts/sp1/confidential/successor-migration-research/pinned-exec/accept.sh
#
# Scenarios: A = live-only coinbase blocks after S3 (fixtures/); B = Ethereum-first consume, overlapping A2 blocks and a
# state-changing live block (fixtures/state-change/).
#
# Optional:
#   PINNED_EXEC_DIR=<dir>          output directory (default ~/.cache/tacit-m126d/<UTC timestamp>)
#   CARGO_TARGET_DIR=<dir>         reuse existing build artifacts for the executor build
#   EXISTING_REFLECT_EXECUTE=<bin> also run an already-built upstream reflect-execute on the same inputs (parity only)
set -euo pipefail

PIN=55b5ccffd4cd19e10061c4b5e70658e36bc806a365d0f5535918392e7bf12c5b
REPO=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
R=$REPO/contracts/sp1/confidential/successor-migration-research
X=$REPO/contracts/sp1/reflect-exec
ELF=$REPO/contracts/sp1/confidential/elf/reflection-prover
FX=$R/pinned-exec/fixtures
OUT=${PINNED_EXEC_DIR:-$HOME/.cache/tacit-m126d/$(date -u +%Y%m%dT%H%M%SZ)}
mkdir -p "$OUT/state-change"
export PINNED_EXEC_DIR=$OUT
A_HEIGHTS="900265 900266 900267"
B_HEIGHTS="900262 900263 900264 900265"
step() { printf '\n== %s\n' "$*"; }

step "0. baseline and pins"
git -C "$REPO" rev-parse HEAD
[ "$(sha256sum "$ELF" | cut -d' ' -f1)" = "$PIN" ] && echo "ELF_PIN_OK $PIN"
(cd "$FX" && sha256sum -c SHA256SUMS)
(cd "$FX/state-change" && sha256sum -c SHA256SUMS)

step "1. research suite (expected at 18bd61838 + 12.6D: 82 unit passed / 4 ignored, 6 integration, 6 compile-fail doc)"
(cd "$R" && cargo test --release --locked 2>&1 | tee "$OUT/suite.log" | grep -E '^test result|FAILED|panicked')

step "2. export both worlds and compare with the checked-in fixtures"
(cd "$R" && cargo test --release --locked --lib export_pinned_exec -- --ignored 2>&1 | grep -E '^test result: ok. 2|FAILED|panicked')
cmp "$OUT/world.json" "$FX/world.json" && cmp "$OUT/state-change/world.json" "$FX/state-change/world.json" && echo "WORLDS_MATCH"

step "3. assemble inputs (assembleReflectionScanInput over the exact carried state) and compare with the fixtures"
node "$R/pinned-exec/gen-inputs.mjs" "$OUT"
node "$R/pinned-exec/gen-inputs.mjs" "$OUT/state-change"
cmp "$OUT/manifest.json" "$FX/manifest.json"
for h in $A_HEIGHTS; do cmp "$OUT/input-$h.json" "$FX/input-$h.json"; done
cmp "$OUT/state-change/manifest.json" "$FX/state-change/manifest.json"
for h in $B_HEIGHTS; do cmp "$OUT/state-change/input-$h.json" "$FX/state-change/input-$h.json"; done
echo "INPUTS_MATCH"
node "$R/pinned-exec/selfcheck.mjs" | tail -1

step "4. build the research executor (reflect-exec, no new dependencies, lockfile unchanged)"
git -C "$REPO" diff --quiet -- contracts/sp1/reflect-exec/Cargo.lock
(cd "$X" && cargo build --release --locked --bin reflect-execute-v2)
BIN=${CARGO_TARGET_DIR:-$X/target}/release/reflect-execute-v2

step "5. execute the pinned ELF once per block"
for h in $A_HEIGHTS; do REFLECT_ELF=$ELF "$BIN" "$OUT/input-$h.json" "$OUT/receipt-$h.json" | tee -a "$OUT/execute.log"; done
for h in $B_HEIGHTS; do REFLECT_ELF=$ELF "$BIN" "$OUT/state-change/input-$h.json" "$OUT/state-change/receipt-$h.json" | tee -a "$OUT/execute.log"; done

step "6. the executor refuses any other ELF"
cp "$ELF" "$OUT/tampered.elf" && printf '\x00' >> "$OUT/tampered.elf"
set +e; REFLECT_ELF=$OUT/tampered.elf "$BIN" "$OUT/input-900265.json" "$OUT/should-not-exist.json"; rc=$?; set -e
[ "$rc" = 3 ] && [ ! -e "$OUT/should-not-exist.json" ] && echo "TAMPERED_ELF_REFUSED"

if [ -n "${EXISTING_REFLECT_EXECUTE:-}" ]; then
  step "6b. parity with the already-built upstream reflect-execute"
  for h in $A_HEIGHTS; do REFLECT_ELF=$ELF "$EXISTING_REFLECT_EXECUTE" "$OUT/input-$h.json" | grep -E 'EXECUTE_OK|DIGEST_MATCH'; done
  for h in $B_HEIGHTS; do REFLECT_ELF=$ELF "$EXISTING_REFLECT_EXECUTE" "$OUT/state-change/input-$h.json" | grep -E 'EXECUTE_OK|DIGEST_MATCH'; done
fi

step "7. bind the real receipts and input files to both V2 cycles (and refuse reordered, skipped, extra, substituted)"
(cd "$R" && cargo test --release --locked --lib pinned_elf_receipts_drive -- --ignored 2>&1 | tee "$OUT/bind.log" | grep -E '^test |^test result: ok. 2|FAILED|panicked')

step "done"
(cd "$OUT" && sha256sum world.json manifest.json input-*.json receipt-*.json state-change/*.json | tee SHA256SUMS.out)
echo "ACCEPTANCE_OK $OUT"
