#!/usr/bin/env python3
"""Patch a checkout of generator 796331a for the 9dad0989 freeze. usage: patch-generator.py OP_DIR ZIREN_SRC
Exporter: point at the fork tree; 9dad0989 has no Ziren #624, so revert the two #624 hunks of 02f1411.
Compiler: only adds refusals; nothing it emits changes."""
import re, sys
ops, src = sys.argv[1], sys.argv[2]
def sub(path, old, new):
    s = open(path).read(); assert s.count(old) == 1, (path, s.count(old), old[:200]); open(path, 'w').write(s.replace(old, new))
t = ops + '/Cargo.toml'
paths = {"zkm-pcs": "pcs", "zkm-prover": "prover", "zkm-core-machine": "core/machine", "zkm-core-executor": "core/executor",
         "zkm-recursion-core": "recursion/core", "zkm-primitives": "primitives"}
for k, v in paths.items():
    sub(t, k + ' = { git = "https://github.com/ProjectZKM/Ziren.git", rev = "d991994cb289fa335270f2b8f214132ddc1bc5f8" }', k + ' = { path = "' + src + '/crates/' + v + '" }')
m = ops + '/crates/ziren-shrink-export/src/machine.rs'
sub(m, 'compact_shrink_prover::<Keccak256Suite>(&shrink.vk);', 'compact_shrink_prover::<Keccak256Suite>();')
sub(m, '''  // How a round's cells round up to stacking blocks; the profile fixes it
  // (Ziren #624: whole blocks for the compact shrink).
  "block_rounding":format!("{:?}",zkm_pcs::whir::jagged::WhirProfile::CompactShrink.block_rounding()),
''', '')
c = ops + '/contracts/ziren-shrink-verifier/compile-machine.py'
# 1. the replay branch is refused; only the full jagged-eval check can be emitted
s = open(c).read()
a = s.index('    if all(is_power_interval(lo,hi) for lo,hi in zip(offsets,offsets[1:])):\n')
b = s.index('    target=21+logceil(sum(area>>21 for area in areas))')
s = s[:a] + '''    if all(is_power_interval(lo,hi) for lo,hi in zip(offsets,offsets[1:])):
        raise SystemExit('REFUSED: this geometry takes the jagged-eval replay branch, which checks no round identity')
    before=len(c.ops)
    bound=jagged_eval(c,je,offsets,w,z,list(reversed(zstar)),weights)
    c.equal(claim,q*bound)
    emitted=c.ops[before:]
    samples=sum(1 for o in emitted if o[0]==13);equals=sum(1 for o in emitted if o[0]==8)
    assert samples==2*bits and equals>=2*bits+1,('full jagged-eval check not emitted',samples,equals,bits)
    print('JAGGED_EVAL_FULL',json.dumps({'rounds':2*bits,'samples':samples,'equalities':equals,'columns':len(offsets)-1}))
''' + s[b:]
open(c, 'w').write(s)
sub(c, '    claim=c.ext(je[\'claimed_sum\']);c.observe(claim,11)\n    point=c.exts(je[\'point_and_eval\'][0]);polys=je[\'univariate_polys\']',
       '    raise SystemExit(\'REFUSED: replay_jagged_eval is not a verifier\')\n    claim=c.ext(je[\'claimed_sum\']);c.observe(claim,11)\n    point=c.exts(je[\'point_and_eval\'][0]);polys=je[\'univariate_polys\']')
# 2. the fingerprint fix: a lookup's first term carries its tuple length; the bus-kind assertion reads the kind under it
sub(c, "    assert not any(l['kind'] in (9,11,12) for l in lookups)",
"    assert all(l['kind']>>8==len(l['values']) for l in lookups),'REFUSED: a lookup fingerprint does not carry its tuple length'\n    assert not any((l['kind']&255) in (9,11,12) for l in lookups)\n    print('LOOKUP_FINGERPRINTS',json.dumps({'lookups':len(lookups),'terms':sorted({(l['kind']&255,l['kind']>>8) for l in lookups})}))")
# 3. 9dad0989's host check: every keyed chip is in the shard, at the key's preprocessed height
sub(c, "    opening=s['opened_values']['chips'];assert len(opening)==len(meta['chips'])\n    assert 'chip_cumulative_sums'",
"    for name,_,keyed in meta['vk']['prep']:assert s['chip_heights'].get(name)==keyed,('REFUSED: chip height is not the key\\'s preprocessed height',name)\n    opening=s['opened_values']['chips'];assert len(opening)==len(meta['chips'])\n    assert 'chip_cumulative_sums'")
print('patched')
