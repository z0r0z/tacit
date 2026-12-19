#!/usr/bin/env python3
"""Bind the numeric parameters of the Starfish spend proof to the Lean package.

What it does
  * reads the Rust sources of the spend proof (and, for the parts that live in the pinned Plonky3
    checkout, that checkout), extracts every number the Lean statements use, and writes them with
    file:line citations to `TacitPrivacy/Params.lean`;
  * also records "structure fingerprints": the exact source lines whose *shape* the Lean model
    relies on (how masks are interleaved, how the hiding budget is computed, how the quotient masks
    are balanced, ...).  If one of those lines moves or changes, `--check` fails, which is the signal
    that the model must be re-read against the new code;
  * `--check` regenerates the file in memory and fails (exit 1) if it differs from the one on disk.

Usage
  scripts/bind_constants.py              write TacitPrivacy/Params.lean
  scripts/bind_constants.py --check      fail if the file on disk differs from the sources
Options
  --repo DIR       repository root (default: derived from this script's location)
  --plonky3 DIR    checkout of the pinned Plonky3 revision (default: $PLONKY3_DIR, else the cargo git
                   checkout of that revision under $CARGO_HOME or ~/.cargo)

No network access.  Only the standard library.
"""
import argparse
import ast
import glob
import hashlib
import os
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
PKG = HERE.parent
DEFAULT_REPO = PKG.parents[3]
OUT = PKG / "TacitPrivacy" / "Params.lean"
P3_REV = "0d803737b681774186cd283b1fd2d8e493655c82"

SPEND_LIB = "contracts/starfish/spend/src/lib.rs"
SPEND_SHAPE = "contracts/starfish/spend/src/shape.rs"
SPEND_TOML = "contracts/starfish/spend/Cargo.toml"
VENDOR_PROVER = "contracts/starfish/vendor/p3-uni-stark/src/prover.rs"


class BindError(Exception):
    pass


class Source:
    """One source file, with line-numbered regexp search."""

    def __init__(self, label, path):
        self.label = label
        self.path = pathlib.Path(path)
        if not self.path.is_file():
            raise BindError(f"missing source file {label} ({path})")
        self.lines = self.path.read_text(encoding="utf-8").splitlines()
        # unit tests are not part of what runs: search only the code above the test module
        for i, l in enumerate(self.lines):
            if l.strip() == "#[cfg(test)]" and i + 1 < len(self.lines) and self.lines[i + 1].startswith("mod tests"):
                self.lines = self.lines[:i]
                break

    def find(self, pattern, nth=0):
        rx = re.compile(pattern)
        hits = [(i + 1, l) for i, l in enumerate(self.lines) if rx.search(l)]
        if len(hits) <= nth:
            raise BindError(f"{self.label}: no line matches /{pattern}/")
        no, text = hits[nth]
        return no, text.strip(), rx.search(text)

    def find_unique(self, pattern):
        rx = re.compile(pattern)
        hits = [(i + 1, l) for i, l in enumerate(self.lines) if rx.search(l)]
        if len(hits) != 1:
            raise BindError(f"{self.label}: /{pattern}/ matches {len(hits)} lines, expected exactly 1")
        no, text = hits[0]
        return no, text.strip(), rx.search(text)


def evaluate(expr, env):
    """Evaluate a small integer expression (names, + - * << parentheses) against `env`."""
    expr = expr.strip().rstrip(";").strip()
    expr = re.sub(r"SIZING\.log_num_quotient_chunks", "SIZING_LOG_NUM_QUOTIENT_CHUNKS", expr)
    expr = re.sub(r"(?<=\d)_(?=\d)", "", expr)
    tree = ast.parse(expr, mode="eval")

    def go(n):
        if isinstance(n, ast.Expression):
            return go(n.body)
        if isinstance(n, ast.Constant) and isinstance(n.value, int):
            return n.value
        if isinstance(n, ast.Name):
            if n.id not in env:
                raise BindError(f"unknown name {n.id} in expression {expr!r}")
            return env[n.id]
        if isinstance(n, ast.BinOp):
            a, b = go(n.left), go(n.right)
            if isinstance(n.op, ast.Add):
                return a + b
            if isinstance(n.op, ast.Sub):
                return a - b
            if isinstance(n.op, ast.Mult):
                return a * b
            if isinstance(n.op, ast.LShift):
                return a << b
            if isinstance(n.op, ast.FloorDiv):
                return a // b
        raise BindError(f"unsupported expression {expr!r}")

    return go(tree)


def fp(text):
    return hashlib.sha256(" ".join(text.split()).encode()).hexdigest()[:12]


def find_plonky3(arg):
    cands = []
    if arg:
        cands.append(arg)
    if os.environ.get("PLONKY3_DIR"):
        cands.append(os.environ["PLONKY3_DIR"])
    cargo_home = os.environ.get("CARGO_HOME") or os.path.expanduser("~/.cargo")
    cands += sorted(glob.glob(os.path.join(cargo_home, "git", "checkouts", "plonky3-*", P3_REV[:7] + "*")))
    for c in cands:
        d = pathlib.Path(c)
        if (d / "fri" / "src" / "hiding_pcs.rs").is_file():
            return d
    return None


def check_plonky3_rev(d):
    """The checkout must be the pinned revision (read from its git metadata, else from its directory name)."""
    try:
        head = subprocess.run(["git", "-C", str(d), "rev-parse", "HEAD"], capture_output=True, text=True, timeout=20)
        if head.returncode == 0 and head.stdout.strip():
            if head.stdout.strip() != P3_REV:
                raise BindError(f"Plonky3 checkout is at {head.stdout.strip()}, expected {P3_REV}")
            return
    except (OSError, subprocess.SubprocessError):
        pass
    if not d.name.startswith(P3_REV[:7]):
        raise BindError(f"cannot confirm the Plonky3 checkout {d} is revision {P3_REV}")


def build(repo, plonky3_arg):
    repo = pathlib.Path(repo)
    lib = Source(SPEND_LIB, repo / SPEND_LIB)
    shape = Source(SPEND_SHAPE, repo / SPEND_SHAPE)
    toml = Source(SPEND_TOML, repo / SPEND_TOML)
    prover = Source(VENDOR_PROVER, repo / VENDOR_PROVER)
    p3 = find_plonky3(plonky3_arg)
    if p3 is None:
        raise BindError(
            "pinned Plonky3 checkout not found: pass --plonky3 DIR or set PLONKY3_DIR "
            f"(revision {P3_REV})"
        )
    check_plonky3_rev(p3)
    hiding = Source("plonky3 fri/src/hiding_pcs.rs", p3 / "fri/src/hiding_pcs.rs")
    cols = Source("plonky3 poseidon2-air/src/columns.rs", p3 / "poseidon2-air/src/columns.rs")
    kb2 = Source("plonky3 koala-bear/src/poseidon2.rs", p3 / "koala-bear/src/poseidon2.rs")
    kbf = Source("plonky3 koala-bear/src/koala_bear.rs", p3 / "koala-bear/src/koala_bear.rs")

    # the spend crate pins the same revision we read
    pins = [l for l in toml.lines if "Plonky3" in l and "rev" in l]
    if not pins or any(P3_REV not in l for l in pins):
        raise BindError(f"{SPEND_TOML}: every Plonky3 dependency must pin rev {P3_REV}")

    env = {}
    items = []  # (name, value, cite, text)

    def add(name, value, src, no, text, rel=None, note=None):
        env[name] = value
        items.append((name, value, f"{rel or src.label}:{no}", text, note))

    def const_line(name, src, kind="usize"):
        no, text, m = src.find_unique(rf"^\s*(?:pub\s+)?const {name}: {kind} = (.+);\s*(?://.*)?$")
        val = evaluate(m.group(1), env)
        add(name, val, src, no, text)
        return val

    # ---- spend proof configuration (lib.rs) ----
    for n in ["DEPTH", "ROWS", "LOG_ROWS", "PREP_WIDTH", "NUM_PUBLIC", "LOG_BLOWUP", "NUM_QUERIES",
              "QUERY_POW_BITS", "MAX_LOG_ARITY", "LOG_FINAL_POLY_LEN", "RANDOM_CODEWORDS"]:
        const_line(n, lib)
    if env["ROWS"] != 1 << env["LOG_ROWS"]:
        raise BindError("ROWS != 2^LOG_ROWS")
    no, text, m = lib.find_unique(r"pub const SIZING: QuotientSizing = QuotientSizing \{ base_degree_bits: (\w+), log_num_quotient_chunks: (\d+) \}")
    if m.group(1) != "LOG_ROWS":
        raise BindError("SIZING.base_degree_bits is not LOG_ROWS")
    add("SIZING_LOG_NUM_QUOTIENT_CHUNKS", int(m.group(2)), lib, no, text)
    if not any("QuinticTrinomialExtensionField" in l for l in lib.lines):
        raise BindError("the challenge field is no longer the quintic extension")

    # ---- the base field: KoalaBear, its prime (plonky3 koala-bear/src/koala_bear.rs) ----
    lib.find_unique(r"^pub type F = KoalaBear;")          # the spend's base field is the KoalaBear type
    kbf.find_unique(r"^pub type KoalaBear = MontyField31<KoalaBearParameters>;")
    no, text, m = kbf.find_unique(r"^\s*const PRIME: u32 = (0x[0-9a-fA-F]+);\s*$")
    prime = int(m.group(1), 16)
    if prime != (1 << 31) - (1 << 24) + 1:
        raise BindError(f"the KoalaBear prime {prime} is not 2^31 - 2^24 + 1")
    # the doc comment above the constant says the same thing in words
    kbf.find_unique(r"^\s*/// The KoalaBear prime: 2\^31 - 2\^24 \+ 1\s*$")
    add("KOALABEAR_PRIME", prime, kbf, no, text,
        note="the characteristic of the spend proof's base field `F = KoalaBear` (see the fingerprints below); a hex literal in the source")

    # ---- Poseidon2 AIR width (lib.rs + Plonky3), hence MAIN_WIDTH ----
    no, text, m = kb2.find_unique(r"pub const KOALABEAR_POSEIDON2_HALF_FULL_ROUNDS: usize = (\d+);")
    add("P2_HALF_FULL_ROUNDS", int(m.group(1)), kb2, no, text)
    no, text, m = kb2.find_unique(r"pub const KOALABEAR_POSEIDON2_PARTIAL_ROUNDS_16: usize = (\d+);")
    add("P2_PARTIAL_ROUNDS", int(m.group(1)), kb2, no, text)
    no, text, m = lib.find_unique(r"^const SBOX_REGISTERS: usize = (\d+);")
    add("P2_SBOX_REGISTERS", int(m.group(1)), lib, no, text)
    no, text, m = lib.find_unique(r"^const P2_COLS: usize = num_cols::<16, SBOX_DEGREE, SBOX_REGISTERS, HALF_FULL_ROUNDS, PARTIAL_ROUNDS>\(\);")
    # the layout of the Poseidon2 AIR's columns (Plonky3 columns.rs), asserted line by line
    for pat in [r"pub inputs: \[T; WIDTH\],",
                r"pub beginning_full_rounds: \[FullRound<T, WIDTH, SBOX_DEGREE, SBOX_REGISTERS>; HALF_FULL_ROUNDS\],",
                r"pub partial_rounds: \[PartialRound<T, SBOX_DEGREE, SBOX_REGISTERS>; PARTIAL_ROUNDS\],",
                r"pub ending_full_rounds: \[FullRound<T, WIDTH, SBOX_DEGREE, SBOX_REGISTERS>; HALF_FULL_ROUNDS\],",
                r"pub sbox: \[SBox<T, SBOX_DEGREE, SBOX_REGISTERS>; WIDTH\],",
                r"pub post: \[T; WIDTH\],",
                r"pub sbox: SBox<T, SBOX_DEGREE, SBOX_REGISTERS>,",
                r"pub post_sbox: T,",
                r"pub struct SBox<T, const DEGREE: u64, const REGISTERS: usize>\(pub \[T; REGISTERS\]\);"]:
        cols.find_unique(pat)
    width, reg, half, part = 16, env["P2_SBOX_REGISTERS"], env["P2_HALF_FULL_ROUNDS"], env["P2_PARTIAL_ROUNDS"]
    p2_cols = width + half * (width * reg + width) + part * (reg + 1) + half * (width * reg + width)
    add("P2_COLS", p2_cols, lib, no, text,
        note="derived: WIDTH + HALF*(WIDTH*REG + WIDTH) + PARTIAL*(REG + 1) + HALF*(WIDTH*REG + WIDTH) with WIDTH = 16, "
             "the layout of `Poseidon2Cols` (plonky3 poseidon2-air/src/columns.rs)")
    for n in ["C_BIT", "C_SEC", "C_LIVE", "C_OLIVE", "C_PLO", "C_PHI", "C_VB", "C_ACC", "C_CB"]:
        const_line(n, lib)
    const_line("MAIN_WIDTH", lib)

    # ---- proof shape (shape.rs) ----
    const_line("EXT", shape)
    if env["RANDOM_CODEWORDS"] != env["EXT"]:
        raise BindError("RANDOM_CODEWORDS must equal EXT (5 is both)")
    const_line("DEGREE_BITS", shape)
    const_line("QUOTIENT_CHUNKS", shape)
    const_line("LOG_LDE", shape)
    const_line("SALT", shape)
    no, text, m = shape.find_unique(r"pub const LOG_ARITIES: \[usize; 3\] = \[(.+)\];")
    arities = [evaluate(x, env) for x in m.group(1).split(",")]
    for i, a in enumerate(arities):
        add(f"LOG_ARITY_{i}", a, shape, no, text)
    no, text, m = shape.find_unique(r"pub const ROUND_HEIGHTS: \[usize; 3\] = \[(.+)\];")
    heights = [evaluate(x, env) for x in m.group(1).split(",")]
    for i, a in enumerate(heights):
        add(f"ROUND_HEIGHT_{i}", a, shape, no, text)
    const_line("FINAL_POLY_LEN", shape)
    shape.find_unique(r"The opening rounds in the order the verifier opens them: the randomizer, the trace, the quotient's chunks and the fixed columns\.")
    names = ["RAND", "TRACE", "QUOT", "FIXED"]
    rx = re.compile(r"Round \{ matrices: (.+?), width: (.+?), points: (.+?), random: (.+?) \},?")
    start, _, _ = shape.find_unique(r"pub const ROUNDS: \[Round; 4\] = \[")
    for k, name in enumerate(names):
        line = shape.lines[start + k]
        m = rx.search(line)
        if not m:
            raise BindError(f"{SPEND_SHAPE}: ROUNDS row {k} not parsed")
        for field, g in zip(["MATRICES", "WIDTH", "POINTS", "RANDOM"], m.groups()):
            add(f"ROUND_{name}_{field}", evaluate(g, env), shape, start + k + 1, line.strip())

    # ---- how the hiding PCS uses them (Plonky3, structure fingerprints) ----
    no, text, _ = hiding.find_unique(r"\.checked_mul\(2\)$")
    add("BUDGET_FACTOR", 2, hiding, no, text,
        note="derived: `hiding_budget(ext, points) = (ext * max(points, 1) + num_queries) * BUDGET_FACTOR` "
             "(plonky3 fri/src/hiding_pcs.rs:167-172)")
    # the whole budget formula, line by line
    hiding.find_unique(r"fn hiding_budget\(&self, extension_degree: usize, num_points: usize\) -> Option<usize> \{")
    hiding.find_unique(r"^\s*\.checked_mul\(num_points\.max\(1\)\)\?$")
    hiding.find_unique(r"^\s*\.checked_add\(self\.inner\.fri\.num_queries\)\?$")
    no, text, _ = hiding.find_unique(r"^\s*if required > mask_height \{")
    hiding.find_unique(r"if self\.num_random_codewords < extension_degree \{")
    # mask height of a committed LDE: (height >> log_blowup) / 2
    hiding.find_unique(r"fn lde_mask_height\(&self, height: usize\) -> usize \{")
    hiding.find_unique(r"\.checked_shr\(u32::try_from\(self\.inner\.fri\.log_blowup\)\.unwrap_or\(u32::MAX\)\)")
    no, text, _ = hiding.find_unique(r"^\s*/ 2$")
    lde_height = 1 << env["LOG_LDE"]
    mask_height = (lde_height >> env["LOG_BLOWUP"]) // 2
    add("MASK_HEIGHT", mask_height, hiding, no, text,
        note="derived: `lde_mask_height(2^LOG_LDE) = ((2^LOG_LDE) >> LOG_BLOWUP) / 2` (plonky3 fri/src/hiding_pcs.rs:200-205)")
    if mask_height != env["ROWS"]:
        raise BindError(f"mask height {mask_height} != ROWS {env['ROWS']}")

    structure = []  # (id, cite, text) fingerprints of lines the model relies on
    def fingerprint(ident, src, pattern, rel=None, nth=None):
        if nth is None:
            no, text, _ = src.find_unique(pattern)
        else:
            no, text, _ = src.find(pattern, nth)
        structure.append((ident, f"{rel or src.label}:{no}", text))

    fingerprint("commit: real rows interleaved with random rows", hiding,
                r"\.with_random_cols\(mat_width \+ 2 \* self\.num_random_codewords, &mut rng\);")
    fingerprint("commit: reshaped to width + random codewords", hiding,
                r"random_evaluation\.width = mat_width \+ self\.num_random_codewords;")
    fingerprint("commit: budget checked against the trace height (1st occurrence)", hiding,
                r"self\.check_hiding_budget\(mat\.height\(\), Challenge::DIMENSION, 1\)\?;", nth=0)
    fingerprint("quotient chunks: budget checked against the chunk height (3rd occurrence)", hiding,
                r"self\.check_hiding_budget\(mat\.height\(\), Challenge::DIMENSION, 1\)\?;", nth=2)
    fingerprint("open: budget checked per matrix with its point count", hiding,
                r"self\.lde_mask_height\(matrix\.height\(\)\),")
    fingerprint("open: a hiding commitment is opened once", hiding,
                r"private hiding commitment was already opened; recommit with fresh masks")
    fingerprint("verifier: budget re-checked per matrix", hiding,
                r"\.hiding_budget\(Challenge::DIMENSION, mat\.points\.len\(\)\)")
    fingerprint("quotient: last chunk balances the others (coefficients)", hiding,
                r"\.map\(\|i\| cis\[i\] \* last_chunk_ci_inv\)")
    fingerprint("quotient: last chunk mask starts at zero", hiding,
                r"\.chain\(core::iter::repeat_n\(Val::ZERO, h \* w\)\)")
    fingerprint("quotient: last chunk mask balances", hiding,
                r"all_random_values\[last_chunk \* h \* w \+ k\] -= t;")
    fingerprint("quotient: masks drawn uniformly for the other chunks", hiding,
                r"\.map\(\|_\| rng\.random\(\)\)")
    fingerprint("quotient: chunk mask is v_H * r", hiding,
                r"lde_coeffs\[\(h \+ i\) \* w \+ j\] \+= p \* mul_coeff;")
    fingerprint("randomizer: uniform matrix of the trace extension height", hiding,
                r"self\.num_random_codewords \+ Challenge::DIMENSION,")
    fingerprint("randomizer: uniform draw", hiding, r"let m = DenseMatrix::rand\(")
    fingerprint("prover: quotient chunks doubled when blinding is on", prover,
                r"let num_quotient_chunks = 1 << \(log_num_quotient_chunks \+ config\.is_zk\(\)\);")
    fingerprint("prover: trace domain doubled when blinding is on", prover,
                r"let ext_trace_domain = pcs\.natural_domain_for_degree\(degree \* \(config\.is_zk\(\) \+ 1\)\);")
    fingerprint("prover: batch gets (R(X) - R(z)) / (X - z)", prover,
                r"Then the method will add `\(R\(X\) - R\(z\)\) / \(X - z\)`")
    fingerprint("prover: upstream's own note says the randomizer hides only statistically", prover,
                r"TODO: This approach is only statistically zk")
    fingerprint("spend prove(): blinding and salts seeded from the operating system", lib,
                r"let os = \|\| StdRng::from_rng\(&mut rand::rng\(\)\);")
    fingerprint("spend prove(): both random sources (salts, masks) use it", lib,
                r"let config = config\(os\(\), os\(\)\);")
    fingerprint("spend config(): the hiding commitment is built with RANDOM_CODEWORDS", lib,
                r"let pcs = Pcs::new\(Dft::default\(\), val_mmcs, fri, RANDOM_CODEWORDS, pcs_rng\);")
    fingerprint("spend: the base field F is KoalaBear", lib, r"^pub type F = KoalaBear;")
    fingerprint("plonky3: KoalaBear is the Montgomery 31-bit field of KoalaBearParameters", kbf,
                r"^pub type KoalaBear = MontyField31<KoalaBearParameters>;")
    fingerprint("spend config(): salted Merkle tree, 4 salt elements per leaf", lib,
                r"type ValMmcs = MerkleTreeHidingMmcs<F, u8, Sha256Fields, Sha256Node, StdRng, 2, 32, 4>;")
    return items, structure


def render(items, structure):
    L = []
    L.append("/-")
    L.append("GENERATED by scripts/bind_constants.py from the Rust sources.  DO NOT EDIT BY HAND:")
    L.append("`scripts/bind_constants.py --check` fails if this file differs from what the sources give.")
    L.append("Every definition cites the source line it was read from (spend files: this repository;")
    L.append(f"`plonky3 ...`: the pinned Plonky3 revision {P3_REV}).")
    L.append("-/")
    L.append("")
    L.append("namespace TacitPrivacy.Params")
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
        L.append(f"    {cite} [sha256/12: {fp(text)}]")
    L.append("-/")
    L.append("")
    L.append("end TacitPrivacy.Params")
    L.append("")
    return "\n".join(L)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--check", action="store_true", help="fail if TacitPrivacy/Params.lean differs from the sources")
    ap.add_argument("--repo", default=str(DEFAULT_REPO))
    ap.add_argument("--plonky3", default=None)
    args = ap.parse_args()
    try:
        items, structure = build(args.repo, args.plonky3)
    except BindError as e:
        print(f"bind_constants: ERROR: {e}", file=sys.stderr)
        return 2
    text = render(items, structure)
    if args.check:
        have = OUT.read_text(encoding="utf-8") if OUT.is_file() else None
        if have != text:
            print("bind_constants: FAIL: TacitPrivacy/Params.lean differs from the sources "
                  "(run scripts/bind_constants.py and re-read the model)", file=sys.stderr)
            return 1
        print(f"bind_constants: OK ({len(items)} constants, {len(structure)} structure fingerprints)")
        return 0
    OUT.write_text(text, encoding="utf-8")
    print(f"bind_constants: wrote {OUT.relative_to(PKG)} ({len(items)} constants, {len(structure)} structure fingerprints)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
