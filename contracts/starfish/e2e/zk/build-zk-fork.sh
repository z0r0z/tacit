#!/bin/bash
# Builds the zk leg's shrink binary (zkshrink-leg.rs) from our Ziren fork at exactly the pinned commit, reproducibly:
#
#   zk/build-zk-fork.sh <fork tree> [<work dir>]
#
# <fork tree> is a checkout of the fork, or an unpacked `git archive <commit>` of it (the box has no copy of the repository). Its
# content must be the commit programs/pins.json `ziren_zk` names: the git tree id of the files is recomputed and compared with the
# pinned `tree`, so a tree with any other byte is refused whatever it calls itself. The build runs on a copy at <work dir>/src
# (default /tmp/tacit-zk-fork) with the pinned toolchain (`toolchain`, the fork's own rust-toolchain.toml), `--locked`, feature `zk`,
# its target directory <work dir>/target. It prints the binary's path on its last line. The shrink key it makes is checked against the
# pinned `shrink_key_id` by the binary itself on every proof; `pins.sh ziren-zk` runs this build and that check end to end.
set -euo pipefail
[ $# -ge 1 ] || { echo "usage: build-zk-fork.sh <fork tree> [<work dir>]" >&2; exit 2; }
SRC=$(cd "$1" && pwd)
WORK=${2:-/tmp/tacit-zk-fork}
HERE=$(cd "$(dirname "$0")" && pwd)
PINS=$(dirname "$(dirname "$HERE")")/programs/pins.json
pin() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ziren_zk"][sys.argv[2]])' "$PINS" "$1"; }
TREE=$(pin tree) TOOLCHAIN=$(pin toolchain)

rm -rf "$WORK/src" && mkdir -p "$WORK/src"
(cd "$SRC" && tar cf - --exclude=./target --exclude=./.git .) | (cd "$WORK/src" && tar xf -)
got=$(cd "$WORK/src" && export GIT_DIR="$WORK/tree.git" GIT_WORK_TREE=. && rm -rf "$GIT_DIR" && git init -q && git add -Af . && git write-tree)
rm -rf "$WORK/tree.git"
[ "$got" = "$TREE" ] || { echo "build-zk-fork: the tree is $got, not the pinned fork tree $TREE" >&2; exit 1; }
grep -q "channel = \"$TOOLCHAIN\"" "$WORK/src/rust-toolchain.toml" || { echo "build-zk-fork: the fork names another toolchain than $TOOLCHAIN" >&2; exit 1; }

cp "$HERE/zkshrink-leg.rs" "$WORK/src/crates/prover/examples/zkshrink_leg.rs"
printf '\n[[example]]\nname = "zkshrink_leg"\nrequired-features = ["zk"]\n' >> "$WORK/src/crates/prover/Cargo.toml"
cd "$WORK/src"
export CARGO_TARGET_DIR="$WORK/target" RUSTUP_TOOLCHAIN="$TOOLCHAIN" ZKM_SKIP_PROGRAM_BUILD=true
cargo build --release --locked -p zkm-prover --features zk --example zkshrink_leg >&2
echo "$WORK/target/release/examples/zkshrink_leg"
