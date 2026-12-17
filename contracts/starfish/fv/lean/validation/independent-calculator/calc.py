#!/usr/bin/env python3
"""Independent soundness calculator for the Ziren fork's WHIR/FRI schedules (BCHKS25 Thm 1.5 / 4.2).
All numbers are RAW bits (no grind credit), union bound over every term listed.
Usage: python3 calc.py [old|new|both]
"""
import math, sys
from math import log2, sqrt, ceil
P = 2**31 - 2**24 + 1
LF5 = 5 * log2(P)      # |EF| degree 5
LF4 = 4 * log2(P)      # only for sensitivity (no schedule here uses degree 4; EXTENSION_DEGREE = 5, EF_DIM = 5)
LF = LF5

def thm_m(m0, curve=False):
    """m_thm: lines (Thm 1.5): ceil(sqrt(rho)/(2 eta)) = m0 at gamma = 1-sqrt(rho)-sqrt(rho)/(2 m0); curves (Thm 4.2 literal): ceil(sqrt(rho)/eta)=2 m0."""
    return max(2 * m0 if curve else m0, 3)

def gap_term(rho, n, m0, curve=False):
    """(2m'^5+3m' gamma rho) n/(3 rho^1.5) + m'/sqrt(rho), gamma at radius for m0, m'=m_thm+1/2. Returns (value, list L)."""
    s = sqrt(rho); mp = thm_m(m0, curve) + 0.5
    gamma = 1 - s - s / (2 * m0)
    assert 0 < gamma < 1 - s
    return (2 * mp**5 + 3 * mp * gamma * rho) * n / (3 * rho * s) + mp / s, mp / s

def fold_bits(rho, log_n, m0, old_rule=False):
    """one fold step: 3L + gap, n = 2^log_n = |domain of the halved code|."""
    if old_rule:   # the pre-fix rule: m' = m0 + 1/2, no floor at 3 (invalid for m0<3)
        s = sqrt(rho); mp = m0 + .5; gamma = 1 - s - s / (2 * m0)
        gap = (2 * mp**5 + 3 * mp * gamma * rho) * 2**log_n / (3 * rho * s) + mp / s; L = mp / s
    else:
        gap, L = gap_term(rho, 2**log_n, m0)
    return LF - log2(3 * L + gap)

def batch_bits(rho, log_n, m0, stripes):
    """curve, Thm 4.2 literal, factor M = stripes-1."""
    gap, L = gap_term(rho, 2**log_n, m0, curve=True)
    return LF - log2(max(stripes - 1, 1) * gap)

def batch_bits_ud(rho, log_n, stripes):
    """unique decoding curve: M (gamma n + 1)/|F|, gamma=(1-rho)/2."""
    return LF - log2(max(stripes - 1, 1) * ((1 - rho) / 2 * 2**log_n + 1))

def qbits_j(rho, m0):  return -log2(sqrt(rho) * (1 + 1 / (2 * m0)))
def qbits_ud(rho):     return -log2((1 + rho) / 2)

def ood_bits(Llist, log_deg, s):
    """WHIR out-of-domain: (L^2/2) (deg/|F|)^s, deg = 2^log_deg."""
    return s * (LF - log_deg) - log2(Llist**2 / 2)

def union(bits):
    return -log2(sum(2.0**-b for b in bits))

# ---------------------------------------------------------------- plain schedules (core later, compress, wrap, Q6)
def plain(name, lsh, folds, rates, queries, m_of, ood=2, stripes=None, ud0=False, final_extra_log=None, ood_s=2):
    """rates[r] = queried log_inv_rate of phase r; queries[r] = count of phase r (last = final queries).
    m_of(r) = Johnson m of round r (0 = unique decoding). folds[r] folds of round r; final poly 2^(lsh-sum(folds))."""
    T = []   # (label, bits)
    log_dim = lsh
    for r, f in enumerate(folds):
        rate = 2.0**-rates[r]; m0 = m_of(r)
        # theorem rho: (K-1)/n, K=2^log_dim  (off by 1/n from the rate); here K=2^(log_dim) polynomial coeffs
        q = queries[r]
        T.append((f"query r{r}", q * (qbits_ud(rate) if m0 == 0 else qbits_j(rate, m0))))
        for s in range(1, f + 1):
            ln = log_dim - s + rates[r]
            if m0 == 0:   # Thm 1.3 lossless: (gamma n + 1)/|F| , L=1
                b = LF - log2(3 + (1 - rate) / 2 * 2**ln + 1)
            else:
                b = fold_bits(rate, ln, m0)
            T.append((f"fold r{r}.{s}", b))
        # OOD of the oracle committed by round r (it is queried by round r+1)
        if r + 1 < len(folds) and ood:
            Lr = (thm_m(m_of(r + 1)) + .5) / sqrt(2.0**-rates[r + 1]) if m_of(r + 1) else 1
            T.append((f"ood after r{r}", ood_bits(Lr, lsh - sum(folds[:r + 1]), ood_s)))
        log_dim -= f
    for r in range(1, len(folds)):
        Lr = (thm_m(m_of(r)) + .5) / sqrt(2.0**-rates[r]) if m_of(r) else 1
        T.append((f"shift comb r{r} l(t+1)/F", LF - log2(Lr * (queries[r - 1] + 1))))
    if stripes:
        r0 = 2.0**-rates[0]
        T.append((f"batch ({stripes} stripes) n=2^(lsh+rate)", (batch_bits_ud(r0, lsh + rates[0], stripes) if m_of(0) == 0 else batch_bits(r0, lsh + rates[0], m_of(0), stripes))))
    # sumcheck round polynomials: degree<=3 over |EF| per folding challenge plus batching / OOD-combination coins
    nch = sum(folds) + len(folds)
    T.append((f"sumcheck+combine coins ({nch})", LF - log2(3 * nch + sum(queries))))
    return name, T

def report(name, T, claim=(112, 115), skip=()):
    print(f"\n=== {name}")
    rows = sorted(T, key=lambda x: x[1])
    for l, b in rows[:6]:
        print(f"   {l:42s} {b:8.2f}")
    mn = rows[0]
    tot = union([b for _, b in T])
    print(f"   weakest: {mn[0]} = {mn[1]:.2f}   #terms={len(T)}   union total = {tot:.2f}   "
          + "  ".join(f"[>= {c}: {'OK' if mn[1] >= c else 'FAIL'}]" for c in claim))
    return mn[1], tot

# ---------------------------------------------------------------- zk compact shrink (replica of zk_stages / zk_compact_whir_config)
ZK_MASK_CELLS = 2**14; ZK_MASK_COORDS = 2; EF_DIM = 5; INPUT_MASK_ROWS = ZK_MASK_COORDS * EF_DIM

def zk_stages(lsh, folds, rates, queries):
    n = len(folds); st = []; rem = lsh
    for s in range(n):
        k = folds[s]; w = 1 << k; q = queries[s]
        if s == 0:
            aux = INPUT_MASK_ROWS + min(ZK_MASK_CELLS, 1 << (lsh - 1)) // w; carried = 0
        else:
            p = st[-1]; carried = p['aux'] + p['seeds']
            aux = ZK_MASK_COORDS + -(-(carried + 2) // w)       # pad = max(ood,1)=2 (ood_samples 2)
            if (aux * w) & (aux * w - 1) == 0: aux += 1
        seeds = q + 1; main = (1 << rem) // w; coeff = seeds + main + aux
        dl = rem - k + rates[s]
        st.append(dict(w=w, seeds=seeds, main=main, aux=aux, dl=dl, q=q, coeff=coeff, k=k, rem=rem))
        rem -= k
    return st

def zk_solve(lsh, folds, rates, m0, target=129.5, pow_=27, floor=112.0):
    n = len(folds); queries = [4] * n
    for _ in range(50):
        st = zk_stages(lsh, folds, rates, queries); new = []
        for s, x in enumerate(st):
            lr = x['dl'] - log2(x['coeff']); b = lr / 2 - log2(1 + 1 / (2 * m0))
            new.append(max(ceil((target - pow_) / b), ceil(floor / b)))
        if new == queries: break
        queries = new
    return queries, zk_stages(lsh, folds, rates, queries)

def zk(name, lsh, folds, rates, m0, stripes=544, ood=2, queries=None, **kw):
    if queries is None: queries, st = zk_solve(lsh, folds, rates, m0, **kw)
    else: st = zk_stages(lsh, folds, rates, queries)
    T = []
    for s, x in enumerate(st):
        # theorem rho = (K-1)/n
        rho = (x['coeff'] - 1) / 2**x['dl']
        T.append((f"query s{s} (q={x['q']}, rate 2^-{x['dl']-log2(x['coeff']):.2f})", x['q'] * qbits_j(rho, m0)))
        for step in range(1, x['k'] + 1):
            T.append((f"fold s{s}.{step}", fold_bits(rho, x['dl'] + x['k'] - step, m0)))
        if s + 1 < len(st):
            Ls = (thm_m(m0) + .5) / sqrt((st[s + 1]['coeff'] - 1) / 2**st[s + 1]['dl'])
            T.append((f"ood into s{s+1}", ood_bits(Ls, st[s + 1]['rem'], ood)))
    last = st[-1]; rho = (last['coeff'] - 1) / 2**last['dl']
    T.append(("final mix gamma* (fork convention n=2^dl)", fold_bits(rho, last['dl'], m0)))
    f0 = st[0]; rho0 = (f0['coeff'] - 1) / 2**f0['dl']
    T.append((f"batch {stripes} stripes, fork n=2^dl0", batch_bits(rho0, f0['dl'], m0, stripes)))
    T.append((f"batch {stripes} stripes, literal n=2^(dl0+k0)", batch_bits(rho0, f0['dl'] + f0['k'], m0, stripes)))
    for s_ in range(1, len(st)):
        Lr = (thm_m(m0) + .5) / sqrt((st[s_]['coeff'] - 1) / 2**st[s_]['dl'])
        T.append((f"shift comb s{s_} l(t+1)/F", LF - log2(Lr * (st[s_ - 1]['q'] + 1))))
    T.append(("sumcheck+combine coins", LF - log2(3 * 20 + sum(queries))))
    return name, T, queries

if __name__ == "__main__":
    mode = sys.argv[1] if len(sys.argv) > 1 else "both"
    out = {}
    def go(res, claim=(112, 115), drop=()):
        nm, T = res[0], [t for t in res[1] if not any(d in t[0] for d in drop)]
        return report(nm, T, claim)
    if mode in ("old", "both"):
        print("######## OLD parameters (m=1), under the PRE-FIX rule m'=m+1/2 (no floor at 3)")
        # compress old: rates [5,9,10,12], m=1, folds [2,4,4,4]; queries from old floor 112
        mo = 1
        rates = [5, 9, 10, 12]; qs = [ceil(112 / qbits_j(2.0**-r, mo)) for r in rates]
        T = []; ld = 21
        for r, f in enumerate([2, 4, 4, 4]):
            for s in range(1, f + 1): T.append((f"fold r{r}.{s}", fold_bits(2.0**-rates[r], ld - s + rates[r], mo, old_rule=True)))
            ld -= f
        print("compress OLD fold-only:"); report("compress OLD (m=1) folds", T)
        # zk old: rates [6,9,11,13], m=1
        qz, st = zk_solve(21, [4]*4, [6, 9, 11, 13], 1)
        T = []
        for s, x in enumerate(st):
            rho = x['coeff'] / 2**x['dl']
            for step in range(1, 5): T.append((f"fold s{s}.{step}", fold_bits(rho, x['dl'] + 4 - step, 1, old_rule=True)))
        last = st[-1]; T.append(("final mix (old rule)", fold_bits(last['coeff']/2**last['dl'], last['dl'], 1, old_rule=True)))
        report("zk OLD (m=1) folds+final mix, queries %s" % qz, T)
        # Q6 old: folds [3,4,4,3,3], rates [6,7,9,10,11], m=1
        T = []; ld = 21
        for r, f in enumerate([3, 4, 4, 3, 3]):
            for s in range(1, f + 1): T.append((f"fold r{r}.{s}", fold_bits(2.0**-[6,7,9,10,11][r], ld - s + [6,7,9,10,11][r], 1, old_rule=True)))
            ld -= f
        report("Q6 OLD (m=1) folds", T)
    if mode in ("new", "both"):
        print("\n######## m=3 candidate (working tree of /Users/z/q6-final/m3/wt at time of run)")
        # core later rounds: lsh 21, folds [3,6,6], final 6, start rate 1, rates 1,4,7; r0 unique decoding m=0, later m=3
        rates = [1, 4, 7]
        qs = [max(ceil((128 - 22) / qbits_ud(2.0**-1)), ceil(112 / qbits_ud(2.0**-1)))] + [max(ceil((128 - 22) / qbits_j(2.0**-r, 3)), ceil(112 / qbits_j(2.0**-r, 3))) for r in rates[1:]]
        print("core queries", qs)
        go(plain("core (r0 UD; later m=3)", 21, [3, 6, 6], rates, qs, lambda r: 0 if r == 0 else 3, stripes=544))
        # compress: [5,7,8,10], m=3, folds [2,4,4,4]; queries 50,35,30,24 (re-derived)
        rates = [5, 7, 8, 10]; qs = [ceil(112 / qbits_j(2.0**-r, 3)) for r in rates]; print("compress queries", qs)
        for st_ in (32, 64):
            go(plain(f"compress m=3 ({st_} stripes)", 21, [2, 4, 4, 4], rates, qs, lambda r: 3, stripes=st_))
        # wrap: m=3, rates 3,6,9,12, 24 stripes, queries ceil((128-24)/bits)
        rates = [3, 6, 9, 12]; qs = [ceil((128 - 24) / qbits_j(2.0**-r, 3)) for r in rates]; print("wrap queries", qs)
        go(plain("wrap m=3 (24 stripes)", 21, [2, 4, 4, 4], rates, qs, lambda r: 3, stripes=24), claim=(112, 115, 128))
        # Q6 compact: folds [4,4,4,3], rates [5,7,8,10], m=3, target 140 pow 28
        rates = [5, 7, 8, 10]; qs = [ceil((140 - 28) / qbits_j(2.0**-r, 3)) for r in rates]; print("Q6 queries", qs)
        for st_ in (32, 64, 544):
            go(plain(f"Q6 compact m=3 ({st_} stripes)", 21, [4, 4, 4, 3], rates, qs, lambda r: 3, stripes=st_))
        # zk: folds [4]*4, rates [5,7,9,11], m=3
        nm, T, qz = zk("zk compact m=3", 21, [4] * 4, [5, 7, 9, 11], 3)
        print("zk queries", qz); report(nm, T)


def logup(Ntot_log2, nvars):
    """Papini-Habock Prop 2 + Prop 1 over |EF|: ((M+1)2^n - 1)/(|F|-|H|) + n(3n+1)/(2|F|), with (M+1)2^n := 2^Ntot_log2 (total fingerprints), nvars = n+m."""
    return LF - log2(2.0**Ntot_log2 + nvars * (3 * nvars + 1) / 2)

def batch_rate_limit():
    print("\nmax log_inv_rate of first oracle for batch >= floor (lsh=21, literal curve m0=3 [m_thm 6] / m_thm=3):")
    for st_ in (16, 24, 32, 64, 544):
        row = []
        for fl in (112, 115):
            for mth in (6, 3):
                best = None
                for r in range(1, 14):
                    rho = 2.0**-r; sr = sqrt(rho); mp = mth + .5; g = 1 - sr - sr / 6
                    gap = (2 * mp**5 + 3 * mp * g * rho) * 2**(21 + r) / (3 * rho * sr) + mp / sr
                    b = LF - log2((st_ - 1) * gap)
                    if b >= fl: best = r
                row.append(best)
        print(f"  stripes={st_:4d}: floor112 m6:{row[0]} m3:{row[1]} | floor115 m6:{row[2]} m3:{row[3]}")

if __name__ == "__main__" and len(sys.argv) > 2 and sys.argv[2] == "extra":
    batch_rate_limit()
    for N in (30, 33, 36, 40):
        print(f"LogUp-GKR Prop1+2, total fingerprints 2^{N}, n+m=40: {logup(N, 40):.2f} bits")
    print("fork's stated LogUp-GKR raw: 84 bits (logup_gkr.rs doc); reproducing needs (M+1)2^n ~ 2^%.1f" % (LF - 84))
