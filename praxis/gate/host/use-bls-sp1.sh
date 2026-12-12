#!/bin/bash
# Build this host against our BLS12-381 port of SP1 v6.2.4 (praxis/STATEMENT-v2.md) instead of crates.io's BN254 SP1:
#   ./use-bls-sp1.sh <checkout of the port, branch bls12-port>
# Applies the nonce patch (see Cargo.toml) to the port's prover and replaces this manifest's [patch.crates-io] with every
# sp1-* / slop-* crate of the port's workspace. Proving then needs SP1_CIRCUIT_MODE=dev and the dev Groth16 key in
# ~/.sp1/circuits/<wrap vk prefix>-groth16-dev (the port's `build_groth16_bn254 --features native-gnark` makes one).
set -euo pipefail
cd "$(dirname "$0")"
SP1=$(cd "$1" && pwd)
F=$SP1/crates/prover/src/worker/node/full/mod.rs
grep -q "inputs\[3\] and the nonce from inputs\[4\]" "$F" || patch -s -d "$SP1/crates/prover" -p1 < sp1-prover-nonce.patch
SP1="$SP1" python3 - <<'PY'
import json, os, re, subprocess
sp1 = os.environ["SP1"]
d = json.loads(subprocess.check_output(["cargo", "metadata", "--no-deps", "--format-version", "1"], cwd=sp1))
crates = sorted((p["name"], p["manifest_path"].rsplit("/", 1)[0]) for p in d["packages"] if p["name"].startswith(("sp1-", "slop-", "p3-bls")))
t = open("Cargo.toml").read()
t = t[: t.index("[patch.crates-io]")] if "[patch.crates-io]" in t else t
t = re.sub(r'sp1-sdk = \{ version = "=6.2.3"', 'sp1-sdk = { version = "=6.2.4"', t)
t = t.rstrip() + "\n\n# the BLS12-381 port of SP1 v6.2.4 (branch bls12-port), nonce patch applied: written by use-bls-sp1.sh\n[patch.crates-io]\n"
t += "".join('%s = { path = "%s" }\n' % c for c in crates)
open("Cargo.toml", "w").write(t)
print(len(crates), "crates patched to", sp1)
PY
