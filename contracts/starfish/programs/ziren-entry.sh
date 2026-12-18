#!/usr/bin/env bash
# Regenerates the Ziren streaming entry and everything it names from one compressed-recursion directory, checks it, and prints (or
# with --write records) the pins that follow from it. Run it the moment a new `rec/` lands; one command, nothing else to do by hand.
#
#   programs/ziren-entry.sh REC_DIR OUT_DIR [--write]
#
#   REC_DIR  application_vk.bin, public_values.bin, shrink.bin (and step4.bin) the Ziren recursion chain wrote for the block
#   OUT_DIR  durable outputs: two independent builds (buildA, buildB), the entry's runtime code, the logs, pins.out
#   --write  record ziren.entry_codehash, ziren.entry_application and code.ziren_kernels_hash in programs/pins.json and the entry's
#            runtime code in test/fixtures/ziren-streaming-entry.hex (otherwise only OUT_DIR/pins.out and OUT_DIR/entry-runtime.hex)
#
# What it does, in order, stopping at the first failure:
#  1. twice, from clean directories: the exporter replays the proof (`export_fixture replay`, which verifies it natively), then
#     compile-machine.py and the generator's build-native.py (solc, two-step streaming) build the entry, WHIR tail, closing module and
#     kernels; the two builds' creation code, manifests and artifacts must be byte-identical;
#  2. `pins.sh ziren-entry` (programs/check-binding.py): the entry's baked application key is the pinned block program's key
#     (`ziren.program_vkey`) and its baked recursion root is the fork's vk_root.bin;
#  3. a local anvil with CreateX: `deployZiren()` puts every kernel, the tail, the closing module and then the entry at their CREATE3
#     places (script/create3.json), so the entry's runtime code (immutables included) is final; its code hash and the kernels' hash are
#     the pins, and the script's own checks (places, kernel list, parts' scan, table) pass;
#  4. a second fresh anvil: the generator's measure.py with --places deploys the same way and settles the real proof in the
#     streaming transactions (begin, steps) under the transaction cap; the entry there is at the same place with the same code hash;
#  5. fv/ziren/frontrun.py, on a fresh copy of the entry that is checked to have the deployed entry's runtime code (up to the addresses of
#     the modules its constructor creates): a step front-run with a re-encoded chunk kills the honest transaction (in the merged-begin entry
#     that step is the last, so the front-runner completes the statement); a front-run begin leaves the honest begin standing; and the
#     honest prover resumes from the StateRecorded log alone and the statement verifies. It drives the entry ABIs it knows (the first
#     shape, begin-steps-v3, and the merged-begin begin-steps-v5-merged-dfs) and fails the script on any other: this stage is never skipped.
#
# EXERCISE_ONLY=1 (never with --write) goes on after a key mismatch, to try the flow on artifacts of another program.
# FORK_VK_ROOT: the fork's crates/verifier/bn254-vk/vk_root.bin (the recursion root the entry must bake).
# INDEPENDENT_VK_ROOT: while pins.json holds no `ziren_zk.vk_root`, a file with the root derived from the reviewed Ziren tree and its
#   complete key map by a tool other than the one that wrote vk_root.bin; the first pin is refused without it (pins.sh ziren-entry).
# ENTRY_FLAGS: the generator flags that fix the entry's shape, default `--dfs-merkle --merge-first-step` (depth-first multiproofs, and the
#   first WHIR step merged into `begin`: `begin(bytes,bytes32,bytes)`, steps numbered from 1). They decide the entry's ABI, which
#   `src/IZirenStream.sol` (the gate, the deploy script's entry check) and the leader's `ZIREN_BEGIN_SIGNATURE` follow; the build's
#   `native.json` is checked for it below. The generator tree (OP) must be one that has both flags.
# Environment (defaults are the rented-box layout): OP (OPSuccinct tree), VENV, EXP (export_fixture binary), SOLC (solc 0.8.30),
# PORT (first of two anvil ports, default 18950). Needs foundry (anvil, forge, cast).
set -euo pipefail
REC=$(cd "${1:?REC_DIR}" && pwd); mkdir -p "${2:?OUT_DIR}"; OUT=$(cd "$2" && pwd); write=${3:-}
here=$(cd "$(dirname "$0")" && pwd); starfish=$(dirname "$here")
: "${OP:=/root/opsuccinct-tune}" "${VENV:=/root/vk/venv}" "${EXP:=/root/vk/tgt-op/release/examples/export_fixture}" "${SOLC:=/usr/local/bin/solc-0.8.30}" "${PORT:=18950}" "${ENTRY_FLAGS:=--dfs-merkle --merge-first-step}" "${PINS_SH:=$(cd "$(dirname "$0")" && pwd)/pins.sh}"
export PYTHONDONTWRITEBYTECODE=1 PATH=$HOME/.foundry/bin:$PATH GEN=$OP/contracts/ziren-shrink-verifier/native
. "$VENV/bin/activate"
exec > >(tee -a "$OUT/ziren-entry.log") 2>&1
echo "== ziren-entry.sh $(date -u +%FT%TZ) rec $REC"
sha256sum "$REC"/*.bin
# what built the artifacts, written beside them: the generator's commit (and whether its tree was clean), the exporter binary, the compiler and
# the tree this runs from, so a reviewer can tie the build to its inputs (the exporter's own source is the fork commit in pins.json)
{
  echo "== build record"
  echo "generator ($OP): $(git -C "$OP" rev-parse HEAD 2>/dev/null || echo unknown), $([ -z "$(git -C "$OP" status --porcelain 2>/dev/null)" ] && echo clean || echo 'NOT CLEAN or not a checkout')"
  [ ! -f "$OP/Cargo.lock" ] || echo "generator Cargo.lock sha256: $(sha256sum "$OP/Cargo.lock" | cut -d' ' -f1)"
  echo "exporter ($EXP): sha256 $(sha256sum "$EXP" 2>/dev/null | cut -d' ' -f1)"
  echo "solc ($SOLC): $("$SOLC" --version 2>/dev/null | tail -1), sha256 $(sha256sum "$SOLC" 2>/dev/null | cut -d' ' -f1)"
  echo "python: $(python3 --version 2>&1)"
  echo "tacit: $(git -C "$starfish" rev-parse HEAD 2>/dev/null || echo unknown) (fork commit in pins.json: $(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["ziren_zk"]["commit"])' "$here/pins.json" 2>/dev/null || echo unknown))"
} | tee "$OUT/build-record.txt"

for X in A B; do
  echo "== build $X (clean)"
  rm -rf "$OUT/fx$X" "$OUT/build$X"
  "$EXP" replay "$REC" "$OUT/fx$X" --derived | tail -3
  (cd "$OP" && python3 contracts/ziren-shrink-verifier/compile-machine.py "$OUT/fx$X/machine" "$OUT/fx$X/compiled" | tail -2 | cut -c1-200)
  cp "$OUT/fx$X/statement.json" "$OUT/fx$X/compiled/"
  if [ "$X" = A ]; then
    if ! "$PINS_SH" ziren-entry "$OUT/fxA/compiled/program.json" "${FORK_VK_ROOT:?FORK_VK_ROOT: the fork crates/verifier/bn254-vk/vk_root.bin}"; then
      # only to exercise the flow on artifacts known to be built over another program: nothing is recorded then
      [ "${EXERCISE_ONLY:-}" = 1 ] && [ "$write" != --write ] || exit 1
      echo "!! EXERCISE_ONLY: the entry's baked key is NOT the pinned program's; these artifacts must never be pinned"
    fi
  fi
  (cd "$OP" && python3 scripts/build-native.py --fixtures "$OUT/fx$X" --out "$OUT/build$X" --solc "$SOLC" --two-step --extra "$ENTRY_FLAGS" --fresh | tail -2 | cut -c1-300)
done
for f in entry-creation.bin whir-creation.bin closing-creation.bin native.json entry-artifact.json whir-artifact.json closing-artifact.json; do
  # (each comparison is required: a mismatch stops the script before anything is recorded)
  cmp "$OUT/buildA/$f" "$OUT/buildB/$f" || { echo "build A != build B: $f" >&2; exit 1; }
  echo "build A = build B: $f"
done
sha256sum "$OUT"/build?/entry-creation.bin
# the shape the gate, the deploy script and the leader call (IZirenStream): begin takes the first chunk, steps count from 1
python3 -I -c 'import json,sys;t=json.load(open(sys.argv[1]))["two_step"];assert t.get("merge_first") is True and t["abi"].startswith("begin-steps-v5-merged"),("the entry is not the merged-begin build",t["abi"])' "$OUT/buildA/native.json" || { echo "ENTRY_FLAGS did not give the merged-begin build" >&2; exit 1; }

# the script reads the build from ./ziren-build (fs_permissions); the deployments cache is not part of it
cd "$starfish"; rm -rf ziren-build; mkdir ziren-build
cp "$OUT"/buildA/{native.json,whir-creation.bin,closing-creation.bin,entry-creation.bin} ziren-build/
DEPLOYER=$(python3 -I -c 'import json;print(json.load(open("script/create3.json"))["deployer"])')
CREATEX=0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed
anvil_up() { nice -n 10 anvil --hardfork osaka --enable-tx-gas-limit --port "$1" --gas-limit 2000000000 --code-size-limit 10000000 --no-request-size-limit > "$OUT/anvil-$1.log" 2>&1 & echo $!; }
A1=$(anvil_up "$PORT"); A2=; trap 'kill $A1 $A2 2>/dev/null || true' EXIT; sleep 4
RPC=http://127.0.0.1:$PORT
cast rpc anvil_setCode $CREATEX "0x$(tr -d '\n ' < test/fixtures/createx.hex | sed 's/^0x//')" --rpc-url $RPC > /dev/null
cast rpc anvil_impersonateAccount "$DEPLOYER" --rpc-url $RPC > /dev/null
cast rpc anvil_setBalance "$DEPLOYER" 0x56BC75E2D63100000 --rpc-url $RPC > /dev/null
echo "== deployZiren on a local anvil with CreateX"
CHECK_PINS=false forge script script/DeployTacitBlocksV2.s.sol:DeployTacitBlocksV2 --sig 'deployZiren()' --rpc-url $RPC --sender "$DEPLOYER" \
  --unlocked --broadcast --gas-limit 2000000000 --code-size-limit 10000000 2>&1 | tee "$OUT/deployZiren.log" | grep -A1 -E "^  (Ziren entry|entry code hash|ziren_kernels_hash)"
ENTRY=$(python3 -I -c 'import json;print(json.load(open("script/create3.json"))["ZirenShrinkVerifier"]["address"])')
cast code "$ENTRY" --rpc-url $RPC > "$OUT/entry-runtime.hex"
CODEHASH=$(cast keccak "$(cat "$OUT/entry-runtime.hex")")
KERNELS=$(grep -A1 "ziren_kernels_hash" "$OUT/deployZiren.log" | tail -1 | tr -d ' ')
APP=$(python3 -I -c 'import json,sys;w=json.load(open(sys.argv[1]))["metadata"]["public_binding"]["application"];a=0
for x in w:a=a*2**31+x
print("0x"+a.to_bytes(32,"big").hex())' "$OUT/fxA/compiled/program.json")
[[ "$CODEHASH" =~ ^0x[0-9a-f]{64}$ && "$KERNELS" =~ ^0x[0-9a-f]{64}$ && "$APP" =~ ^0x[0-9a-f]{64}$ ]] || { echo "a pin is missing or malformed: codehash '$CODEHASH' kernels '$KERNELS' application '$APP'" >&2; exit 1; }
printf 'entry_codehash %s\nziren_kernels_hash %s\nentry_application %s\n' "$CODEHASH" "$KERNELS" "$APP" | tee "$OUT/pins.out"

echo "== measure.py --places on a fresh anvil: the real proof, streaming, under the cap"
A2=$(anvil_up $((PORT + 1))); sleep 4
M=http://127.0.0.1:$((PORT + 1))
rm -f "$OUT/buildA/deployments.json"
(cd "$OP" && python3 contracts/ziren-shrink-verifier/native/measure.py --build "$OUT/buildA" --fixtures "$OUT/fxA" --rpc "$M" --skip-checkpoints \
  --capped-osaka --zero-runs --places "$starfish/script/create3.json" --createx-code "$starfish/test/fixtures/createx.hex" --out "$OUT/measured.json")
python3 -I - "$OUT/measured.json" "$ENTRY" <<'PY'
import json, sys
m = json.load(open(sys.argv[1])); assert m["entry_address"].lower() == sys.argv[2].lower(), ("entry not at its place", m["entry_address"])
t = m["two_step"]["transactions"]
print("entry at its place; gas per transaction:", {k: v["transaction_gas"] for k, v in t.items()}, "cap 16777216")
assert all(v["transaction_gas"] < 16777216 for v in t.values())
PY
SECOND=$(cast keccak "$(cast code "$ENTRY" --rpc-url "$M")")
[ "$SECOND" = "$CODEHASH" ] || { echo "the entry's runtime code differs between the two anvils: $CODEHASH != $SECOND" >&2; exit 1; }
echo "same runtime code hash on both anvils: $CODEHASH"
echo "== front-run and resume from the logs"
# frontrun.py exits with an error for an entry ABI it does not drive (and set -e stops the script there), so this is never a silent skip
(cd "$here/../fv/ziren" && python3 frontrun.py "$OUT/buildA" "$OUT/fxA" "$OUT/measured.json" "$M")

if [ "$write" = --write ]; then
  # every check above has passed. The two files change together: on any failure from here the originals are put back.
  cp "$here/pins.json" "$OUT/pins.json.orig"; cp "$starfish/test/fixtures/ziren-streaming-entry.hex" "$OUT/ziren-streaming-entry.hex.orig"
  restore() { cp "$OUT/pins.json.orig" "$here/pins.json"; cp "$OUT/ziren-streaming-entry.hex.orig" "$starfish/test/fixtures/ziren-streaming-entry.hex"; echo "!! write failed: pins.json and the fixture put back" >&2; }
  trap 'restore; kill $A1 $A2 2>/dev/null || true' ERR
  python3 -I - "$here/pins.json.new" "$here/pins.json" "$CODEHASH" "$KERNELS" "$APP" <<'PY'
import json, sys
out, path, entry, kernels, app = sys.argv[1:6]
pins = json.load(open(path))
pins["ziren"]["entry_codehash"] = entry; pins["ziren"]["entry_application"] = app; pins["code"]["ziren_kernels_hash"] = kernels
line = lambda d: "{ " + ", ".join(f'"{k}": {json.dumps(v)}' for k, v in d.items()) + " }"
open(out, "w").write("{\n" + ",\n".join(f'  "{k}": {line(v)}' for k, v in pins.items()) + "\n}\n")
PY
  tr -d '\n' < "$OUT/entry-runtime.hex" > "$starfish/test/fixtures/ziren-streaming-entry.hex.new"   # no trailing newline: vm.parseBytes refuses one
  cp "$OUT"/buildA/{whir-creation.bin,closing-creation.bin,entry-creation.bin} "$starfish/test/creation-fixture/"   # the creation check's build (the .bin files are committed with `git add -f`)
  # its manifest keeps the entry's hash and the kernel count; each kernel's code is a distinct 4-byte stub (the check needs two different ones, not the 3.5 MB of real code)
  python3 -I -c 'import json,sys
j=json.load(open(sys.argv[1])); n=int(j["kernel_count"]); assert n==len(j["kernels"])
out={"kernel_count":n,"entry_creation_hash":j["entry_creation_hash"],"kernels":[{"bytecode":"60%02x6000"%(i+1),"code_hash":k["code_hash"]} for i,k in enumerate(j["kernels"])]}
open(sys.argv[2],"w").write(json.dumps(out,indent=2)+"\n")' "$OUT/buildA/native.json" "$starfish/test/creation-fixture/native.json"
  mv "$here/pins.json.new" "$here/pins.json"; mv "$starfish/test/fixtures/ziren-streaming-entry.hex.new" "$starfish/test/fixtures/ziren-streaming-entry.hex"
  "$PINS_SH" ziren-entry "$OUT/fxA/compiled/program.json" "$FORK_VK_ROOT" --write
  trap 'kill $A1 $A2 2>/dev/null || true' EXIT
  echo "recorded the pins and the fixture"
else
  echo "(dry: pins.json and the fixture untouched; rerun with --write to record)"
fi
rm -rf "$starfish/ziren-build"
echo "== ziren-entry.sh done"
