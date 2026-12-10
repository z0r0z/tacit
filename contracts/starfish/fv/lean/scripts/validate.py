#!/usr/bin/env python3
"""Run the reproducible handoff checks and retain their actual output."""
from __future__ import annotations
import argparse
from datetime import datetime, timezone
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fetch-external",action="store_true")
    ap.add_argument("--clean",action="store_true")
    ap.add_argument("--solc", help="Also compile both symbolic harnesses with solc 0.8.39; does not run Halmos/Kontrol")
    ap.add_argument("--cast", help="Also test the exact runtime entry_codehash check using this Foundry cast")
    ap.add_argument("--stripe-registry", help="Check supplied real shape enumeration and compile its Lean certificate; pending if omitted")
    args=ap.parse_args()
    lake=shutil.which("lake") or str(Path.home()/".elan/bin/lake")
    source=[sys.executable,"scripts/check_sources.py"]
    if args.fetch_external:source.append("--fetch-external")
    commands=[[lake,"--version"],source]
    if args.clean:commands.append([lake,"clean"])
    commands += [[lake,"build"],
                 [sys.executable,"scripts/audit_axioms.py"],
                 [sys.executable,"scripts/check_documentation.py"],
                 [sys.executable,"scripts/differential.py"],
                 [sys.executable,"scripts/spend_differential.py"],
                 [sys.executable,"scripts/spend_layout_differential.py"],
                 [sys.executable,"scripts/statement_differential.py"],
                 [sys.executable,"scripts/nullifier_differential.py"],
                 [sys.executable,"scripts/block_selection_differential.py"],
                 [sys.executable,"scripts/deposit_effects_differential.py"],
                 [sys.executable,"scripts/resolver_differential.py"],
                 [sys.executable,"scripts/current_parameters.py"],
                 [sys.executable,"scripts/private_geometry.py"],
                 [sys.executable,"scripts/codec_differential.py"],
                 [sys.executable,"scripts/round5_spend_security.py","--rust"],
                 [sys.executable,"scripts/round5_relation_binding.py"],
                 [sys.executable,"scripts/spend_source_tests.py"],
                 [sys.executable,"scripts/security_census.py"]]
    if args.solc:
        commands += [[sys.executable,"scripts/settlement_specs.py","--solc",args.solc],
                     [sys.executable,"scripts/compile_round3_solvency.py","--solc",args.solc]]
    if args.cast:
        commands.append([sys.executable,"scripts/check_entry_pin.py","--cast",args.cast])
    if args.stripe_registry:
        commands.append([sys.executable,"scripts/round4_stripe_shapes.py",args.stripe_registry,"--lean"])
    commands.append([sys.executable,"scripts/symbolic_results.py"])
    log=ROOT/"validation/verification.log"
    with log.open("w") as output:
        output.write("Verification started: "+datetime.now(timezone.utc).isoformat()+"\n")
        for command in commands:
            title="RUN: "+" ".join(command)
            print(title,flush=True)
            output.write("\n"+title+"\n")
            result=subprocess.run(command,cwd=ROOT,text=True,
                                  stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
            print(result.stdout,end="",flush=True)
            output.write(result.stdout)
            output.write(f"EXIT: {result.returncode}\n")
            output.flush()
            if result.returncode:
                raise SystemExit(result.returncode)
        output.write("\nPASS: all requested validation commands completed.\n")
        if not args.stripe_registry:
            output.write("OPEN: actual pinned shape registry/native cap evidence not supplied; no production cap discharge.\n")
        output.write("OPEN: final pin commit and external Halmos/Kontrol result review remain separate gates.\n")
    print("PASS: all checks; actual output saved to validation/verification.log",flush=True)


if __name__ == "__main__":
    main()
