#!/usr/bin/env bash
# Builds this source from nothing and compares what it compiles to with programs/pins.json; given an RPC URL, also
# compares what is deployed at the addresses of script/create3.json. Read only: nothing is signed or sent.
#
#   script/verify-pins.sh                 the source against the pins
#   script/verify-pins.sh <RPC URL>       and the deployed contracts against both
#
# Needs foundry (the version programs/toolchain.json pins), python3 and the two forge dependencies (programs/install-forge-deps.sh).
#
# Without an RPC it checks:
#   - the creation code hash of each of the 12 pinned Solidity contracts, compiled here, against `code` in pins.json;
#   - the runtime code hash of TacitV2Hasher, compiled here, against `exodus.hasher_codehash`;
#   - FINAL_ZIREN_PROGRAM_VKEY in the deploy script against `ziren.program_vkey`;
#   - the committed runtime code of the Ziren entry (test/fixtures/ziren-streaming-entry.hex) against `ziren.entry_codehash`.
# With an RPC it also checks:
#   - the code hash at the entry's place against `ziren.entry_codehash`, and the (address, code hash) list of the kernels at their
#     places against `code.ziren_kernels_hash`;
#   - the deploy script's own `check()`: every contract it makes is the pinned creation code run with the mainnet inputs, at its place.
# It does NOT rebuild the two guest programs (programs/pins.sh sp1, programs/pins.sh ziren) or regenerate the Ziren entry and kernels
# (programs/ziren-entry.sh), and it does not read the creation transactions (docs/V2-DEPLOY-RUNBOOK.md, `checkCreation`).
# Exit status: 0 everything checked matches, 1 a mismatch, 2 nothing deployed yet at some or all places (source checks passed).
set -euo pipefail
RPC=${1:-}
cd "$(cd "$(dirname "$0")/.." && pwd)"
for t in forge cast python3; do command -v $t > /dev/null || { echo "missing: $t" >&2; exit 1; }; done
want=$(python3 -I -c 'import json; print(json.load(open("programs/toolchain.json")).get("forge", ""))' | tr -d v)
have=$(forge --version | head -1)
case "$have" in *"$want"*) ;; *) echo "note: programs/toolchain.json pins foundry $want, this is: $have";; esac
[ -d ../lib/forge-std ] || [ -d lib/forge-std ] || echo "note: if the build cannot find forge-std or solady, run programs/install-forge-deps.sh first"

tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
echo "== compiling from nothing"
rm -rf out cache
# the tests are not what is pinned: `--skip test` builds src and script, so a test harness that has fallen behind the contract cannot stop the check
if ! forge build --skip test > "$tmp/build.log" 2>&1; then tail -40 "$tmp/build.log"; echo "FAIL: forge build"; exit 1; fi
forge script script/DeployTacitBlocksV2.s.sol:DeployTacitBlocksV2 --sig 'codePins()' > "$tmp/codepins.txt"
hasher=$(python3 -I -c 'import json; print(json.load(open("out/TacitV2Hasher.sol/TacitV2Hasher.json"))["deployedBytecode"]["object"])')
hasher=$(cast keccak "$hasher")
entry=$(cast keccak "$(cat test/fixtures/ziren-streaming-entry.hex)")

echo "== source against programs/pins.json"
python3 -I - "$tmp/codepins.txt" "$hasher" "$entry" <<'PY'
import json, re, sys
p = json.load(open("programs/pins.json"))
h = re.findall(r"^\s+(0x[0-9a-f]{64})\s*$", open(sys.argv[1]).read(), re.M)
names = ["TacitBlocksV2", "TacitV2Boxes", "TacitV2Box", "TacitV2Zap", "ZirenBlockVerifier", "SP1BlockVerifier", "SP1VerifierPraxis",
         "FixedTurns", "TacitSeatsV2", "TacitV2Calls", "TacitV2Lens", "ZirenStreamGate"]
if len(h) != len(names):
    sys.exit(f"FAIL codePins() printed {len(h)} hashes, {len(names)} expected")
key = re.search(r"FINAL_ZIREN_PROGRAM_VKEY = (0x[0-9a-f]{64});", open("script/DeployTacitBlocksV2.s.sol").read())
rows = [(f"{n} creation code", x, p["code"][n]) for n, x in zip(names, h)]
rows += [("TacitV2Hasher runtime code", sys.argv[2], p["exodus"]["hasher_codehash"]),
         ("FINAL_ZIREN_PROGRAM_VKEY", key.group(1) if key else "not set", p["ziren"]["program_vkey"]),
         ("Ziren entry runtime (fixture)", sys.argv[3], p["ziren"]["entry_codehash"])]
bad = 0
for what, got, pin in rows:
    ok = got == pin
    bad += not ok
    print(f"{'ok  ' if ok else 'FAIL'} {what:32s} {got}" + ("" if ok else f"  pinned {pin}"))
sys.exit(1 if bad else 0)
PY
if [ -z "$RPC" ]; then echo "source matches the pins (no RPC given: deployed code not checked)"; exit 0; fi

echo "== deployed code at script/create3.json"
chain=$(cast chain-id --rpc-url "$RPC")
[ "$chain" = 1 ] || { echo "FAIL: the RPC is chain $chain, the pinned deployment is mainnet's (1)"; exit 1; }
python3 -I -c 'import json
p = json.load(open("script/create3.json"))
for k, v in p.items():
    if isinstance(v, dict): print(k, v["address"])' > "$tmp/places"
empty=0; total=0; list=
while read -r name addr; do
  total=$((total + 1))
  code=$(cast code "$addr" --rpc-url "$RPC")
  if [ "$code" = 0x ]; then empty=$((empty + 1)); echo "--   $name $addr not deployed"; continue; fi
  ch=$(cast keccak "$code")
  case "$name" in
    ZirenKernel[0-9][0-9]) list="$list$(printf '%024d' 0)$(echo "${addr#0x}" | tr 'A-F' 'a-f')${ch#0x}" ;;
    ZirenShrinkVerifier) deployed_entry=$ch ;;
  esac
  echo "     $name $addr $ch"
done < "$tmp/places"
if [ "$empty" != 0 ]; then echo "INCOMPLETE: $empty of $total places hold no code; the source matches the pins"; exit 2; fi
pin() { python3 -I -c 'import json,sys; print(json.load(open("programs/pins.json"))[sys.argv[1]][sys.argv[2]])' "$@"; }
[ "$deployed_entry" = "$(pin ziren entry_codehash)" ] || { echo "FAIL Ziren entry code hash $deployed_entry, pinned $(pin ziren entry_codehash)"; exit 1; }
echo "ok   Ziren entry code hash"
kh=$(cast keccak "0x$list")
[ "$kh" = "$(pin code ziren_kernels_hash)" ] || { echo "FAIL Ziren kernels hash $kh, pinned $(pin code ziren_kernels_hash)"; exit 1; }
echo "ok   Ziren kernels hash $kh"
echo "== the deploy script's check()"
# the canonical mainnet inputs: nothing from this shell's environment is taken
env -u TAC_SALT -u CAP_ETH -u CAP_TAC -u CAP_DAI -u CAP_WSTETH -u WINDOW -u FORCE_DELAY -u MIN_FORCED_LEN -u FORCE_FEE -u LEADER -u TURNS \
  -u HOUSE -u HOUSE_SEATS -u CREATE3 -u CREATE3_PLACES -u DAI -u WSTETH -u PERMIT2 -u LIVE_CHAIN \
  ZIREN_VERIFIER="$(awk '$1 == "ZirenShrinkVerifier" { print $2 }' "$tmp/places")" RELATION_ID="$(pin sp1 relation_id)" EMPTY_ROOT="$(pin exodus empty_note_root)" \
  forge script script/DeployTacitBlocksV2.s.sol:DeployTacitBlocksV2 --sig 'check()' --rpc-url "$RPC" > "$tmp/check.log" 2>&1 \
  || { tail -30 "$tmp/check.log"; echo "FAIL check()"; exit 1; }
sed -n '/== Logs ==/,/^$/p' "$tmp/check.log"
echo "source and deployed contracts match the pins"
