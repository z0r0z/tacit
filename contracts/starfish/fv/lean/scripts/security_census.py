#!/usr/bin/env python3
"""Regenerate the A4 presentation table, independently using high precision.

Lean's certificates use exact integers. This script uses Decimal logarithms and
square roots for readable numbers and verifies those floors against the Lean
source. It is a numerical transcription check, NOT execution of Ziren Rust and
NOT part of the Lean trusted base. No network or third-party packages required.
"""
from __future__ import annotations
import argparse
import decimal
import json
import re
from pathlib import Path

D = decimal.Decimal
decimal.getcontext().prec = 100
P = 2**31 - 2**24 + 1
F = P**5
ROOT = Path(__file__).resolve().parents[1]


def log2(x):
    return D(x).ln() / D(2).ln()


def floor(x):
    return int(x.to_integral_value(rounding=decimal.ROUND_FLOOR))


def ceil(x):
    return int(x.to_integral_value(rounding=decimal.ROUND_CEILING))


def query_bits(c, d, m, q):
    rho = D(c) / d
    agreement = ((1 + rho)/2 if m == 0
                 else rho.sqrt()*(1 + D(1)/(2*m)))
    return -q*log2(agreement)


def fold_bits(c, d, m, n):
    rho = D(c) / d
    if m == 0:
        units = 3 + (1-rho)/2*n + 1
    else:
        sr = rho.sqrt()
        mp = D(m) + D('0.5')
        gamma = 1 - sr - sr/(2*m)
        gap = (2*mp**5 + 3*mp*gamma*rho)*n/(3*rho*sr) + mp/sr
        units = 3*mp/sr + gap
    return log2(F)-log2(units)


def decimal_string(x):
    return f'{x:.12f}'


def natural_expression(s):
    # Only arithmetic literals occurring in our Lean data tables are accepted.
    if not re.fullmatch(r'[0-9+*^ ()]+', s):
        raise ValueError(s)
    return eval(s.replace('^', '**'), {'__builtins__': {}}, {})


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--output-dir', type=Path, default=ROOT/'validation')
    args = ap.parse_args()
    lean = (ROOT/'Tacit/SecurityBudget.lean').read_text()
    queries = []
    folds = []
    for name in ['core','compress','q6','private']:
        for kind in ['Queries','Folds']:
            block = re.search(r'def '+name+kind+r' : List \w+ := \[(.*?)\]', lean, re.S).group(1)
            for label, payload in re.findall(r'⟨"([^"]+)",([^⟩]+)⟩', block):
                nums = [natural_expression(x) for x in payload.split(',')]
                if kind == 'Queries':
                    c,d,m,q,target = nums
                    bits = query_bits(c,d,m,q)
                    previous = query_bits(c,d,m,q-1)
                    assert bits >= target and previous < target, (label,bits,previous)
                    queries.append(dict(label=label,c=c,d=d,m=m,queries=q,
                                        target=target,bits=decimal_string(bits)))
                else:
                    c,d,n,m,expected_floor = nums
                    bits = fold_bits(c,d,m,n)
                    assert floor(bits) == expected_floor, (label,bits,expected_floor)
                    assert bits >= 112, (label,bits)
                    folds.append(dict(label=label,c=c,d=d,n=n,m=m,
                                      floor=expected_floor,bits=decimal_string(bits)))
    assert len(queries) == 16 and len(folds) == 62
    final_mix = fold_bits(58,2**18,1,2**18)
    assert floor(final_mix) == 116
    grinds = []
    for g in [0,14,23,27,28]:
        accepted = (P-1)//2**g+1
        grinds.append(dict(nominal=g,accepted=accepted,
                           effective=decimal_string(log2(D(P)/accepted))))
    census = []
    for i in range(1,11):
        v = list(range(1,i+2)) + [i+1+r for r in range(19)]
        units = 2 + sum(1+(5 if k<i+1 else 2)*n for k,n in enumerate(v)) + len(v)+4+4+1
        ceil_log = (units-1).bit_length()
        used = 60*5+4*32*5+2*32*5+3*5+sum(5*n*5+4*5 for n in v)+6*5
        assert 154-ceil_log >= 140 and used <= 2**14
        census.append(dict(interactions=i,units=units,soundness_floor=154-ceil_log,mask_cells=used))
    out = dict(tacit='c04d14c19557d446b238364cfff8e128645e3aea',
               ziren='7b8ba2963f8388ffa4d563ad05360007eb374665',
               scope='Defaults at lsh=21; mathematical source formulas, not deployed artifacts or protocol security.',
               precision_decimal_digits=100,queries=queries,folds=folds,
               final_mix_raw=decimal_string(final_mix),grinding=grinds,zk_error_census=census,
               known_differences=['Round-one final-mix regression and floor_bits documentation are fixed at this pin.',
                                  'leaf_guess_bits is one component, not the complete simulation error.',
                                  'params.py legacy batching and union claims are not certified.'])
    args.output_dir.mkdir(parents=True,exist_ok=True)
    (args.output_dir/'security_census.json').write_text(json.dumps(out,indent=2)+'\n')
    md=['# A4 checked arithmetic table','',
        'Exact integer certificates are in `Tacit/SecurityBudget.lean`. The decimal values below are presentation only, regenerated independently with 100-digit Decimal arithmetic. They are not claimed to be machine-checked real logarithms. Source defaults use stacking-height logarithm 21.','',
        '## Query phases','',
        '| Phase | Exact rate | Queries | Raw bits, numerical | Checked target |',
        '|---|---:|---:|---:|---:|']
    for q in queries:
        md.append(f'| {q["label"]} | {q["c"]}/{q["d"]} | {q["queries"]} | {q["bits"]} | {q["target"]} |')
    md+=['','Every listed query count is also checked to be the least integer meeting its target. The Q6 target is 117 raw because its nominal 28-bit credit targets 145; the others target 112 raw.','',
         '## Folding phases','',
         '| Fold | Raw bits, numerical | Kernel-checked floor |',
         '|---|---:|---:|']
    for f in folds:
        md.append(f'| {f["label"]} | {f["bits"]} | {f["floor"]} |')
    md+=['','## Final mix and grinding','',
         f'The final mix uses degree 58, domain 2^18: numerical raw bits **{out["final_mix_raw"]}**, certified floor **116**. The pinned cap is **14**, with exact effective credit about 13.999988907162; flooring the raw term and applying that arithmetic credit exceeds the 129.5-bit accounting target.','',
         '| Nominal grind | Accepted field elements | Effective log2 work, numerical |','|---:|---:|---:|']
    for g in grinds:
        md.append(f'| {g["nominal"]} | {g["accepted"]} | {g["effective"]} |')
    md+=['','## Mask-error census','',
         '| Interaction variables | Soundness units | Conservative bit count | Mask cells used of 16,384 |','|---:|---:|---:|---:|']
    for c in census:
        md.append(f'| {c["interactions"]} | {c["units"]} | {c["soundness_floor"]} | {c["mask_cells"]} |')
    md+=['','The leaf-guessing component census is 13,893,632 (ceiling log₂ = 24). At 2^64 oracle queries the source formula returns 252 bits for one main stripe and 1,244 bits for three. These arithmetic outputs do not establish leaf entropy, simulation security or a quantum claim.','']
    (args.output_dir/'security_table.md').write_text('\n'.join(md))
    print('PASS: 16 query minima, 62 exact fold floors, final mix, five grind counts, ten mask budgets (100-digit numerical cross-check).')

if __name__ == '__main__':
    main()
