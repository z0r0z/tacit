#!/usr/bin/env python3
"""Compare Lean arithmetic with the pinned Rust S1 constraint transcription.

Run after lake build. This is a finite regression test, not extraction,
not a proof of SpendAir::eval, and not a cryptographic test.
"""
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile


ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parent / "s1" / "balance.rs"


def command(name, fallback):
    found = shutil.which(name)
    if found:
        return found
    path = Path.home() / fallback
    if path.is_file():
        return str(path)
    raise SystemExit(f"{name} not found")


def run():
    # Each bit-boundary is exercised in each of the seven u64 positions.
    maximum = 2**64 - 1
    edges = [0, 1, 65535, 65536, 65537, 2**32-1, 2**32,
             2**48-1, 2**48, maximum-1, maximum]
    rows = []
    for value in edges:
        for slot in range(7):
            for mask in [0, 511, 219]:  # all -3, all +4, all zero carries
                row = [0] * 8
                row[slot], row[7] = value, mask
                rows.append(row)
    # Every encoding of the nine carry bits on zero, saturated, and balanced values.
    for mask in range(512):
        rows += [[0]*7 + [mask], [maximum]*7 + [mask],
                 [maximum, maximum, maximum, maximum, 0, 0, 0, mask]]
    rng = random.Random(0x5441434954)
    for _ in range(1000):
        rows.append([rng.getrandbits(64) for _ in range(7)] + [rng.randrange(512)])
    # Valid balanced assignments include nonzero deposit/exit/fee and limb carries.
    # The partition is done over Python integers, independently of either evaluator.
    for _ in range(1000):
        i0, i1, dep = (rng.getrandbits(62) for _ in range(3))
        total = i0 + i1 + dep
        cuts = [0] + sorted(rng.randrange(total + 1) for _ in range(3)) + [total]
        o0, o1, ex, fee = (cuts[i + 1] - cuts[i] for i in range(4))
        values = [i0, i1, o0, o1, dep, ex, fee]
        previous = mask = 0
        for limb in range(3):
            cell = [(v >> (16 * limb)) & 65535 for v in values]
            delta = cell[0] + cell[1] - cell[2] - cell[3] + cell[4] - cell[5] - cell[6]
            current = (delta + previous) // 65536
            assert -3 <= current <= 4
            mask |= (current + 3) << (3 * limb)
            previous = current
        rows.append(values + [mask])
    payload = "".join(",".join(map(str, row)) + "\n" for row in rows)
    rustc = command("rustc", ".cargo/bin/rustc")
    lake = command("lake", ".elan/bin/lake")
    with tempfile.TemporaryDirectory(prefix="tacit-spend-") as tmp:
        tmp = Path(tmp)
        corpus = tmp / "vectors.csv"
        corpus.write_text(payload)
        binary = tmp / "spend_vectors"
        subprocess.run([rustc, "--edition=2021", str(ROOT / "scripts/spend_vectors.rs"),
                        "-o", str(binary)], check=True)
        rust = subprocess.run([str(binary), str(corpus)], text=True, capture_output=True, check=True).stdout
        lean = subprocess.run([lake, "env", "lean", "--run", "scripts/spend_vectors.lean", str(corpus)],
                              cwd=ROOT, text=True, capture_output=True, check=True).stdout
        if rust != lean:
            a, b = rust.splitlines(), lean.splitlines()
            for i, (left, right) in enumerate(zip(a, b)):
                if left != right:
                    raise SystemExit(f"mismatch at vector {i}: {rows[i]}\nRust: {left}\nLean: {right}")
            raise SystemExit("differential output length mismatch")
        lines = rust.splitlines()
        assert len(lines) == len(rows)
        # Independently check the semantic implication on all sampled assignments.
        accepted = 0
        for row, output in zip(rows, lines):
            cells = list(map(int, output.split(',')))
            if cells[31:35] == [0, 0, 0, 0]:
                accepted += 1
                assert cells[35] == 1, (row, cells)
        report = {
            "status": "pass", "vectors": len(rows), "zero_residue_vectors": accepted,
            "mismatches": 0,
            "compared": "28 value limbs, 3 canonical carries, 4 field residues, 1 integer-balance predicate",
            "source": "contracts/starfish/fv/s1/balance.rs",
            "source_sha256": hashlib.sha256(SOURCE.read_bytes()).hexdigest(),
            "corpus_sha256": hashlib.sha256(payload.encode()).hexdigest(),
            "output_sha256": hashlib.sha256(rust.encode()).hexdigest(),
            "scope": "Rust S1 transcription vs Lean model; not SpendAir::eval equivalence",
        }
        (ROOT / "validation/spend-differential.json").write_text(json.dumps(report, indent=2) + "\n")
        print(json.dumps(report, indent=2))


if __name__ == "__main__":
    run()
