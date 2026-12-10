#!/bin/sh
# Rebuilds the v2 wallet's browser glue (dapp/tacit_wallet_v2.js, .d.ts, _bg.wasm) from the starfish wallet crate, in one command:
#   sh tools/starfish-wallet-glue.sh [wallet crate dir]
# WALLET (or the first argument) names the crate (default: the starfish-spec worktree's), CARGO_TARGET_DIR its build directory and
# WASM_BINDGEN a wasm-bindgen CLI of the version the crate pins. Run `npm run build` after it, so the pages' cache-bust stamps follow.
# The wasm records the compiler that made it (`rustc` in its producers section): the one in the repo was built by rustc 1.100.1, so run this with
# RUSTUP_TOOLCHAIN=1.100.1 (rustup toolchain install 1.100.1 --profile minimal --target wasm32-unknown-unknown) for a binary of the same make. The bytes still differ by
# build host and source paths; compare function by function (the exports, and the same calls through both) rather than by hash.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
WALLET=${1:-${WALLET:-/Users/z/tacit-wt-starfish/contracts/starfish/wallet}}
export CARGO_TARGET_DIR=${CARGO_TARGET_DIR:-/Users/z/tacit-wt-wallet/contracts/starfish/wallet/target}
export CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
pin=$(sed -n 's/^wasm-bindgen = { version = "=\([0-9.]*\)".*/\1/p' "$WALLET/Cargo.toml")
BINDGEN=${WASM_BINDGEN:-}
if [ -z "$BINDGEN" ]; then
  for b in "$(command -v wasm-bindgen || true)" "/private/tmp/wasm-bindgen-$(echo "$pin" | cut -d. -f3)/bin/wasm-bindgen"; do
    [ -x "$b" ] && [ "$("$b" --version | cut -d' ' -f2)" = "$pin" ] && BINDGEN=$b && break
  done
fi
[ -n "$BINDGEN" ] || { echo "need wasm-bindgen $pin (cargo install wasm-bindgen-cli --version $pin --root /private/tmp/wasm-bindgen-$(echo "$pin" | cut -d. -f3)), or set WASM_BINDGEN" >&2; exit 1; }
(cd "$WALLET" && cargo build --release --locked --lib --target wasm32-unknown-unknown --no-default-features --features wasm)
"$BINDGEN" --target web --out-dir "$here/dapp" --out-name tacit_wallet_v2 "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/tacit_wallet_v2.wasm"
rm -f "$here/dapp/tacit_wallet_v2_bg.wasm.d.ts"
echo "glue from $(cd "$WALLET" && git rev-parse --short HEAD) written to dapp/tacit_wallet_v2*"
