#!/usr/bin/env bash
# Compile pool v2's circuits over BLS12-381 Fr into build/ (git-ignored), and pin transact's constraint count.
#   dapp/circuits/pool-v2/build.sh            # perm3, perm4 (vector tests) and transact
# Requires circom 2.1.6+ (measured with 2.2.3).
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
CIRCOM="${CIRCOM:-circom}"
command -v "$CIRCOM" >/dev/null || CIRCOM="$HOME/.cargo/bin/circom"

compile() { # <source> <name>
  out=$(nice "$CIRCOM" "$1" --prime bls12381 --r1cs --wasm --sym --O2 -o build 2>&1) || { echo "$out"; exit 1; }
  nl=$(echo "$out" | grep "non-linear constraints" | awk '{print $NF}')
  lin=$(echo "$out" | grep "^linear constraints" | awk '{print $NF}')
  # circom's witness calculator is CommonJS; the package is "type": "module", so give tests a .cjs copy.
  cp "build/$2_js/witness_calculator.js" "build/$2_js/witness_calculator.cjs"
  echo "$2: $((nl + lin)) constraints ($nl non-linear, $lin linear)"
  eval "N_$2=$((nl + lin))"
}

compile test/perm3.circom perm3
compile test/perm4.circom perm4
[ "$N_perm3" = 240 ] || { echo "FAIL perm3: $N_perm3 != 240"; exit 1; }
[ "$N_perm4" = 264 ] || { echo "FAIL perm4: $N_perm4 != 264"; exit 1; }

if [ -f transact.circom ]; then
  compile transact.circom transact
  PIN=$(cat transact.constraints)
  [ "$N_transact" = "$PIN" ] || { echo "FAIL transact: $N_transact constraints, pinned $PIN (transact.constraints)"; exit 1; }
fi
