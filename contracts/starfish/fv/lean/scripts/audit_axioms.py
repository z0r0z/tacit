#!/usr/bin/env python3
"""Ask Lean for the transitive axiom dependencies of every declared theorem.

Only Lean's documented logical foundations are permitted. No custom axioms,
sorryAx, native_decide, unsafe proof shortcuts, or undocumented declarations.
This check does not establish implementation refinement or assumption truth.
"""
from __future__ import annotations
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
ALLOWED = {"propext", "Classical.choice", "Quot.sound"}


def strip_comments(text: str) -> str:
    # Lean block comments nest. Keep whitespace/newlines to preserve positions.
    result, i, depth = [], 0, 0
    while i < len(text):
        if text.startswith("/-", i):
            depth += 1
            result.append("  ")
            i += 2
        elif depth and text.startswith("-/", i):
            depth -= 1
            result.append("  ")
            i += 2
        elif depth:
            result.append("\n" if text[i] == "\n" else " ")
            i += 1
        elif text.startswith("--", i):
            end = text.find("\n", i)
            if end < 0:
                break
            result.append(" " * (end-i))
            i = end
        else:
            result.append(text[i])
            i += 1
    if depth:
        raise ValueError("unclosed Lean comment")
    return "".join(result)


def declarations(root: Path = ROOT) -> list[dict]:
    """Every theorem of the package at `root` (this one unless another checkout is named)."""
    found = []
    for path in sorted((root/"Tacit").glob("*.lean")):
        text = strip_comments(path.read_text())
        if re.search(r"\b(sorry|admit|axiom|native_decide|unsafe)\b", text):
            raise SystemExit(f"forbidden proof shortcut in {path.relative_to(root)}")
        namespace = re.search(r"^namespace\s+([A-Za-z0-9_.]+)", text, re.M).group(1)
        for match in re.finditer(r"^theorem\s+([A-Za-z0-9_'.]+)", text, re.M):
            found.append({"name": namespace+"."+match.group(1),
                          "file": str(path.relative_to(root)),
                          "line": text[:match.start()].count("\n")+1})
    return found


def main() -> None:
    names = declarations()
    lake = shutil.which("lake") or str(Path.home()/".elan/bin/lake")
    with tempfile.TemporaryDirectory(prefix="tacit-lean-axioms-") as temp:
        audit = Path(temp)/"Audit.lean"
        audit.write_text("import Tacit\n" + "\n".join("#print axioms "+n["name"] for n in names)+"\n")
        result = subprocess.run([lake,"env","lean",str(audit)], cwd=ROOT,
                                capture_output=True,text=True,check=True)
    output = result.stdout
    checked, used = set(), set()
    for name, deps in re.findall(r"'([^']+)' depends on axioms: \[([^\]]*)\]", output):
        checked.add(name)
        axioms = set(filter(None,(x.strip() for x in deps.split(","))))
        if axioms-ALLOWED:
            raise SystemExit(f"unexpected axiom in {name}: {axioms-ALLOWED}")
        used |= axioms
    for name in re.findall(r"'([^']+)' does not depend on any axioms", output):
        checked.add(name)
    expected = {n["name"] for n in names}
    if expected != checked:
        raise SystemExit(f"axiom inventory incomplete: missing {expected-checked}; extra {checked-expected}\n{output}")
    (ROOT/"validation/axioms.txt").write_text(output)
    record = {"theorem_count":len(names),"custom_axioms":0,
              "logical_axioms_used":sorted(used),"theorems":names}
    (ROOT/"validation/theorems.json").write_text(json.dumps(record,indent=2)+"\n")
    print(f"PASS: {len(names)} theorem declarations; no custom axioms or proof holes; logical axioms: {sorted(used)}")


if __name__ == "__main__":
    main()
