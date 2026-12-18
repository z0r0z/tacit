#!/usr/bin/env python3
"""Finite conformance test against verbatim, pinned Rust Pool methods.

No cargo dependencies, Rust rewrites, source edits, network, or chain access.
The extracted Rust is temporary. This checks arithmetic models only, not run,
apply, proof verification, SHA-256, the Solidity contract, or compiler correctness.
"""

from __future__ import annotations

import hashlib
import itertools
import json
from pathlib import Path
import random
import re
import shutil
import subprocess
import tempfile

import lock as source_lock

HERE = Path(__file__).resolve().parents[1]
SOURCE = HERE.parents[1] / "block/src/lib.rs"
U64 = 2**64 - 1
SEED = 0x54414349545632
BLOCK_LIB = "contracts/starfish/block/src/lib.rs"
REVIEWED_SHA256 = source_lock.tacit_sha256(BLOCK_LIB)
NAMED_COST_CASES = {
    "funded_20_cost_13_refund_7": (0, 1000000, 500000, 20, 7, 0),
    "funded_exact_cost": (0, 1000000, 500000, 13, 7, 0),
    "funded_below_cost": (0, 1000000, 500000, 12, 7, 0),
    "zero_shares": (0, U64, U64, 0, 0, 0),
    "positive_cost_below_unit_rate": (0, 0, U64, 1, 1, 0),
    "u64_exact_cost": (0, 0, 0, U64, U64, 0),
    "u64_cost_overflow": (0, U64, 0, U64, U64, 0),
    "u128_product_overflow": (0, U64, U64, U64, U64, 0),
    "ceil_numerator_above_u128_cost_fits": (0, U64 - 100000 + 1, U64, 0, U64, 0),
}


def tool(name: str) -> str:
    found = shutil.which(name)
    if found:
        return found
    extra = Path.home() / (".cargo/bin" if name in ("rustc", "cargo") else ".elan/bin") / name
    if extra.is_file():
        return str(extra)
    raise SystemExit(f"{name} not found; install the pinned toolchains first")


def block(text: str, marker: str) -> str:
    """Select a balanced brace block without altering any bytes in it."""
    start = text.index(marker)
    brace = text.index("{", start)
    level = 0
    for at in range(brace, len(text)):
        if text[at] == "{":
            level += 1
        elif text[at] == "}":
            level -= 1
            if level == 0:
                return text[start:at + 1]
    raise ValueError(f"unterminated block: {marker}")


def rust_source(text: str) -> str:
    constants = []
    for name in ("ASSETS", "EXIT_FEE_BPS", "MIN_FEE", "VIRTUAL"):
        match = re.search(rf"pub const {name}\b[^\n]+;", text)
        if match is None:
            raise ValueError(f"source constant missing: {name}")
        constants.append(match.group())
    exact = constants + [block(text, "pub struct Pool {"),
                         block(text, "impl Pool {"),
                         block(text, "fn exit_fee(")]
    driver = r'''
use std::io::{self, BufRead};
fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let n: Vec<u128> = line.split_whitespace().map(|s| s.parse().unwrap()).collect();
        assert_eq!(n.len(), 6);
        assert!(n[0] < 4 && n[1..5].iter().all(|x| *x <= u64::MAX as u128));
        let asset = n[0] as usize;
        let p = Pool { pool: n[1] as u64, shares: n[2] as u64 };
        let paid = n[3] as u64;
        let shares = n[4] as u64;
        let tip = p.tip(asset, shares, n[5]).map(|x| x.to_string()).unwrap_or("none".into());
        let cost = p.cost(asset, shares).map(|x| x.to_string()).unwrap_or("none".into());
        println!("{} {} {} {} {} {} {}", p.covers(asset, paid, shares) as u8,
            p.pays(asset, paid, shares) as u8, p.bought(asset, paid),
            p.paid_out(asset, shares), tip, p.least_fee(asset), cost);
    }
}
'''
    return "\n\n".join(exact) + driver


def corpus() -> list[tuple[int, ...]]:
    edges = [0, 1, 999, 1000, 65535, 65536, U64 - 1, U64]
    cases = list(NAMED_COST_CASES.values())
    for asset in range(4):
        fee = [1000, 1000000, 2000000, 1000][asset]
        for pool, supply, paid, shares in itertools.product(edges, repeat=4):
            cases.append((asset, pool, supply, paid, shares, fee))
    rng = random.Random(SEED)
    for _ in range(6000):
        asset = rng.randrange(4)
        minimum = rng.choice([0, 1, [1000, 1000000, 2000000, 1000][asset],
                              U64, 2**128 - 1])
        cases.append((asset, *(rng.getrandbits(64) for _ in range(4)), minimum))
    return cases


def run() -> None:
    text = SOURCE.read_text()
    if hashlib.sha256(text.encode()).hexdigest() != REVIEWED_SHA256:
        raise SystemExit("block source differs from the source lock; review the pricing projection, then run scripts/repin.py")
    model = rust_source(text)
    cases = corpus()
    wire = "".join(" ".join(map(str, c)) + "\n" for c in cases)
    rustc, lake = tool("rustc"), tool("lake")
    subprocess.run([lake, "build", "Tacit.Conformance"], cwd=HERE, check=True)
    with tempfile.TemporaryDirectory(prefix="tacit-lean-pricing-") as temp:
        src, binary = Path(temp) / "reference.rs", Path(temp) / "reference"
        src.write_text(model)
        subprocess.run([rustc, "--edition=2021", "-O", "-C", "overflow-checks=yes",
                        str(src), "-o", str(binary)], check=True)
        rust = subprocess.run([str(binary)], input=wire, text=True,
                              capture_output=True, check=True).stdout.splitlines()
        lean = subprocess.run([lake, "env", "lean", "--run", "scripts/PricingVectors.lean"],
                              cwd=HERE, input=wire, text=True,
                              capture_output=True, check=True).stdout.splitlines()
    if len(rust) != len(cases) or len(lean) != len(cases):
        raise AssertionError(f"wrong result count: Rust={len(rust)}, Lean={len(lean)}, cases={len(cases)}")
    for index, (r, l) in enumerate(zip(rust, lean)):
        if r != l:
            raise AssertionError(f"mismatch at case {index}: {cases[index]}, Rust={r}, Lean={l}")
    result = {
        "source_commit": source_lock.current_tacit(),
        "source": BLOCK_LIB,
        "source_sha256": hashlib.sha256(text.encode()).hexdigest(),
        "extracted_harness_sha256": hashlib.sha256(model.encode()).hexdigest(),
        "rustc": subprocess.check_output([rustc, "--version"], text=True).strip(),
        "cases": len(cases), "comparisons_per_case": 7,
        "comparisons": 7 * len(cases), "mismatches": 0,
        "seed": SEED,
        "scope": ["covers", "pays", "bought", "paid_out", "tip", "least_fee", "cost"],
        "named_cost_cases": {name: {"input": case, "output": rust[i]}
                             for i, (name, case) in enumerate(NAMED_COST_CASES.items())},
        "limitations": "finite differential test; not proof of Rust/Lean refinement or full apply/run",
    }
    (HERE / "validation/pricing-differential.json").write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    run()
