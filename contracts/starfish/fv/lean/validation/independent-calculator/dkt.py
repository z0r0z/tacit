#!/usr/bin/env python3
"""DKT26 (ePrint 2026/2056) Thm 4.4 / Lemma 4.3 / Cor 6.6 calculator. Raw bits, no grind. Imports calc.py (BCHKS25 side)."""
from math import ceil, floor, log2, sqrt
from calc import LF, union, fold_bits as bchks_fold, qbits_j, qbits_ud, zk_solve, batch_bits as bchks_batch, batch_bits_ud

def Psi(D, B): return 1 + (2*D-1)*(2*B-1) + 2*max(B-2*D-1, 0)
def E_ord(D, A, n, B, H, l=1, L=None):
    L = D+1 if L is None else L
    return (2*B-1)*H + (n-L+1)/(A-L+1)*(l*B + H*Psi(D, B)) + l*(n-L)*B

def dkt(D, n, eta0, l=1):
    """returns (B_cf for received curve of degree l, list bound, m, A). D=K-1 message degree, n domain."""
    rm = D/n; a = sqrt(rm)+eta0
    if a > 1: return None
    A = ceil(a*n)
    m = max(ceil(sqrt(rm)/(2*eta0) - 1e-12), 3); t = m+.5
    Bj = ceil(t/sqrt(rm)) - 1; BZ = ceil(t*t/(3*rm)) - 1
    Bcf = E_ord(D, A, n, Bj, BZ, l)
    lst = min(Bj, floor(n*(A-D)/(A*A-n*D))) if A*A > n*D else Bj
    return Bcf, lst, m, A

def fold_dkt(K, ln, rate, mcode, d=3):
    """one fold step; polynomial dim K coefficients (D=K-1), n=2^ln; eta0 at the schedule's radius sqrt(rho)/(2 mcode)."""
    n = 2**ln; D = K-1; eta0 = sqrt(D/n)/(2*mcode)
    r = dkt(D, n, eta0); Bcf, lst, m, A = r
    return LF - log2(d*lst + Bcf)

def batch_dkt(K, ln, mcode, stripes):
    n = 2**ln; D = K-1; eta0 = sqrt(D/n)/(2*mcode)
    Bcf = dkt(D, n, eta0, l=max(stripes-1, 1))[0]
    return LF - log2(Bcf)

def batch_dkt_ud(K, ln, stripes):
    """UD agreement a=(1+rho)/2: eta0 = a - sqrt(rho_-). DKT bound vs BCHKS Thm1.3 curve; min error reported separately."""
    n = 2**ln; D = K-1; rho = (D+1)/n; eta0 = (1+rho)/2 - sqrt(D/n)
    r = dkt(D, n, eta0, l=max(stripes-1, 1))
    return (LF - log2(r[0])) if r else None

def plain(name, lsh, folds, rates, qs, mcodes, stripes=()):
    T = []; ld = lsh
    for r, f in enumerate(folds):
        m = mcodes[r]; rho = 2.0**-rates[r]
        T.append((f"query r{r}", qs[r]*(qbits_ud(rho) if m == 0 else qbits_j(rho, m))))
        for s in range(1, f+1):
            dim = ld-s
            if m == 0:  # unique decoding: min error of DKT(eta0 from UD agreement) and BCHKS Thm1.3 line
                n = 2**(dim+rates[r]); K = 2**dim
                e = [LF - log2(3 + (1-rho)/2*n + 1)]
                rr = dkt(K-1, n, (1+K/n)/2 - sqrt((K-1)/n))
                if rr: e.append(LF - log2(3*rr[1] + rr[0]))
                T.append((f"fold r{r}.{s}", max(e)))
            else:
                T.append((f"fold r{r}.{s}", fold_dkt(2**dim, dim+rates[r], rates[r], m)))
        ld -= f
    for sx in stripes:
        m0 = mcodes[0]
        T.append((f"batch {sx}", batch_dkt(2**lsh, lsh+rates[0], m0, sx) if m0 else batch_dkt_ud(2**lsh, lsh+rates[0], sx)))
    return name, T

def rep(name, T, show=4):
    rows = sorted(T, key=lambda x: x[1])
    q = min(b for l, b in T if l.startswith('query')); f = min(b for l, b in T if l.startswith('fold'))
    print(f"{name:34s} min query {q:8.3f}  min fold {f:8.3f}  | weakest {rows[0][0]} {rows[0][1]:.2f}  union {union([b for _,b in T]):.2f}")

def zk_dkt(name, lsh, folds, rates, m, queries=None, stripes=(544,)):
    qz, st = zk_solve(lsh, folds, rates, m) if queries is None else (queries, None)
    T = []
    for s, x in enumerate(st):
        T.append((f"query s{s}", x['q']*qbits_j((x['coeff'])/2**x['dl'], m)))
        for step in range(1, x['k']+1):
            T.append((f"fold s{s}.{step}", fold_dkt(x['coeff'], x['dl']+x['k']-step, 0, m)))
    last = st[-1]
    T.append(("final mix", fold_dkt(last['coeff'], last['dl'], 0, m)))
    for sx in stripes:
        f0 = st[0]
        T.append((f"batch {sx} (row n=2^dl0, Cor 6.6)", batch_dkt(f0['coeff'], f0['dl'], m, sx)))
    return name, T, qz

if __name__ == "__main__":
    print("== FROZEN (7b8ba29) schedules, DKT Thm 4.4 (clamp m>=3 in theorem; radius eta0=sqrt(rho)/(2 m_code))")
    # core: later rounds m=3; round0 UD
    rates = [1, 4, 7]
    qs = [max(ceil(106/qbits_ud(.5)), ceil(112/qbits_ud(.5)))] + [max(ceil(106/qbits_j(2.0**-r, 3)), ceil(112/qbits_j(2.0**-r, 3))) for r in rates[1:]]
    rep("core", plain("core", 21, [3, 6, 6], rates, qs, [0, 3, 3])[1])
    rates = [5, 9, 10, 12]; qs = [ceil(112/qbits_j(2.0**-r, 1)) for r in rates]
    rep("compress frozen m1", plain("c", 21, [2, 4, 4, 4], rates, qs, [1]*4)[1])
    rep("step3 zk frozen m1", zk_dkt("z", 21, [4]*4, [6, 9, 11, 13], 1)[1])
    rates = [6, 7, 9, 10, 11]; qs = [ceil(117/qbits_j(2.0**-r, 1)) for r in rates]
    rep("step5 Q6 frozen m1 (target145)", plain("q", 21, [3, 4, 4, 3, 3], rates, qs, [1]*5)[1])
    print("\n== m=3 candidate (uncommitted tree), DKT")
    rates = [5, 7, 8, 10]; qs = [ceil(112/qbits_j(2.0**-r, 3)) for r in rates]
    for sx in (32, 64, 544):
        rep(f"compress m3 +batch{sx}", plain("c", 21, [2, 4, 4, 4], rates, qs, [3]*4, stripes=(sx,))[1])
    rep("Q6 m3", plain("q", 21, [4, 4, 4, 3], rates, qs, [3]*4)[1])
    nm, T, qz = zk_dkt("zk m3", 21, [4]*4, [5, 7, 9, 11], 3); rep("zk m3 " + str(qz), T)
    print("\n== batching raw floors (lsh=21, first-oracle rate 2^-r, m_code for radius), DKT curve degree l=stripes-1; row code per Cor 6.6")
    for sx in (32, 64, 544):
        for r in (1, 2, 3, 4, 5):
            print(f" stripes {sx:3d} rate 2^-{r}: UD(min of DKT, BCHKS1.3-curve) ", end="")
            ud_b = batch_bits_ud(2.0**-r, 21+r, sx); ud_d = batch_dkt_ud(2**21, 21+r, sx)
            print(f"{max(ud_b, ud_d or 0):7.2f} (bchks {ud_b:.2f} dkt {ud_d if ud_d is None else round(ud_d,2)})  Johnson m1/m3: {batch_dkt(2**21,21+r,1,sx):7.2f} {batch_dkt(2**21,21+r,3,sx):7.2f}")
