#!/usr/bin/env bash
# Rebuilds the block program for one leg of the verifier set and checks its pin in pins.json, or records it with --write.
#
#   programs/pins.sh sp1   [--write]   SP1 6.10 (`sp1up`), protoc, rustup's nightly-2026-03-04
#   programs/pins.sh ziren [--write]   Ziren's guest toolchain (`zkmup`, release 20260917), nightly-2026-09-17; the guest's RUNTIME (zkm-zkvm: entrypoint,
#                                      allocator, input reads) is OUR fork's, staged from the git commit pins.json `ziren.guest_runtime_commit` of the
#                                      checkout ZIREN_FORK_TREE names (guest/Cargo.toml's [patch]); the host's SDK is our fork at the commit its Cargo.toml
#                                      pins (df22272f)
#   programs/pins.sh ziren-entry <program.json> <fork vk_root.bin> [--write]
#                                      the Ziren shrink entry's baked application key (`public_binding.application` of the generator's
#                                      compiled program, Ziren's koalabears_to_bn254) is the block program's key (`ziren.program_vkey`)
#                                      and its baked recursion root is the fork's `vk_root.bin` (and the pinned `ziren_zk.vk_root`);
#                                      it refuses an entry built over any other program (--write records `ziren.entry_application`,
#                                      `ziren.entry_recursion_root` and `ziren_zk.vk_root`)
#   programs/pins.sh ziren-entry-code <runtime.hex> [--cast /path/to/cast]
#                                      check exact runtime Keccak-256 against ziren.entry_codehash; never writes pins
#   programs/pins.sh ziren-zk <fork tree> [<compressed proof dir>]
#                                      the zk leg's shrink (our Ziren fork, pins.json `ziren_zk`: commit, git tree, toolchain): builds
#                                      it with e2e/zk/build-zk-fork.sh, which refuses any other tree; given a `prove_input prove`
#                                      directory of a block, also shrinks it and checks the zk shrink key id is `shrink_key_id` (the
#                                      id depends on the shrink program's shape alone, the same for every block; about 4 min, 10 GB)
#
# The Ziren guest's runtime: the guest depends on upstream's zkm-zkvm (d991994c) and `guest/Cargo.toml` redirects it by a path [patch] to
# `../../../ziren-fork/crates/zkvm/entrypoint`, i.e. $ROOT/ziren-fork once staged. The `ziren` leg therefore
# - needs pins.json `ziren.guest_runtime_commit` to be a 40-hex commit (it is a marked placeholder until the final guest is built against the
#   final fork head: the run stops while it is), and ZIREN_FORK_TREE to be a git checkout of the fork whose HEAD is that commit and whose
#   Cargo.toml, crates/zkvm and crates/primitives are clean (anything else stops the run);
# - stages those paths from the commit (git archive, not the working tree) at $ROOT/ziren-fork, next to $ROOT/starfish;
# - resolves the staged guest with `cargo metadata --locked` and refuses it, before any build, unless its zkm-zkvm, zkm-lib and zkm-primitives
#   are the fork's path crates (programs/check-guest-runtime.py, which also self-tests first): a guest built without the redirect is never pinned.
# The ELF pin (`ziren.elf_sha256`) is that of whatever guest this recipe builds, so it moves when the runtime does: re-pin with --write.
#
# The build is the same on every Linux x86-64 machine with those toolchains (no Docker is needed):
# - the sources (block, spend, vendor and the leg's directory; the Ziren fork's runtime crates besides) are staged at one fixed path, and the cargo home is reached through a
#   link at another ($ROOT/cargo, ROOT fixed at /tmp/tacit-v2-guests: no other root reproduces the pins), so every path the compiler sees is the same everywhere (they would otherwise move the program's code a little,
#   even with the paths it carries remapped);
# - dependencies are locked (each guest's and host's Cargo.lock), and the toolchains are pinned (each host's rust-toolchain.toml;
#   the guests' rustc is SP1's `succinct` or Ziren's `zkm`);
# - the host's `pin` binary prints the SHA-256 of the ELF it embeds and the program key.
# The host built there ($ROOT/target-<leg>/release) embeds exactly the pinned program: build a leader's host the same way. Each run
# rebuilds the guests from nothing (their target directory and the host's own build are removed first, so its build script runs
# again); the host's dependencies are kept. PINS_FEATURES builds the host with those cargo features (`cuda` for the SP1 leg's GPU
# prover): the check then covers the host the leader runs, and its `prove_input` is built with the same features.
set -euo pipefail
# the Ziren host's gnark library is built with Go
[ -d /usr/local/go/bin ] && export PATH="/usr/local/go/bin:$PATH"
leg=${1:?usage: pins.sh sp1|ziren [--write] | ziren-entry <program.json> <vk_root.bin> | ziren-entry-code <runtime.hex> | ziren-zk <fork tree> [<compressed proof dir>]}
write=${2:-}
here=$(cd "$(dirname "$0")" && pwd)
starfish=$(dirname "$here")
ROOT=/tmp/tacit-v2-guests
# The staging path is part of what the compiler sees, so the pins only reproduce at this one root.
if [ -n "${PINS_ROOT:-}" ] && [ "$PINS_ROOT" != "$ROOT" ]; then
  echo "pins.sh: PINS_ROOT=$PINS_ROOT refused: the pins reproduce only at $ROOT (the path is built into the program); unset it" >&2
  exit 2
fi
if [ "$leg" = ziren-entry-code ]; then
  runtime=${2:?exact entry runtime hex file required}
  shift 2
  python3 -I "$here/check-entry-code.py" "$runtime" "$@"
  exit 0
fi
if [ "$leg" = ziren-entry ]; then
  # the binding check (programs/check-binding.py): the baked application key is the pinned block program's, the baked recursion root is
  # the fork's vk_root.bin (and the pinned `ziren_zk.vk_root`, when pinned); --write records both
  python3 -I "$here/check-binding.py" "${2:?the compiled program.json of the generator}" "$here/pins.json" "${3:?crates/verifier/bn254-vk/vk_root.bin of the fork}"
  # The FIRST pin of the recursion root (`ziren_zk.vk_root` absent) is what every later deployment is compared with, and the one file the
  # operator names (the fork's vk_root.bin) would be both the value and its only witness. So the first pin needs a second, independent
  # derivation: INDEPENDENT_VK_ROOT names a file holding the root derived from the reviewed Ziren tree and its complete key map by a tool other
  # than the one that wrote vk_root.bin (32 bytes, or 64 hex digits). Without it, or when it differs, nothing is pinned or accepted. Once
  # pinned, a different root is refused as before.
  python3 -I - "$here/pins.json" "$2" "$3" "${4:-}" "${INDEPENDENT_VK_ROOT:-}" <<'PY'
import json, sys
path, prog, rootbin, write, independent = sys.argv[1:6]
b = json.load(open(prog))["metadata"]["public_binding"]
bn = lambda ws: sum(w << (31 * (len(ws) - 1 - i)) for i, w in enumerate(ws))
app = "0x" + bn(b["application"]).to_bytes(32, "big").hex(); root = "0x" + bn(b["recursion_root"]).to_bytes(32, "big").hex()
pins = json.load(open(path))
if "vk_root" in pins["ziren_zk"]:
    if pins["ziren_zk"]["vk_root"] != root:
        sys.exit("ziren-entry: the baked recursion root is not the pinned ziren_zk.vk_root")
else:
    if not independent:
        sys.exit("ziren-entry: no recursion root is pinned yet, and the first pin needs an independent derivation of it: set INDEPENDENT_VK_ROOT to a file holding the root derived from the reviewed Ziren tree and its complete key map")
    raw = open(independent, "rb").read()
    try:
        text = raw.decode().strip()
        other = bytes.fromhex(text.removeprefix("0x")) if len(text.removeprefix("0x")) == 64 else raw
    except (UnicodeDecodeError, ValueError):
        other = raw
    if len(other) != 32 or "0x" + other.hex() != root:
        sys.exit("ziren-entry: the independently derived recursion root is not the baked one")
if write == "--write":
    pins["ziren"]["entry_application"] = app; pins["ziren"]["entry_recursion_root"] = root; pins["ziren_zk"]["vk_root"] = root
    line = lambda d: "{ " + ", ".join(f'"{k}": {json.dumps(v)}' for k, v in d.items()) + " }"
    with open(path, "w") as f:
        f.write("{\n" + ",\n".join(f'  "{k}": {line(v)}' for k, v in pins.items()) + "\n}\n")
print("ziren-entry: matches")
PY
  exit 0
fi
if [ "$leg" = ziren-zk ]; then
  bin=$("$starfish/e2e/zk/build-zk-fork.sh" "${2:?the fork tree}" "$ROOT/ziren-zk" | tail -1)
  echo "ziren-zk: built $bin from the pinned tree"
  if [ -n "${3:-}" ]; then
    id=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ziren_zk"]["shrink_key_id"])' "$here/pins.json")
    out=$(mktemp -d); trap 'rm -rf "$out"' EXIT
    "$bin" "$3/proof.bin" "$3/program.elf" "$3/public_values.bin" "$out" "$id"
    echo "ziren-zk: matches pins.json: shrink key id $id"
  fi
  exit 0
fi
case $leg in
  sp1) dir=sp1-block ;;
  ziren)
    dir=ziren-block
    TC=$HOME/.zkm-toolchain/rust-toolchain-x86-64-unknown-linux-gnu-20260917
    rustup toolchain list | grep -q '^zkm' || rustup toolchain link zkm "$TC"
    export PATH=$PATH:$TC/bin ZIREN_ZKM_CC=mipsel-zkm-zkvm-elf-gcc
    # the guest's runtime is the fork's, at the recorded commit: refuse before anything is built
    python3 -I "$here/check-guest-runtime.py" --self-test
    guest_commit=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["ziren"].get("guest_runtime_commit", ""))' "$here/pins.json")
    if ! [[ $guest_commit =~ ^[0-9a-f]{40}$ ]]; then
      echo "pins.sh: pins.json ziren.guest_runtime_commit is not a 40-hex commit ('$guest_commit'): the guest's runtime commit is not recorded yet" >&2
      exit 2
    fi
    fork=${ZIREN_FORK_TREE:?pins.sh ziren: set ZIREN_FORK_TREE to the checkout of the Ziren fork whose HEAD is ziren.guest_runtime_commit}
    fork_head=$(git -C "$fork" rev-parse HEAD)
    if [ "$fork_head" != "$guest_commit" ]; then
      echo "pins.sh: ZIREN_FORK_TREE is at $fork_head, pins.json ziren.guest_runtime_commit is $guest_commit: check out the recorded commit" >&2
      exit 2
    fi
    if [ -n "$(git -C "$fork" status --porcelain -- Cargo.toml crates/zkvm crates/primitives)" ]; then
      echo "pins.sh: ZIREN_FORK_TREE has uncommitted changes in Cargo.toml, crates/zkvm or crates/primitives: the runtime must be the recorded commit's" >&2
      exit 2
    fi
    ;;
  *) echo "usage: pins.sh sp1|ziren [--write]" >&2; exit 2 ;;
esac
# The guests are built by a toolchain no pin names (`sp1up` installs whatever is current; its rustc reports no commit): print the inputs
# a different program could come from, so two runs that disagree can be compared at once.
{
  echo "pins.sh toolchain: protoc $(protoc --version 2>&1 | head -1)"
  if [ "$leg" = sp1 ]; then
    echo "pins.sh toolchain: succinct $(rustc +succinct -vV | tr '\n' ' ')"
    echo "pins.sh toolchain: succinct tarball sha256 $(sha256sum "$HOME/.sp1/rust-toolchain-x86_64-unknown-linux-gnu.tar.gz" 2>/dev/null | cut -d' ' -f1)"
  else
    echo "pins.sh toolchain: zkm tarball sha256 $(sha256sum "$HOME"/.zkm-toolchain/*20260917.tar.xz 2>/dev/null | cut -d' ' -f1)"
  fi
} >&2
rm -rf "$ROOT/starfish" "$ROOT/target-$leg/elf-compilation"
mkdir -p "$ROOT/starfish"
if [ "$leg" = ziren ]; then
  # the fork's runtime crates (zkvm: entrypoint and lib; primitives; the workspace Cargo.toml they inherit from) as of the recorded commit
  rm -rf "$ROOT/ziren-fork"
  mkdir -p "$ROOT/ziren-fork"
  git -C "$fork" archive "$guest_commit" Cargo.toml crates/zkvm crates/primitives | tar xf - -C "$ROOT/ziren-fork"
fi
for d in block spend vendor "$dir"; do
  (cd "$starfish" && tar cf - --exclude=target --exclude=elf "$d") | (cd "$ROOT/starfish" && tar xf -)
done
ln -sfn "${CARGO_HOME:-$HOME/.cargo}" "$ROOT/cargo"
cd "$ROOT/starfish/$dir/host"
export CARGO_HOME="$ROOT/cargo" CARGO_TARGET_DIR="$ROOT/target-$leg"
if [ "$leg" = ziren ]; then
  # the guest as resolved from its (locked) manifest: its runtime must be the staged fork's, never upstream's
  (cd "$ROOT/starfish/$dir/guest" && RUSTUP_TOOLCHAIN=zkm cargo metadata --locked --format-version 1) > "$ROOT/guest-metadata.json"
  python3 -I "$here/check-guest-runtime.py" "$ROOT/guest-metadata.json" "$ROOT/ziren-fork"
fi
cargo clean --release -p "tacit-block-v2-$leg-host"
pin=$(cargo run --release --locked ${PINS_FEATURES:+--features "$PINS_FEATURES"} --bin pin | tail -1)
[ -z "${PINS_FEATURES:-}" ] || cargo build --release --locked --features "$PINS_FEATURES" --bin prove_input
python3 - "$here/pins.json" "$leg" "$pin" "$write" <<'PY'
import json, sys
path, leg, pin, write = sys.argv[1:5]
got = json.loads(pin)
got = {k: (v if k == "elf_sha256" else "0x" + v.removeprefix("0x")) for k, v in got.items()}
pins = json.load(open(path))
if write == "--write":
    pins[leg].update(got)
    line = lambda d: "{ " + ", ".join(f'"{k}": {json.dumps(v)}' for k, v in d.items()) + " }"
    with open(path, "w") as f:
        f.write("{\n" + ",\n".join(f'  "{k}": {line(v)}' for k, v in pins.items()) + "\n}\n")
    print(f"{leg}: recorded {got}")
else:
    bad = [k for k in got if pins[leg].get(k) != got[k]]
    print(f"{leg}: " + ("matches pins.json" if not bad else "differs from pins.json in " + ", ".join(bad)) + f": {got}")
    sys.exit(1 if bad else 0)
PY
