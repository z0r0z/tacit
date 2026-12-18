#!/bin/bash
# Copy sp1-prover 6.2.4 from the cargo registry into vendor/ and apply sp1-prover-nonce.patch (see Cargo.toml).
set -euo pipefail
cd "$(dirname "$0")"
V=6.2.4
src=$(ls -d "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/sp1-prover-$V 2>/dev/null | head -1 || true)
if [ -z "$src" ]; then
  # fetch it once without the patch in the way
  d=$(mktemp -d); trap 'rm -rf "$d"' EXIT
  printf '[package]\nname="f"\nversion="0.0.0"\nedition="2021"\n[dependencies]\nsp1-prover="=%s"\n' $V > "$d/Cargo.toml"
  mkdir "$d/src"; : > "$d/src/lib.rs"; (cd "$d" && cargo fetch -q)
  src=$(ls -d "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/sp1-prover-$V | head -1)
fi
rm -rf vendor/sp1-prover; mkdir -p vendor; cp -R "$src" vendor/sp1-prover
patch -s -d vendor/sp1-prover -p1 < sp1-prover-nonce.patch
grep -q "inputs\[3\] and the nonce from inputs\[4\]" vendor/sp1-prover/src/worker/node/full/mod.rs
echo "vendor/sp1-prover: sp1-prover $V with the nonce patch"
