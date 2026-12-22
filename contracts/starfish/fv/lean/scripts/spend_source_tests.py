#!/usr/bin/env python3
"""Run four focused tests from the unchanged pinned spend crate.

These are implementation checks of native/AIR permutation correspondence,
honest arithmetic, the fixed-column key and configured proof shape. They do
not replace the Lean proof or establish proof-system soundness.
"""
from __future__ import annotations
import json
import os
from pathlib import Path
import re
import subprocess
from differential import tool
import lock as source_lock

ROOT = Path(__file__).resolve().parents[1]
SPEND = ROOT.parents[1] / "spend"
TESTS = ["the_air_permutation_is_the_native_one", "honest_spends_hold",
         "the_written_key_is_the_fixed_columns", "the_shape_is_the_airs_and_the_parameters"]


def main():
    cargo = tool("cargo")
    env = dict(os.environ)
    env["PATH"] = str(Path(cargo).parent) + os.pathsep + env["PATH"]
    env["CARGO_NET_GIT_FETCH_WITH_CLI"] = "true"
    log = ROOT / "validation/spend-implementation-tests.log"
    with log.open("w") as output:
        for name in TESTS:
            command = [cargo,"test","--locked","--release","--lib","tests::"+name,
                       "--","--exact","--nocapture"]
            title = source_lock.scrub("RUN: " + " ".join(command))
            output.write(title+"\n"); output.flush()
            print(title,flush=True)
            result = subprocess.run(command,cwd=SPEND,env=env,text=True,
                                    stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
            output.write(source_lock.scrub(result.stdout))
            output.write(f"EXIT: {result.returncode}\n"); output.flush()
            if result.returncode or not re.search(r"test result: ok\. 1 passed; 0 failed;",result.stdout):
                print(result.stdout)
                raise SystemExit(result.returncode or 1)
            print("PASS: "+name,flush=True)
    (ROOT/"validation/spend-implementation-tests.json").write_text(json.dumps(dict(
        source_commit=source_lock.current_tacit(),tests=TESTS,
        passed=4,failed=0,scope="Four existing focused implementation tests; no complete Rust test-suite or proof-system soundness claim."),indent=2)+"\n")


if __name__ == "__main__": main()
