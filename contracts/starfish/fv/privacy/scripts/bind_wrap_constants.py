#!/usr/bin/env python3
"""Bind the numeric parameters of the Starfish block wrap (the blinded compact shrink of the
Ziren fork) to the Lean package.

The wrap's sources are NOT in this repository: they are read from a checkout of the pinned Ziren fork
revision, with `git show REV:path`, so the working tree of that checkout does not matter.  The script
therefore needs `--ziren DIR` (or $ZIREN_DIR), a git checkout that contains the pinned revision.  The
fork is public (https://github.com/z0r0z/Ziren, tag starfish-beta); a shallow fetch of the one revision
is enough:
    git init ziren-pin && cd ziren-pin && git remote add origin https://github.com/z0r0z/Ziren.git
    git fetch --depth 1 origin 9dad0989406fb25943e8ffd2945a7abc8e5b321f      # then ZIREN_DIR=$PWD

What it does
  * reads the numbers the wrap statements use (mask degrees, random rows, mask-region size, seeds per
    query, stripe cap, the production WHIR schedule, the extension degree) and writes them, each with a
    file:line citation, to `TacitPrivacy/WrapParams.lean`;
  * records "structure fingerprints": source lines whose *shape* the Lean model relies on (the
    nonzero-challenge checks, the way a mask is added to a message, the layer-mask formula, the
    rank check of the random rows, ...).  If one of them moves or changes, `--check` fails, which is
    the signal that the model must be re-read against the new code;
  * `--check` regenerates the file in memory and fails (exit 1) if the file on disk differs.

Usage
  scripts/bind_wrap_constants.py --ziren DIR            write TacitPrivacy/WrapParams.lean
  scripts/bind_wrap_constants.py --ziren DIR --check    fail if the file on disk differs
Options
  --repo DIR       repository root (default: derived from this script's location)
  --ziren DIR      git checkout of the Ziren fork (default: $ZIREN_DIR)
  --rev REV        revision to read (default: the pinned one below; the checkout must resolve it to
                   exactly the pinned full hash)

The script itself makes no network access (fetching the checkout is a separate step).  Only the
standard library.
"""
import argparse
import os
import pathlib
import re
import subprocess
import sys

import bind_constants as bc

HERE = pathlib.Path(__file__).resolve().parent
PKG = HERE.parent
OUT = PKG / "TacitPrivacy" / "WrapParams.lean"
ZIREN_REV = "9dad0989406fb25943e8ffd2945a7abc8e5b321f"

MASK = "crates/pcs/src/zk_mask.rs"
SKIP = "crates/pcs/src/shard_level/univariate_skip.rs"
SHZK = "crates/pcs/src/shard_level/zk.rs"
BUDGET = "crates/pcs/src/zk_budget.rs"
WHIR = "crates/pcs/src/whir/zk.rs"
KB = "crates/pcs/src/kb31_poseidon2.rs"
JAG_PCS = "crates/pcs/src/jagged_pcs.rs"
ZEROCHECK = "crates/pcs/src/shard_level/zk_zerocheck.rs"
GKR = "crates/pcs/src/shard_level/row_gkr/zk.rs"
JAG_ZK = "crates/pcs/src/jagged_zk.rs"
KB_HPP = "crates/core/machine/include/kb31_t.hpp"


class GitSource(bc.Source):
    """A file read from a git revision.  Everything from the first top-level `#[cfg(test)]` on is
    dropped (tests are not what runs), so line numbers of the code above it are the real ones."""

    def __init__(self, ziren, rev, path):
        self.label = f"ziren {path}"
        self.path = pathlib.PurePosixPath(path)
        r = subprocess.run(["git", "-C", str(ziren), "show", f"{rev}:{path}"], capture_output=True, text=True,
                           timeout=60)
        if r.returncode != 0:
            raise bc.BindError(f"cannot read {path} at {rev[:8]} in {ziren}: {r.stderr.strip()[:200]}")
        lines = r.stdout.splitlines()
        for i, l in enumerate(lines):
            if l == "#[cfg(test)]":
                lines = lines[:i]
                break
        self.lines = lines


def resolve_rev(ziren, rev):
    r = subprocess.run(["git", "-C", str(ziren), "rev-parse", "--verify", f"{rev}^{{commit}}"],
                       capture_output=True, text=True, timeout=30)
    if r.returncode != 0:
        raise bc.BindError(f"{ziren} has no revision {rev}")
    full = r.stdout.strip()
    if full != ZIREN_REV:
        raise bc.BindError(f"revision {rev} resolves to {full}, expected the pinned {ZIREN_REV}")
    return full


def build(ziren, rev):
    if not ziren:
        raise bc.BindError("the Ziren checkout is needed: pass --ziren DIR or set ZIREN_DIR")
    full = resolve_rev(ziren, rev)
    src = lambda path: GitSource(ziren, full, path)
    mask, skip, shzk, budget, whir, kb = (src(p) for p in (MASK, SKIP, SHZK, BUDGET, WHIR, KB))
    jagpcs, zc, gkr, jagzk = (src(p) for p in (JAG_PCS, ZEROCHECK, GKR, JAG_ZK))
    kbhpp = src(KB_HPP)

    env = {}
    items = []

    def add(name, value, s, no, text, note=None):
        env[name] = value
        items.append((name, value, f"{s.label.replace('ziren ', '')}:{no}", text, note))

    def const_line(name, s, kind="usize"):
        no, text, m = s.find_unique(rf"^\s*(?:pub\s+)?const {name}: {kind} = (.+);\s*(?://.*)?$")
        expr = re.sub(r"(?:crate::)?(?:\w+::)+(\w+)", r"\1", m.group(1))  # path::NAME -> NAME
        add(name, bc.evaluate(expr, env), s, no, text)

    # ---- the univariate skip (message length) ----
    const_line("SKIP_BITS", skip)
    const_line("SKIP_SIZE", skip)
    const_line("SKIP_POLY_LEN", skip)

    # ---- the masks (zk_mask.rs) ----
    const_line("ZEROCHECK_MASK_DEGREE", mask)
    const_line("SKIP_MASK_DEGREE", mask)
    const_line("JAGGED_MASK_DEGREE", mask)
    const_line("GKR_MASK_DEGREE", mask)
    const_line("ZK_MASK_MAX_VARS", mask)
    const_line("ZK_MASK_CELLS", mask)
    const_line("LAYER_MASK_CELLS", mask)
    const_line("VIRTUAL_LEAF_CELLS", mask)
    if env["SKIP_MASK_DEGREE"] != env["SKIP_POLY_LEN"] - 1:
        raise bc.BindError("SKIP_MASK_DEGREE is no longer SKIP_POLY_LEN - 1")

    # ---- random rows (shard_level/zk.rs) ----
    no, text, _ = shzk.find_unique(r"pub const fn zk_random_rows_for_dim\(dim: usize\) -> usize \{")
    body = shzk.lines[no].strip()
    m = re.fullmatch(r"(\d+) \* dim", body)
    if not m:
        raise bc.BindError(f"zk_random_rows_for_dim body is {body!r}, expected `<k> * dim`")
    add("RANDOM_ROWS_FACTOR", int(m.group(1)), shzk, no + 1, body,
        note="derived: `zk_random_rows_for_dim(dim) = RANDOM_ROWS_FACTOR * dim` (the function starts one line above)")

    # ---- budget (zk_budget.rs) ----
    const_line("COLUMN_EVALUATIONS", budget)
    const_line("FOLD_MESSAGE_FREE", budget)

    # ---- the hiding WHIR opening (whir/zk.rs) ----
    const_line("ZK_MASK_COORDS", whir)
    const_line("ZK_MAX_STRIPES", whir)
    no, text, _ = whir.find_unique(r"pub fn zk_seeds\(queries: usize\) -> usize \{")
    body = whir.lines[no].strip()
    m = re.fullmatch(r"queries \+ (\d+)", body)
    if not m:
        raise bc.BindError(f"zk_seeds body is {body!r}, expected `queries + <k>`")
    add("SEEDS_OVER_QUERIES", int(m.group(1)), whir, no + 1, body,
        note="derived: `zk_seeds(queries) = queries + SEEDS_OVER_QUERIES` (the function starts one line above)")

    start, _, _ = whir.find_unique(r"pub fn zk_compact_parameters\(\) -> super::compact_params::CompactWhirParameters \{")
    window = whir.lines[start:start + 20]

    def in_window(pattern):
        for k, l in enumerate(window):
            m = re.search(pattern, l)
            if m:
                return start + 1 + k, l.strip(), m
        raise bc.BindError(f"zk_compact_parameters: no line matches /{pattern}/")

    no, text, m = in_window(r"folds: alloc::vec!\[(.+)\],")
    folds = [int(x) for x in m.group(1).split(",")]
    no2, text2, m2 = in_window(r"queried_log_inv_rates: alloc::vec!\[(.+)\],")
    rates = [int(x) for x in m2.group(1).split(",")]
    if len(folds) != 4 or len(rates) != 4:
        raise bc.BindError("the production WHIR schedule no longer has four stages")
    for i, v in enumerate(folds):
        add(f"FOLD_{i}", v, whir, no, text)
    for i, v in enumerate(rates):
        add(f"LOG_INV_RATE_{i}", v, whir, no2, text2)
    no, text, m = in_window(r"ood_samples: (\d+),")
    add("OOD_SAMPLES", int(m.group(1)), whir, no, text)

    # ---- fields (kb31_poseidon2.rs, jagged_pcs.rs) ----
    kb.find_unique(r"^pub type InnerVal = KoalaBear;")
    no, text, _ = kb.find_unique(r"^pub type InnerChallenge = QuinticTrinomialExtensionField<InnerVal>;")
    add("EXT_DEG", 5, kb, no, text,
        note="derived: a quintic trinomial extension has degree 5; the script refuses any other type name")
    const_line("DIGEST_SIZE", kb)
    # the base field's modulus.  The wrap's field type is the external crate `p3_koala_bear::KoalaBear`
    # (not part of the pinned Ziren tree); the pinned tree states the same modulus, in words and as a
    # hex literal, in the C++ header of its field type.  Lean takes the number from there.
    kb.find_unique(r"^use p3_koala_bear::\{KoalaBear, Poseidon2KoalaBear\};")
    pat = (r"^\s*static const uint32_t MOD = (0x[0-9a-fA-F]+); "
           r"// The KoalaBear prime: 2\^31 - 2\^24 \+ 1 = 127 \* 2\^24 \+ 1\s*$")
    no, text, m = kbhpp.find(pat, 0)
    modulus = int(m.group(1), 16)
    if modulus != (1 << 31) - (1 << 24) + 1:
        raise bc.BindError(f"the KoalaBear modulus {modulus} is not 2^31 - 2^24 + 1")
    no2, text2, m2 = kbhpp.find(pat, 1)          # the header states it a second time (the extension-field type)
    if int(m2.group(1), 16) != modulus:
        raise bc.BindError("kb31_t.hpp states two different moduli")
    add("KB31_MODULUS", modulus, kbhpp, no, text,
        note="derived: the pinned tree states the modulus of its KoalaBear type twice in this header "
             "(the second statement is on a later line and is checked to be equal)")
    jagpcs.find_unique(r"^pub type JaggedVal = crate::kb31_poseidon2::InnerVal;")
    jagpcs.find_unique(r"^pub type JaggedChallenge = InnerChallenge;")
    whir.find_unique(r"^type F = JaggedVal;")
    whir.find_unique(r"^type EF = JaggedChallenge;")

    structure = []

    def fingerprint(ident, s, pattern, nth=None):
        if nth is None:
            no, text, _ = s.find_unique(pattern)
        else:
            no, text, _ = s.find(pattern, nth)
        structure.append((ident, f"{s.label.replace('ziren ', '')}:{no}", text))

    fingerprint("field: the wrap's base field type is the external crate's KoalaBear", kb,
                r"^use p3_koala_bear::\{KoalaBear, Poseidon2KoalaBear\};")
    fingerprint("field: the pinned tree states the KoalaBear modulus (C++ header of its field type, first statement)",
                kbhpp, pat, nth=0)
    # random rows and the rank check that makes the column openings uniform
    fingerprint("random rows: the 2*DIM x 2*DIM base matrix must have full rank 2*DIM", shzk,
                r"base_rank\(rows, random_rows\) == 2 \* <EF as BasedVectorSpace<F>>::DIMENSION")
    fingerprint("random rows: matrix rows 0..DIM are the coordinates of eq(zeta, row)", shzk,
                r"let a = eq_lsb_at\(zeta, row\);")
    fingerprint("random rows: matrix rows DIM..2*DIM are the coordinates of the skip weight at z*", shzk,
                r"let b = skip_row_weight::<F, EF>\(z_star, row\);")
    fingerprint("verifier: the rank check is enforced per chip with main columns", zc,
                r"if !crate::shard_level::zk::random_rows_hide::<Val<SC>, EF<SC>>\(zeta, z_star, h\) \{")
    fingerprint("budget: column evaluations count against the random rows", budget,
                r"if evaluations \* EF_DIM <= random_rows \{")
    # zerocheck mask
    fingerprint("zerocheck: the mask challenge rho is nonzero (verifier)", zc,
                r"if rho == EF::<SC>::ZERO \{")
    fingerprint("zerocheck: skip message is scaled by rho * 2^(hi variables)", zc,
                r"let skip_scale = rho \* EF::<SC>::TWO\.exp_u64\(num_vars_hi as u64\);")
    fingerprint("zerocheck: the scaled mask is added to each coefficient of the skip message", zc,
                r"\*c \+= skip_scale \* \*g;")
    # GKR
    fingerprint("GKR layer mask: numerator at h = 0", gkr, r"numerator_0: n0 \+ z \* a0,")
    fingerprint("GKR layer mask: numerator at h = 1", gkr, r"numerator_1: n1 \+ z \* \(a0 \+ a1\),")
    fingerprint("GKR layer mask: denominator at h = 0", gkr, r"denominator_0: d0 \+ z \* b0,")
    fingerprint("GKR layer mask: denominator at h = 1", gkr, r"denominator_1: d1 \+ z \* \(b0 \+ b1\),")
    fingerprint("GKR layer mask: Z = r0 (1 - r0)", gkr, r"let z = point\[0\] \* \(EF::ONE - point\[0\]\);")
    fingerprint("GKR: the mask challenge rho is nonzero (verifier)", gkr, r"if rho == EF::<SC>::ZERO \{")
    fingerprint("GKR: the last-bound challenge is neither 0 nor 1 (Z nonzero), verifier", gkr,
                r"if reduced\[0\] == EF::<SC>::ZERO \|\| reduced\[0\] == EF::<SC>::ONE \{")
    fingerprint("GKR: a zero output denominator is refused (verifier)", gkr,
                r"if denominator\.contains\(&EF::<SC>::ZERO\) \{")
    # jagged
    fingerprint("jagged: the reduction's mask challenge is nonzero (verifier)", jagzk,
                r"if rho == InnerChallenge::ZERO \{")
    # WHIR opening
    fingerprint("WHIR commit: cells, stage masks and seeds are three separate draws (cells)", whir,
                r"let mut cells = random_cells\(&mut rng, region_cells\(lsh\)\);")
    fingerprint("WHIR commit: ... (masks)", whir,
                r"let mut masks = input_mask_cells\(&random_sigma\(&mut rng, w\)\);")
    fingerprint("WHIR commit: ... (seeds, one block per stripe row)", whir,
                r"let mut seeds = random_cells\(&mut rng, polys\.len\(\) \* stage\.seeds \* w\);")
    fingerprint("WHIR commit: a row is encoded as [seeds, data] (seeds are the low coefficients)", whir,
                r"encode_base\(dft\.as_ref\(\), &\[seed, data\], w, stage\.domain_log\)")
    fingerprint("WHIR schedule: the stage budget is asserted wherever a schedule is used", whir,
                r"\"zk opening: the schedule breaks a hiding budget: \{violations:\?\}\"")
    fingerprint("WHIR: stripes are capped", whir,
                r"assert!\(total <= ZK_MAX_STRIPES, \"zk open: more stripes than the batching term is sized for\"\);")
    fingerprint("WHIR: the pad of a stage covers its OOD samples (prover side check)", whir,
                r"stages\.iter\(\)\.enumerate\(\)\.skip\(1\)\.any\(\|\(s, st\)\| st\.pad_cells\(\) < config\.round_parameters\[s - 1\]\.ood_samples\)")
    return full, items, structure


def render(rev, items, structure):
    L = []
    L.append("/-")
    L.append("GENERATED by scripts/bind_wrap_constants.py from the Rust sources of the pinned Ziren fork")
    L.append(f"revision {rev}.  DO NOT EDIT BY HAND:")
    L.append("`scripts/bind_wrap_constants.py --ziren DIR --check` fails if this file differs from what the")
    L.append("sources give.  Every definition cites the file and line it was read from.")
    L.append("-/")
    L.append("")
    L.append("namespace TacitPrivacy.WrapParams")
    L.append("")
    for name, value, cite, text, note in items:
        L.append(f"/-- `{cite}`: `{text}`" + (f"  ({note})" if note else "") + " -/")
        L.append(f"def {name} : Nat := {value}")
        L.append("")
    L.append("/-")
    L.append("STRUCTURE FINGERPRINTS: source lines whose shape the Lean model relies on (comments only).")
    L.append("If one of them moves or changes, `--check` fails: re-read the model against the new code.")
    L.append("")
    for ident, cite, text in structure:
        L.append(f"* {ident}")
        L.append(f"    {cite} [sha256/12: {bc.fp(text)}]")
    L.append("-/")
    L.append("")
    L.append("end TacitPrivacy.WrapParams")
    L.append("")
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="fail if TacitPrivacy/WrapParams.lean differs")
    ap.add_argument("--ziren", default=os.environ.get("ZIREN_DIR"))
    ap.add_argument("--rev", default=ZIREN_REV)
    args = ap.parse_args()
    try:
        rev, items, structure = build(args.ziren, args.rev)
    except bc.BindError as e:
        print(f"bind_wrap_constants: ERROR: {e}", file=sys.stderr)
        return 2
    text = render(rev, items, structure)
    if args.check:
        have = OUT.read_text(encoding="utf-8") if OUT.is_file() else None
        if have != text:
            print("bind_wrap_constants: FAIL: TacitPrivacy/WrapParams.lean differs from the sources "
                  "(run scripts/bind_wrap_constants.py --ziren DIR and re-read the model)", file=sys.stderr)
            return 1
        print(f"bind_wrap_constants: OK ({len(items)} constants, {len(structure)} structure fingerprints)")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"bind_wrap_constants: wrote {OUT.relative_to(PKG)} ({len(items)} constants, "
          f"{len(structure)} structure fingerprints)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
