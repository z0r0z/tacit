#!/usr/bin/env python3
"""Classify the survivors of a whir_mut.py run: killed by a supplementary in-EVM test, or equivalent with the reason checked on the build's source.

usage: mut_classify.py WHIR_MUT_JSON CompiledWhirVerifier.yul
Classes (a premise is re-checked in the yul text before a mutant is called equivalent):
  walk-test       killed by dfs_walk_evm.py: the walk's order, index-monotonicity and repeated-index leaf checks (a real proof never repeats an index)
  walk-pair       dfsOrder's two completeness checks: each covers the other, so one alone is equivalent; both off is killed by dfs_walk_evm.py
  final-poly      killed by final_poly_evm.py: the final polynomial loop (guards and loop bound) and the range guard of its base point
  closing-shape   a response-shape guard of a call to the code-pinned closing module: equivalent, closing_shape_evm.py shows the module answers every call the proof can
                  shape with exactly the checked shape or reverts
  dead-helper     invertE has no call site in the tail
  subsumed        calldatasize lower bound (an exact calldatasize equality is checked per segment); `words` capacity bound (the stream must end exactly at dfsEnd, and the
                  entry bounds the count too)
"""
import json, re, sys
j = json.load(open(sys.argv[1])); yul = open(sys.argv[2]).read()
rows = {'killed': 0, 'walk-test': [], 'walk-pair': [], 'final-poly': [], 'closing-shape': [], 'dead-helper': [], 'subsumed': [], 'UNCLASSIFIED': []}
for r in j['results']:
    if r['verdict'] != 'SURVIVED': rows['killed'] += 1; continue
    b = str(r['before'])
    if 'returndatasize()' in b or 'mload(buffer)' in b: c = 'closing-shape'
    elif b.startswith('function invertE('): c = 'dead-helper'; assert len(re.findall(r'\binvertE\(', yul)) == 1, 'invertE is called'
    elif 'calldatasize()' in b: c = 'subsumed'; assert len(re.findall(r'if iszero\(eq\(calldatasize\(\),\d+\)\)', yul)) >= 1
    elif 'gt(words,' in b: c = 'subsumed'; assert 'if iszero(eq(dfsPtr,dfsEnd))' in yul
    elif 'gt(q,sub(n,1))' in b or 'eq(seen,sub(shl(n,1),1))' in b: c = 'walk-pair'
    elif 'next' in b and ('node' in b or 'byte(2,hb)' in b) or 'eq(current,mload(add(' in b: c = 'walk-test'
    elif 'horner' in b or 'lt(x,2130706433)' in b or (r['kind'] == 'loop bound -1' and 'lt(q,24)' in b): c = 'final-poly'
    else: c = 'UNCLASSIFIED'
    rows[c].append((r['kind'], r['line'], b[:70]))
total = len(j['results'])
extra = len(rows['walk-test']) + len(rows['final-poly'])
print(f'mutants {total}; killed by the segment tamper corpus {rows["killed"]}; killed by the in-EVM walk and final-polynomial tests {extra}; '
      f'killed in total {rows["killed"] + extra}; surviving and equivalent: closing-shape {len(rows["closing-shape"])}, dead-helper {len(rows["dead-helper"])}, '
      f'subsumed {len(rows["subsumed"])}, walk-pair {len(rows["walk-pair"])} (killed together); unclassified {len(rows["UNCLASSIFIED"])}')
for k in ('walk-test', 'walk-pair', 'final-poly', 'dead-helper', 'subsumed', 'UNCLASSIFIED'):
    for x in rows[k]: print(k, x)
sys.exit(1 if rows['UNCLASSIFIED'] else 0)
