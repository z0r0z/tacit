#!/usr/bin/env bash
# Builds the reference-vector harness: the HorizenLabs Poseidon2 reference code (pinned commit, files checked by
# SHA-256 and copied unmodified) plus a stub trait and main.rs. Usage:
#   tools/pool-v2/p2ref/fetch.sh <workdir>        # fetch + build into <workdir>; prints the binary path
#   <binary> < inputs.txt                          # each line "<t> <hex>..." -> "<t> <hex>..." (the permutation)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
work="${1:?usage: fetch.sh <workdir>}"
commit=055bde3f4782731ba5f5ce5888a440a94327eaf3
base="https://raw.githubusercontent.com/HorizenLabs/poseidon2/$commit/plain_implementations/src"
mkdir -p "$work/src/fields" "$work/src/poseidon2" "$work/src/merkle_tree"
get() { curl -sSfL -o "$work/src/$2" "$base/$1"; echo "$3  $work/src/$2" | shasum -a 256 -c - >/dev/null; }
get poseidon2/poseidon2_instance_bls12.rs poseidon2/poseidon2_instance_bls12.rs 648d7fbc7be21aac9fae3e30e79f547081daefbe1cd93930713ee31ea90adfcb
get poseidon2/poseidon2.rs poseidon2/poseidon2.rs 09e1e033ca02ca9c136510cb4ffc619d4dc869b7cc97b0c3ee06152b1793360c
get poseidon2/poseidon2_params.rs poseidon2/poseidon2_params.rs "$(cat "$here/sha256/poseidon2_params.rs")"
get fields/bls12.rs fields/bls12.rs "$(cat "$here/sha256/bls12.rs")"
get fields/utils.rs fields/utils.rs "$(cat "$here/sha256/utils.rs")"
get utils.rs utils.rs "$(cat "$here/sha256/root_utils.rs")"
cp "$here/Cargo.toml" "$work/Cargo.toml"
cp "$here/src/main.rs" "$work/src/main.rs"
printf 'pub mod bls12;\npub mod utils;\n' > "$work/src/fields/mod.rs"
printf 'pub mod poseidon2;\npub mod poseidon2_params;\npub mod poseidon2_instance_bls12;\n' > "$work/src/poseidon2/mod.rs"
printf 'pub mod merkle_tree_fp {\n    pub trait MerkleTreeHash<F> {\n        fn compress(&self, input: &[&F]) -> F;\n    }\n}\n' > "$work/src/merkle_tree/mod.rs"
(cd "$work" && CARGO_TARGET_DIR="$work/target" CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-2}" nice cargo build -q)
echo "$work/target/debug/p2ref"
