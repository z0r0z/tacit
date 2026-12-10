#!/usr/bin/env python3
"""Round 5 exact fractions for the frozen 32-query spend report; optionally probe its real AIR.

This checks the source's round-by-round minimum convention. It does not
turn that convention into a sum bound or prove the cryptographic reduction.
The Rust probe is compiled in a temporary copy of the original spend crate,
using its unchanged Cargo.lock and source, with only local paths relocated.
"""
from __future__ import annotations

import argparse
from decimal import Decimal, localcontext
from fractions import Fraction
import hashlib
import json
from math import isqrt
from pathlib import Path
import shutil
import subprocess
import tempfile

from round5_relation_binding import FROZEN_TACIT_COMMIT, run_check as relation_binding

ROOT = Path(__file__).resolve().parents[1]
STARFISH = ROOT.parents[1]
REPO = STARFISH.parents[1]
SPEND = STARFISH / "spend"
VALIDATION = ROOT / "validation"
P3_COMMIT = "0d803737b681774186cd283b1fd2d8e493655c82"
TACIT_COMMIT = FROZEN_TACIT_COMMIT
EXPECTED = {
    "collision_resistance": 128, "commit_pow_bits": 0, "conjectured": 128,
    "degree_bits": 8, "log_blowup": 6, "log_final_poly_len": 0,
    "log_rows": 7, "main_next": True, "main_width": 254,
    "max_combo": 2, "max_constraint_degree": 3, "max_log_arity": 3,
    "num_batched_functions": 636, "num_constraints": 371,
    "num_modulus_bits": 154, "num_queries": 32, "num_quotient_chunks": 8,
    "preprocessed_next": True, "preprocessed_width": 14, "proven": 113,
    "proven_ldr": 113, "proven_udr": 51, "query_pow_bits": 20,
    "random_codewords": 5, "zero_query_grinding_credit": 95,
    "zero_query_grinding_credit_ldr": 95, "zero_query_grinding_credit_udr": 31,
}
N, K, D, FIELD = 16384, 256, 255, 2**154
LABELS = ["ALI", "DEEP", "query", "fold_curve", "fold_weighted", "batch_curve", "collision"]


def sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def decimal_bits(error):
    with localcontext() as ctx:
        ctx.prec = 90
        ratio = Decimal(error.numerator) / Decimal(error.denominator)
        return str(-ratio.ln() / Decimal(2).ln())


def integer_floor(error):
    bits = 0
    while error.numerator * 2**(bits+1) <= error.denominator:
        bits += 1
    assert error.numerator * 2**bits <= error.denominator
    assert error.denominator < error.numerator * 2**(bits+1)
    return bits


def exact_terms(m, credit, old=False):
    charge = (Fraction(4*N*N*(2*m+1)**7, 3) if old else
              Fraction(N*N*(2*m+1)**3, 3*D))
    values = [
        Fraction(371*(8*m+4), FIELD),
        Fraction(2305*(8*m+4), FIELD),
        Fraction((2*m+1)**32, (16*m)**32*2**credit),
        7*charge/FIELD,
        Fraction(64*(N+1)*(2*m+1), FIELD),
        635*charge/FIELD,
        Fraction(1, 2**128),
    ]
    return dict(zip(LABELS, values))


def fraction_record(x):
    return {"numerator": x.numerator, "denominator": x.denominator,
            "integer_bit_floor": integer_floor(x), "approx_bits": decimal_bits(x)}


def optimum(credit, old=False):
    candidates = [m for m in range(3, 1001) if 4*2*m*m < K*(4*m+1)]
    assert candidates == list(range(3, 129))
    assert all(2*m+1 < 16*m and (K+2)*16*m < (2*m+1)*N for m in candidates)
    selected = min(candidates, key=lambda m: max(exact_terms(m, credit, old).values()))
    terms = exact_terms(selected, credit, old)
    worst = max(terms.values())
    return {"credit_bits": credit, "best_m": selected,
            "candidate_min": 3, "candidate_max": 128, "candidate_count": len(candidates),
            "binding_terms": [k for k, v in terms.items() if v == worst],
            "optimum": fraction_record(worst),
            "terms": {k: fraction_record(v) for k, v in terms.items()}}


def ceil_div(a, b):
    return (a+b-1)//b


def ceil_sqrt_fraction(a, b):
    lo = isqrt(a//b)
    return lo if lo*lo*b == a else lo+1


def curve_witness(m, ell):
    agreement = ceil_sqrt_fraction((2*m+1)**2*D*N, (2*m)**2)
    jet = ceil_sqrt_fraction((2*m+1)**2*N, 4*D)-1
    line_h = ceil_div((2*m+1)**2*N, 12*D)-1
    h = ceil_div(ell*(2*m+1)**2*N, 12*D)-1
    variables = sum((m*agreement-D*j)*max(h+1-ell*j, 0) for j in range(jet+1))
    equations = N*sum((m-b)*max(h+1-ell*b, 0) for b in range(m))
    psi = 1+(2*D-1)*(2*jet-1)+2*max(jet-2*D-1, 0)
    den = agreement-D
    num = ((2*jet-1)*h+ell*(N-K)*jet)*den + (N-K+1)*(ell*jet+h*psi)
    charge = ell*Fraction(N*N*(2*m+1)**3, 3*D)
    finite = Fraction(num, den)
    assert variables > equations
    assert finite < charge
    assert agreement*16*m <= (2*m+1)*N
    assert h*12*D < ell*(2*m+1)**2*N <= (h+1)*12*D
    return {"m": m, "curve_degree": ell, "coefficients": K, "degree": D,
            "domain": N, "agreement": agreement, "jet": jet,
            "line_H": line_h, "curve_H": h,
            "variables": variables, "equations": equations,
            "surplus": variables-equations,
            "finite_E_numerator": finite.numerator, "finite_E_denominator": finite.denominator,
            "closed_charge_numerator": charge.numerator, "closed_charge_denominator": charge.denominator,
            "finite_count_below_closed_charge": True,
            "actual_nominal_rate_agreement_at_least_witness_threshold": True}


def rust_probe(offline=False):
    cargo = shutil.which("cargo") or str(Path.home()/".cargo/bin/cargo")
    with tempfile.TemporaryDirectory(prefix="tacit-round5-spend-security-") as tmp:
        dest = Path(tmp)/"spend"
        shutil.copytree(SPEND, dest, ignore=shutil.ignore_patterns("target", ".git"))
        manifest = dest/"Cargo.toml"
        text = manifest.read_text()
        text = text.replace('path = "../block"', f'path = "{STARFISH}/block"')
        text = text.replace('path = "../vendor/p3-uni-stark"', f'path = "{STARFISH}/vendor/p3-uni-stark"')
        manifest.write_text(text)
        (dest/"examples").mkdir(exist_ok=True)
        shutil.copyfile(ROOT/"scripts/round5_spend_security.rs", dest/"examples/round5_spend_security.rs")
        command = [cargo, "run", "--locked", "--release", "--example", "round5_spend_security",
                   "--target-dir", str(SPEND/"target")]
        if offline:
            command.insert(2, "--offline")
        result = subprocess.run(command, cwd=dest, text=True, capture_output=True)
        (VALIDATION/"round5-spend-probe-rust.log").write_text(result.stderr)
        if result.returncode:
            raise SystemExit(f"Rust probe failed ({result.returncode}); see validation/round5-spend-probe-rust.log")
        assert sha(dest/"Cargo.lock") == sha(SPEND/"Cargo.lock"), "probe changed the lockfile"
        for path in (SPEND/"src").rglob("*.rs"):
            assert sha(path) == sha(dest/path.relative_to(SPEND)), "probe changed production source"
        observed = json.loads(result.stdout)
        (VALIDATION/"round5-spend-source-shape.json").write_text(json.dumps(observed, indent=2)+"\n")
        return observed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rust", action="store_true", help="compile the real AIR probe before checking arithmetic")
    parser.add_argument("--offline", action="store_true", help="use cached Cargo dependencies only")
    args = parser.parse_args()
    binding = relation_binding()
    observed = rust_probe(args.offline) if args.rust else json.loads(
        (VALIDATION/"round5-spend-source-shape.json").read_text())
    runtime_binding = observed.pop("relation_binding")
    assert runtime_binding == {"description": binding["description"],
                               "id_hex": binding["relation_id_hex"],
                               "sha256_matches": True, "query_count_matches": True}
    assert observed == EXPECTED, {k: (EXPECTED.get(k), observed.get(k)) for k in EXPECTED if EXPECTED.get(k) != observed.get(k)}
    dkt, raw, old = optimum(20), optimum(0), optimum(20, True)
    assert (dkt["best_m"], dkt["optimum"]["integer_bit_floor"]) == (9, 113)
    assert (raw["best_m"], raw["optimum"]["integer_bit_floor"]) == (128, 95)
    assert (old["best_m"], old["optimum"]["integer_bit_floor"]) == (3, 96)
    fixed_raw_terms = exact_terms(dkt["best_m"], 0)
    fixed_raw = max(fixed_raw_terms.values())
    assert integer_floor(fixed_raw) == 93
    assert fixed_raw == fixed_raw_terms["query"]
    witnesses = [curve_witness(m, ell) for m in (9,128) for ell in (7,635)]
    paths = [SPEND/"src/lib.rs", SPEND/"src/tests.rs", SPEND/"src/shape.rs", SPEND/"src/relation.rs",
             SPEND/"Cargo.toml", SPEND/"Cargo.lock",
             STARFISH/"vendor/p3-uni-stark/src/security.rs", REPO/"docs/QUANTUM-STATUS.md"]
    data = {
        "tacit_base": TACIT_COMMIT, "plonky3_revision": P3_COMMIT,
        "status": "PASS_SOURCE_REPORT_ARITHMETIC",
        "claim_level": "L0 exact arithmetic; L1 source probe; protocol soundness remains conditional",
        "composition_convention": "minimum bit count across rounds; maximum over candidate multiplicities",
        "whole_protocol_sum_bound_certified": False,
        "source_probe_reexecuted": args.rust,
        "source_probe": observed,
        "relation_binding": runtime_binding,
        "historical_round4": {"queries": 30, "credited_floor": 109, "credited_m": 25,
                              "reoptimized_zero_credit_floor": 89, "zero_credit_m": 128,
                              "artifact": "validation/round4-spend-security.json",
                              "status": "HISTORICAL_UNCHANGED"},
        "source_hashes": [{"path": str(p.relative_to(REPO)), "sha256": sha(p)} for p in paths],
        "geometry": {"trace_rows": 128, "hiding_committed_coefficients": K,
                     "lde_domain": N, "nominal_rate": "1/64", "fri_degree": D,
                     "johnson_rate": "255/16384", "list_decoding_degree": 256,
                     "opening_powers": 636, "batch_curve_degree": 635,
                     "field_lower_bound_bits": 154, "field_cardinality": 2130706433**5},
        "dkt26": dkt, "dkt26_zero_query_grinding_credit": raw, "bciks20_source_comparison": old,
        "dkt26_zero_credit_at_credited_optimum": {
            "m": dkt["best_m"], "credit_bits": 0, "optimum_recomputed": False,
            "binding_terms": [k for k,v in fixed_raw_terms.items() if v == fixed_raw],
            "reported_error": fraction_record(fixed_raw),
            "interpretation": "Source comment about 93 without credit, holding credited optimum m=9 fixed; reoptimized zero-credit result is separate."},
        "conjectured_source_report": {"bits": 128, "proved_as_cryptography": False},
        "curve_witnesses": witnesses,
        "paper_reference": {"url": "https://opencryptology.org/2026/2056.pdf",
                            "sha256": "76a387313adbbd8bc1dd74b5450a4c6efa5a2a61012ac54bd6feaa3954339c6f",
                            "sections": ["Lemma 3.11", "Lemma 4.3", "Theorem 4.4", "Corollary 6.6", "Section 7.1"]},
        "limits": ["No formalization of DKT26 or the PCS reduction", "No Rust refinement proof",
                   "No cryptographic grinding reduction", "No claim that minimum equals summed error",
                   "Source 154-bit lower-bound convention retained", "Rounded decimals are display only; decisions use fractions"],
    }
    (VALIDATION/"round5-spend-security.json").write_text(json.dumps(data, indent=2)+"\n")
    print("PASS: 32-query source shape and relation ID; exact DKT26 floor113 at m9; fixed-m raw floor93; reoptimized raw floor95 at m128; BCIKS20 floor96 at m3; four curve-H witnesses.")


if __name__ == "__main__":
    main()
