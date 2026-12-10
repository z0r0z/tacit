#!/usr/bin/env python3
"""Recompute the Ziren compact shrink's WHIR soundness from the constants hard-coded in the generated on-chain verifier.

Reads the generated WHIR tail (CompiledWhirVerifier.yul) only for the schedule: the field modulus, every grinding call in order
with its bits, every query loop with its count and index mask. The fold schedule is the number of folding grinds before each
query phase. The final polynomial degree and the GKR grinding bits come from the compiled program (program.json), and are
cross-checked against its whir_config, which must say the same thing as the Yul. The rates are derived from the Yul alone:
round i's index mask is 2^(dim_i + rate_i - fold_i) - 1, with dim_i counted back from the final degree.

Then, per component, with the formulas of Ziren's compact_params.rs / jagged.rs (bits_per_query_johnson, fold_soundness_bits;
BCHKS25 Theorem 4.2 in the Johnson regime) recomputed here independently:
  * query phase i:  q_i * (-log2(sqrt(rho_i) * (1 + 1/(2m)))) + query grind >= TARGET
  * every folding step: floor(fold_soundness_bits) + folding grind >= TARGET
  * OOD samples, batching and sumcheck rounds are reported (not targets of the Rust resolver)
and the claimed configuration: Ziren's CompactWhirParameters::default (Q6: folds [3,4,4,3,3], queried rates [6,7,9,10,11], m = 1,
145-bit component target, 28-bit grinding, 2 OOD samples, final polynomial 2^4) must reproduce exactly the Yul's query counts and grinds.
(Schedule Q6 since 2026-12-09: the old default folds [1,3,4,4,4], rates [4,6,8,10,12], m = 3, 128-bit target, 27-bit grinding is superseded.)

usage: params.py COMPILED_WHIR.yul PROGRAM.json [--m 1] [--target 145] [--quantum]

--quantum counts every grinding (proof-of-work) bit at half (Grover) and leaves the statistical query, folding, OOD and batching
terms unchanged; the per-component checks and the union then use those quantum-counted bits. The least-query-count check stays on
the classical rule. This is an accounting of this final stage only, not a quantum security statement for the proof system.
"""
import argparse, json, math, re, sys

ap = argparse.ArgumentParser()
ap.add_argument('yul'); ap.add_argument('program')
ap.add_argument('--m', type=int, default=1); ap.add_argument('--target', type=float, default=145.0)
ap.add_argument('--quantum', action='store_true', help='count every grinding bit at half (Grover)')
ap.add_argument('--quantum-target', type=float, default=128.0, help='per-component target in --quantum mode')
a = ap.parse_args()
yul = open(a.yul).read(); prog = json.load(open(a.program)); md = prog['metadata']; wc = md['whir_config']
fails = []
def check(cond, msg):
    print(('ok    ' if cond else 'FAIL  ') + msg)
    if not cond: fails.append(msg)

# Field: KoalaBear p = 2^31 - 2^24 + 1, extension degree 5 (E5 lanes are five 32-bit words: reverse160 / 160-bit observe).
P = 0x7f000001
check('0x7f000001' in yul and str(P) in yul, 'Yul uses the KoalaBear modulus 2^31 - 2^24 + 1')
check(P == 2**31 - 2**24 + 1 and all(P % d for d in range(2, int(P**.5) + 1, 1) if d < 50000), 'p is 2^31-2^24+1 (trial-divided to 5e4)')
EXT = 5
check('function reverse160' in yul and 'lt(i,160)' in yul, 'extension elements are 5 lanes (160 bits) in the transcript')
log_field = EXT * math.log2(P)
print(f'      |F_ext| = 2^{log_field:.2f}')

# Schedule from the Yul, in program order. Only the first query loop of each phase samples indices: `and(word(),MASK)`.
events = []
for mo in re.finditer(r'grind\((\d+),|for \{ let q:=0 \} lt\(q,(\d+)\) \{ q:=add\(q,1\) \} \{ mstore\(add\(\d+,mul\(q,32\)\),and\(word\(\),(\d+)\)\) \}', yul):
    if mo.group(1): events.append(('grind', int(mo.group(1))))
    else: events.append(('queries', int(mo.group(2)), int(mo.group(3))))
grinds = [e for e in events if e[0] == 'grind']; qphases = [e for e in events if e[0] == 'queries']
check(len(qphases) >= 1, f'{len(qphases)} query phases and {len(grinds)} grinds found in the Yul')
# Phase structure: [batch grind] then per round: fold grinds, query grind, query sampling; final: final grind, sampling.
batch = events[0]; check(batch[0] == 'grind', 'the first event is the batching grind')
rounds = []; cur = []
for e in events[1:]:
    if e[0] == 'grind': cur.append(e[1])
    else: rounds.append(dict(fold_grinds=cur[:-1], query_grind=cur[-1], queries=e[1], mask=e[2])); cur = []
check(not cur, 'no grind after the last query phase')
folds = [len(r['fold_grinds']) for r in rounds]
# Final query phase: Yul folds the last round's variables then queries; both appear as one round here.
final_deg = wc['final_poly_log_degree']
lsh = sum(folds) + final_deg
dims = []; d = lsh
for f in folds: dims.append(d); d -= f
rates = []
for r, f, dm in zip(rounds, folds, dims):
    mask = r['mask']; check(mask & (mask + 1) == 0, f'index mask {mask} is 2^k - 1')
    rates.append(int(math.log2(mask + 1)) + f - dm)
print(f'      from the Yul: stacking height 2^{lsh}, folds {folds}, queried log inverse rates {rates}, queries {[r["queries"] for r in rounds]}, '
      f'grinds batch {batch[1]} fold {sorted(set(g for r in rounds for g in r["fold_grinds"]))} query {sorted(set(r["query_grind"] for r in rounds))}')

# Cross-check against the program's whir_config.
rp = wc['round_parameters']
check([x['folding_factor'] for x in rp] == folds, 'whir_config folding factors equal the Yul fold schedule')
check([x['num_queries'] for x in rp] == [r['queries'] for r in rounds], 'whir_config query counts equal the Yul loops')
check([wc['starting_log_inv_rate']] + [x['log_inv_rate'] for x in rp[:-1]] == rates, 'whir_config queried rates equal the rates derived from the Yul masks')
check(wc['batch_pow_bits'] == batch[1], 'batching grind equals whir_config')
check(all(x['pow_bits'] == r['fold_grinds'] and x['queries_pow_bits'] == r['query_grind'] for x, r in zip(rp, rounds)), 'fold and query grinds equal whir_config')

# The claimed configuration (Ziren crates/pcs/src/whir/compact_params.rs, CompactWhirParameters::default, schedule Q6).
CLAIM = dict(folds=[3, 4, 4, 3, 3], rates=[6, 7, 9, 10, 11], m=1, target=145.0, grind=28, ood=2, final_degree=4, queries=[49, 41, 30, 27, 24])
check(folds == CLAIM['folds'] and rates == CLAIM['rates'], f'Yul schedule equals the claimed default folds {CLAIM["folds"]} rates {CLAIM["rates"]}')
check([r['queries'] for r in rounds] == CLAIM['queries'] and final_deg == CLAIM['final_degree'], f'Yul query counts equal the claimed {CLAIM["queries"]} and the final polynomial is 2^{CLAIM["final_degree"]}')
check(batch[1] == CLAIM['grind'] and all(set(r['fold_grinds']) == {CLAIM['grind']} and r['query_grind'] == CLAIM['grind'] for r in rounds), f'every grind is {CLAIM["grind"]} bits')

def bpq(rate, m): return -math.log2(math.sqrt(2.0 ** -rate) * (1 + 1 / (2 * m)))
def fold_bits(rate, log_dim, m):
    rho = 2.0 ** -rate; sr = math.sqrt(rho); n = 2.0 ** log_dim / rho
    if m == 0: lst, gap = 1.0, (1 - rho) / 2 * n + 1
    else:
        mp = m + .5; gamma = 1 - sr - sr / (2 * m)
        gap = (2 * mp ** 5 + 3 * mp * gamma * rho) * n / (3 * rho * sr) + mp / sr; lst = mp / sr
    return log_field - math.log2(3 * lst + gap)

m, T = a.m, (a.quantum_target if a.quantum else a.target)
print(f'      Johnson multiplicity m = {m}, per-component target {T} bits')
K = 0.5 if a.quantum else 1.0  # weight of a grinding bit
print('      ' + ('quantum: grinding counted at half' if a.quantum else 'classical'))
weakest = []
for i, (r, f, dm, rate) in enumerate(zip(rounds, folds, dims, rates)):
    b = bpq(rate, m)
    check(b > 0, f'round {i}: Johnson agreement sqrt(rho)(1+1/2m) = {2 ** -b:.4f} < 1 (proven regime, BCIKS20/BCHKS25)')
    qbits = r['queries'] * b + K * r['query_grind']
    need = math.ceil((T - r['query_grind']) / b)
    check(qbits >= T, f'round {i}: rate 2^-{rate}, {r["queries"]} queries x {b:.4f} + {K * r["query_grind"]:g} = {qbits:.2f} bits')
    if not a.quantum: check(r['queries'] == need, f'round {i}: query count is the least that reaches {T} ({need})')
    weakest.append(qbits)
    for s in range(1, f + 1):
        fb = fold_bits(rate, dm - s, m); tot = math.floor(fb) + K * r['fold_grinds'][s - 1]
        check(tot >= T, f'round {i} fold step {s}: {fb:.2f} bits + {K * r["fold_grinds"][s - 1]:g} grind = {tot:.2f}')
        weakest.append(tot)

# Reported, not resolver targets.
ood = [x['ood_samples'] for x in rp]
for i, (o, rate, dm) in enumerate(zip(ood, rates[1:] + [None], dims[1:] + [None])):
    if not o: continue
    L = (m + .5) / math.sqrt(2.0 ** -rate)
    bits = o * (log_field - dm) - 2 * math.log2(L) + 1
    print(f'      OOD round {i}: {o} samples, list <= {L:.1f}, degree 2^{dm}: about {bits:.0f} bits')
    weakest.append(bits)
stripes = prog.get('stripes', [])
nb = sum(stripes) if stripes else 1
L0 = (m + .5) / math.sqrt(2.0 ** -rates[0]); n0 = lsh + rates[0]
bb = log_field - math.log2(max(1, nb - 1) * (3 * L0 + 2 ** n0)) + K * batch[1]
print(f'      batching {stripes}: about {bb:.1f} bits (power batching, degree {nb - 1}, domain 2^{n0}, + {K * batch[1]:g} grind)')
weakest.append(bb)
sc = log_field - math.log2(3)
print(f'      each sumcheck round (degree <= 3 over E5): {sc:.1f} bits; GKR grind {md.get("gkr_grinding_bits")} bits')
total = -math.log2(sum(2.0 ** -w for w in weakest))
print(f'      weakest component {min(weakest):.2f} bits; union over the {len(weakest)} WHIR components: {total:.2f} bits')
check(min(weakest) >= T, f'every WHIR component reaches {T} bits')
print('SUMMARY', json.dumps(dict(quantum=a.quantum, folds=folds, rates=rates, queries=[r['queries'] for r in rounds], lsh=lsh, m=m, weakest=round(min(weakest), 2),
                                 union=round(total, 2), failures=fails)))
sys.exit(1 if fails else 0)
