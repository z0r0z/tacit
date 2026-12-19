#!/usr/bin/env python3
"""Check symbolic-map.json against the harnesses, the Lean theorems and the compile reports.

symbolic-map.json lists every check_* specification of the harnesses under symbolic/ with the Lean
statements that state the same property, or says why none does. The harnesses are compiled against
the pinned sources by scripts/settlement_specs.py and scripts/compile_solvency.py. This is not a
symbolic runner and no symbolic execution result is carried, so none is claimed. Writes
validation/symbolic-evidence.json.

    python3 scripts/symbolic_results.py [--lean-root DIR] [--write]

--lean-root reads the theorem names from another checkout of this package (default: this one).
--write regenerates the specification table of SYMBOLIC.md from the map.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

from audit_axioms import declarations
import lock as source_lock

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
MAP = ROOT / "symbolic-map.json"
DOC = ROOT / "SYMBOLIC.md"
START, END = "<!-- SPECIFICATIONS_START -->", "<!-- SPECIFICATIONS_END -->"
EVIDENCE = ROOT / "validation/symbolic-evidence.json"
SETTLEMENT_REPORT = ROOT / "validation/settlement-specs.json"
SOLVENCY_REPORT = ROOT / "validation/solvency-solc.json"
SETTLEMENT_HARNESS = "symbolic/SettlementHalmos.t.sol"
SOLVENCY_HARNESS = "symbolic/BlocksSolvency.t.sol"
BLOCKS = "contracts/starfish/src/TacitBlocksV2.sol"
KEYS = {"contract", "spec", "harness", "lean_statements", "specified_property", "discharge_limit",
        "no_lean_counterpart", "related_lean_statements"}
LEAN_NAME = re.compile(r"\bTacit(?:\.[A-Za-z_][A-Za-z0-9_']*){2,}")


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def contract_body(text: str, name: str) -> str:
    start = re.search(r"^contract\s+" + re.escape(name) + r"\b", text, re.M)
    assert start, f"contract {name} is not declared"
    following = re.search(r"^contract\s", text[start.end():], re.M)
    return text[start.start():start.end() + following.start()] if following else text[start.start():]


def lean_names(text: str) -> set[str]:
    return set(LEAN_NAME.findall(text))


def comment_above(text: str, function: str) -> str:
    """The unbroken block of comment lines directly above `function name(`."""
    lines = text.split("\n")
    at = next(i for i, line in enumerate(lines) if re.match(r"\s*function\s+" + re.escape(function) + r"\s*\(", line))
    block = []
    while at > 0 and lines[at - 1].lstrip().startswith("//"):
        at -= 1
        block.append(lines[at])
    return "\n".join(reversed(block))


def table(specs: list[dict]) -> str:
    rows = ["", "| Specification | Checked property | Lean statements | Limit |", "|---|---|---|---|"]
    for spec in specs:
        lean = "<br>".join(f"`{name}`" for name in spec["lean_statements"]) or "none"
        rows.append(f"| `{spec['spec']}` | {spec['specified_property']} | {lean} | {spec['discharge_limit']} |")
    for spec in specs:
        if "no_lean_counterpart" in spec:
            related = ", ".join(f"`{name}`" for name in spec.get("related_lean_statements", [])) or "none"
            rows += ["", f"`{spec['spec']}` has no Lean counterpart: {spec['no_lean_counterpart']} "
                         f"Related statements, which state only part of it: {related}."]
    return "\n".join(rows) + "\n\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--lean-root", type=Path, default=ROOT)
    ap.add_argument("--write", action="store_true", help="regenerate the specification table of SYMBOLIC.md")
    args = ap.parse_args()
    theorems = {item["name"] for item in declarations(args.lean_root.resolve())}
    mapping = json.loads(MAP.read_text())
    specs = mapping["specifications"]
    assert specs and len(specs) == mapping["specification_count"], "specification_count does not match the list"
    assert len({s["spec"] for s in specs}) == len(specs), "a specification is listed twice"

    harnesses = {}
    found = {}
    for file in sorted({s["harness"] for s in specs}):
        harnesses[file] = (ROOT / file).read_text()
        found[file] = set(re.findall(r"function\s+(check_\w+)\s*\(", harnesses[file]))
        assert found[file] == {s["spec"] for s in specs if s["harness"] == file}, \
            f"{file}: the map and the harness list different check_* functions"
    assert set(found) == {SETTLEMENT_HARNESS, SOLVENCY_HARNESS}, sorted(found)

    for spec in specs:
        name = spec["spec"]
        assert set(spec) <= KEYS and {"contract", "spec", "harness", "lean_statements", "specified_property",
                                      "discharge_limit"} <= set(spec), f"{name}: unexpected or missing fields"
        assert re.search(r"\bfunction\s+" + re.escape(name) + r"\b", contract_body(harnesses[spec["harness"]], spec["contract"])), \
            f"{name} is not a function of {spec['contract']}"
        assert len(set(spec["lean_statements"])) == len(spec["lean_statements"]), name
        assert set(spec["lean_statements"]) <= theorems, \
            f"{name}: not Lean theorems: {sorted(set(spec['lean_statements']) - theorems)}"
        # Every specification either maps to Lean statements or says, with a reason, that none states it.
        # Statements that only partly relate are listed apart, never as the mapping itself.
        reason = spec.get("no_lean_counterpart")
        assert bool(spec["lean_statements"]) != (reason is not None), \
            f"{name}: needs Lean statements XOR an explicit no_lean_counterpart reason"
        if reason is not None:
            assert isinstance(reason, str) and len(reason) >= 80, name
        related = spec.get("related_lean_statements", [])
        assert set(related) <= theorems, f"{name}: not Lean theorems: {sorted(set(related) - theorems)}"
        assert not related or reason is not None, f"{name}: related statements only belong with a no-counterpart entry"
        for field in ("specified_property", "discharge_limit", "no_lean_counterpart"):
            assert lean_names(spec.get(field, "")) <= theorems, f"{name}.{field} cites a Lean name that is not a theorem"
        # The harness comment above a specification may only name statements the map gives for it.
        cited = lean_names(comment_above(harnesses[spec["harness"]], name))
        assert cited <= set(spec["lean_statements"]) | set(related), \
            f"{name}: its harness comment cites {sorted(cited - set(spec['lean_statements']) - set(related))}, which the map does not list"
    for file, text in harnesses.items():
        stale = lean_names(text) - theorems
        assert not stale, f"{file} cites Lean names that are not theorems: {sorted(stale)}"

    before, tail = DOC.read_text().split(START, 1)
    old, after = tail.split(END, 1)
    new = table(specs)
    if args.write:
        DOC.write_text(before + START + new + END + after)
    elif old != new:
        raise SystemExit("the specification table of SYMBOLIC.md is stale; run scripts/symbolic_results.py --write")

    # The compile reports are of the pinned contracts and of these harness files.
    source_commit = source_lock.current_tacit()
    settlement = json.loads(SETTLEMENT_REPORT.read_text())
    assert settlement["compile_status"] == "pass" and settlement["source_commit"] == source_commit, \
        "validation/settlement-specs.json is stale: run scripts/settlement_specs.py"
    assert set(settlement["checks"]) == found[SETTLEMENT_HARNESS]
    for path, digest in settlement["source_sha256"].items():
        assert sha(REPO / path) == digest, f"{path} is not what validation/settlement-specs.json compiled"
        if path.startswith("contracts/starfish/src/"):
            assert source_lock.tacit_sha256(path) == digest, f"{path} is not the pinned source"
    solvency = json.loads(SOLVENCY_REPORT.read_text())
    pinned = source_lock.entry(source_lock.TACIT, BLOCKS)
    assert solvency["status"] == "compiled" and solvency["source_commit"] == source_commit, \
        "validation/solvency-solc.json is stale: run scripts/compile_solvency.py"
    assert solvency["contract_commit"] == pinned["commit"], "the solvency compile is not at the pinned contract commit"
    assert solvency["source_sha256"] == pinned["sha256"] == sha(REPO / BLOCKS), \
        "the solvency compile is not of the pinned contract bytes"
    assert set(solvency["specifications"]) == found[SOLVENCY_HARNESS]
    assert solvency["harness_sha256"] == sha(ROOT / SOLVENCY_HARNESS)

    unmapped = sorted(s["spec"] for s in specs if not s["lean_statements"])
    report = {
        "map_validation": "pass",
        "specification_count": len(specs),
        "source_commit": source_commit,
        "map_sha256": sha(MAP),
        "harness_sha256": {file: sha(ROOT / file) for file in found},
        "compiler_evidence": [{"file": str(path.relative_to(ROOT)), "sha256": sha(path),
                               "source_commit": json.loads(path.read_text())["source_commit"]}
                              for path in (SETTLEMENT_REPORT, SOLVENCY_REPORT)],
        "no_lean_counterpart": unmapped,
        "scope": f"{len(specs)} specification-to-Lean mappings and the compile provenance of both harnesses. "
                 "No symbolic execution result (Halmos, Kontrol) is carried or claimed; compiling a harness "
                 "is not a proof of the contract.",
    }
    EVIDENCE.write_text(json.dumps(report, indent=2) + "\n")
    print(f"PASS: all {len(specs)} symbolic specifications are accounted for: {len(specs) - len(unmapped)} map to Lean "
          f"theorems, {len(unmapped)} carry an explicit no-Lean-counterpart reason ({', '.join(unmapped) or 'none'}); "
          "both harnesses compile against the pinned sources.")
    print("NOT RUN: symbolic execution (Halmos/Kontrol); no result is carried.")


if __name__ == "__main__":
    main()
