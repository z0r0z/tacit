#!/usr/bin/env python3
"""Retain a targeted kernel axiom audit for the Round 5 spend/codec lane."""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

from audit_axioms import ALLOWED, strip_comments

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
MODULES = ("SpendShape", "SpendSecurity", "SpendEncoding", "ByteCodec", "SpendByteCodec", "SpendByteParser")
PROOF_COMMIT = "4d812ae553970b280fa16ea548ec973d99a28e9b"


def names(text, module):
    text = strip_comments(text)
    assert not re.search(r"\b(sorry|admit|axiom|native_decide|unsafe)\b", text), module
    return [f"Tacit.{module}.{name}" for name in re.findall(r"^theorem\s+([A-Za-z0-9_'.]+)", text, re.M)]


def main():
    files = {module: ROOT/f"Tacit/{module}.lean" for module in MODULES}
    current = {module: names(path.read_text(), module) for module, path in files.items()}
    baseline = {module: names(subprocess.check_output(
        ["git", "show", f"{PROOF_COMMIT}:{path.relative_to(REPO)}"], cwd=REPO, text=True), module)
        for module, path in files.items()}
    all_names = [name for module in MODULES for name in current[module]]
    old_names = {name for module in MODULES for name in baseline[module]}
    lake = shutil.which("lake") or str(Path.home()/".elan/bin/lake")
    with tempfile.TemporaryDirectory(prefix="tacit-round5-spend-audit-") as temp:
        audit = Path(temp)/"Audit.lean"
        audit.write_text("\n".join(f"import Tacit.{module}" for module in MODULES)+"\n"+
                         "\n".join(f"#print axioms {name}" for name in all_names)+"\n")
        run = subprocess.run([lake,"env","lean",str(audit)], cwd=ROOT, text=True, capture_output=True)
    (ROOT/"validation/round5-spend-axioms.txt").write_text(run.stdout+run.stderr)
    assert run.returncode == 0, run.stderr+run.stdout
    checked, used = set(), set()
    for name, deps in re.findall(r"'([^']+)' depends on axioms: \[([^\]]*)\]", run.stdout):
        axioms = set(filter(None,(x.strip() for x in deps.split(","))))
        assert not axioms-ALLOWED, (name, axioms-ALLOWED)
        checked.add(name)
        used |= axioms
    checked |= set(re.findall(r"'([^']+)' does not depend on any axioms", run.stdout))
    assert checked == set(all_names), (set(all_names)-checked, checked-set(all_names))
    report = {"status": "PASS_TARGETED_KERNEL_AXIOM_AUDIT", "proof_baseline": PROOF_COMMIT,
              "theorem_count": len(all_names), "baseline_theorem_count": len(old_names),
              "net_change": len(all_names)-len(old_names), "custom_axioms": 0,
              "logical_axioms_used": sorted(used),
              "added_names": sorted(set(all_names)-old_names), "deleted_names": sorted(old_names-set(all_names)),
              "modules": {module: {"baseline": len(baseline[module]), "current": len(current[module]),
                                    "theorems": current[module],
                                    "sha256": hashlib.sha256(files[module].read_bytes()).hexdigest()}
                          for module in MODULES}}
    (ROOT/"validation/round5-spend-theorems.json").write_text(json.dumps(report,indent=2)+"\n")
    print(f"PASS: {len(all_names)} spend/codec theorems; baseline {len(old_names)}; "
          f"net {report['net_change']:+}; no custom axioms or proof shortcuts.")


if __name__ == "__main__":
    main()
