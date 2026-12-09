#!/bin/bash
# Installs the forge libraries `contracts/starfish` builds against (`../lib`, gitignored: this repository has no submodules) at the tags and
# commits `toolchain.json` names, and checks the forge version: the code hashes in `pins.json` come from solc 0.8.39 over exactly these sources.
#   contracts/starfish/programs/install-forge-deps.sh [LIB_DIR]      (default contracts/lib)
# A library already there is kept only if its HEAD is the pinned commit. A different forge version is refused unless ALLOW_FORGE_VERSION=1
# (v1.5.1 is the suite's; the fuzz results of `docs/V2-AUDIT-GUIDE.md` section 5 move with the forge version).
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd); lib=${1:-$here/../../lib}; mkdir -p "$lib"
want=$(python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["forge"])' "$here/toolchain.json")
have=$(forge --version | sed -n 's/^forge Version: \([0-9.]*\).*/v\1/p')
[ "$have" = "$want" ] || [ "${ALLOW_FORGE_VERSION:-}" = 1 ] || { echo "forge is $have, the toolchain pins $want (foundryup --install $want)" >&2; exit 1; }
python3 -I - "$here/toolchain.json" "$lib" <<'PY'
import json, os, subprocess, sys
spec, lib = json.load(open(sys.argv[1])), sys.argv[2]
for name, l in spec["libs"].items():
    d = os.path.join(lib, name)
    if not os.path.isdir(os.path.join(d, ".git")):
        subprocess.check_call(["git", "clone", "-q", l["repo"], d])
    subprocess.check_call(["git", "-C", d, "fetch", "-q", "--tags", "origin"])
    subprocess.check_call(["git", "-C", d, "checkout", "-q", "--detach", l["commit"]])
    head = subprocess.check_output(["git", "-C", d, "rev-parse", "HEAD"], text=True).strip()
    if head != l["commit"]:
        sys.exit(f"{name}: HEAD {head} is not the pinned {l['commit']}")
    print(f"{name} {l['tag']} at {head}")
PY
