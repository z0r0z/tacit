#!/usr/bin/env python3
"""Point the generator's exporter at a local Ziren source tree and pass the shrink key to compact_shrink_prover (upstream bf52dad9's API).
usage: patch-exporter.py OPS_DIR ZIREN_SRC_DIR [--new-api]"""
import re, sys
ops, src = sys.argv[1], sys.argv[2].rstrip('/')
new_api = '--new-api' in sys.argv
s = open(ops + '/Cargo.toml').read()
paths = {"zkm-pcs": "pcs", "zkm-prover": "prover", "zkm-core-machine": "core/machine", "zkm-core-executor": "core/executor",
         "zkm-recursion-core": "recursion/core", "zkm-primitives": "primitives"}
for k, v in paths.items():
    pat = re.compile(r'^' + k + r' = \{ git = "https://github.com/ProjectZKM/Ziren.git", rev = "d991994cb289fa335270f2b8f214132ddc1bc5f8" \}$', re.M)
    assert pat.search(s), k
    s = pat.sub(k + ' = { path = "' + src + '/crates/' + v + '" }', s)
open(ops + '/Cargo.toml', 'w').write(s)
if new_api:
    p = ops + '/crates/ziren-shrink-export/src/machine.rs'
    m = open(p).read()
    old = "zkm_prover::compact_shrink_prover::<Keccak256Suite>();"
    assert m.count(old) == 1
    open(p, 'w').write(m.replace(old, "zkm_prover::compact_shrink_prover::<Keccak256Suite>(&shrink.vk);"))
print('patched', ops, 'against', src, 'new api' if new_api else 'old api')
