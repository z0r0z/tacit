#!/usr/bin/env python3
"""Compile the production TacitBlocksV2 together with the solvency harness (symbolic/BlocksSolvency.t.sol).

A reproducible compiler check, not a symbolic execution or EVM proof: the harness's
specifications must type-check against the contract as it stands. Only Python's
standard library and solc 0.8.39 are required. Solady's two used source files are
pinned by content, so a checkout without .git is verified the same way.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import shutil
import subprocess

import lock as source_lock

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
SOLADY_COMMIT = "acd959aa4bd04720d640bf4e6a5c71037510cc4b"
SOURCE = "contracts/starfish/src/TacitBlocksV2.sol"
HARNESS = "contracts/starfish/fv/lean/symbolic/BlocksSolvency.t.sol"
HARNESS_CONTRACT = "BlocksSolvency"
SOLADY_FILES = {
    "tokens/ERC20.sol": "0b96ce470f2ab3facccaa56c7aa9dd244dffb967ac9331f0747b5ad1c68f203d",
    "utils/SafeTransferLib.sol": "9d3f890f184b26b67f56097085e8a3286089a1c77e390f1a5bd4498cbeb0956e",
}
REPORT = ROOT / "validation" / "solvency-solc.json"
LOG = ROOT / "validation" / "solvency-solc.log"


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--solc", default=shutil.which("solc"))
    parser.add_argument("--solady-dir", type=Path, default=REPO / "contracts/lib/solady")
    args = parser.parse_args()
    if not args.solc:
        parser.error("supply --solc /path/to/solc-0.8.39 or put solc 0.8.39 on PATH")
    # Preserve an explicit relative tool path when solc later runs from REPO.
    args.solc = str(Path(shutil.which(args.solc) or args.solc).resolve())
    version = subprocess.check_output([args.solc, "--version"], text=True).strip()
    if "Version: 0.8.39+commit.ce47f2c8" not in version:
        raise SystemExit(f"Wrong compiler: {version}")
    # The contract is bound to the commit and bytes the source lock records for it.
    pinned = source_lock.entry(source_lock.TACIT, SOURCE)
    if sha(REPO / SOURCE) != pinned["sha256"]:
        raise SystemExit("TacitBlocksV2.sol differs from the source lock; review the harness, then run scripts/repin.py")
    solady_src = args.solady_dir.resolve() / "src"
    for relative, expected in SOLADY_FILES.items():
        file = solady_src / relative
        if not file.is_file() or sha(file) != expected:
            raise SystemExit(f"Solady v0.1.26 (commit {SOLADY_COMMIT}) is required at {solady_src}: "
                             f"{relative} is absent or differs. Pass --solady-dir to a checkout of that tag "
                             f"(scripts/setup_symbolic.py fetches it on Linux).")
    # A relative remapping keeps solc metadata/source identifiers reproducible.
    try:
        remap_target = str(solady_src.relative_to(REPO)) + "/"
    except ValueError:
        remap_target = str(solady_src) + "/"
    command = [args.solc, "--base-path", str(REPO), "--via-ir", "--optimize",
        "--optimize-runs", "200", "--evm-version", "prague", "--metadata-hash", "none",
        "--no-cbor-metadata", "--combined-json", "abi,bin,bin-runtime,storage-layout",
        "solady/=" + remap_target, HARNESS]
    result = subprocess.run(command, cwd=REPO, capture_output=True, text=True)
    LOG.parent.mkdir(exist_ok=True)
    LOG.write_text(source_lock.scrub(shlex.join(command) + "\n" + result.stderr + f"\nEXIT={result.returncode}\n"))
    if result.returncode:
        raise SystemExit(result.stderr)
    compiled = json.loads(result.stdout)
    contracts = {}
    for key in [HARNESS + ":" + HARNESS_CONTRACT, SOURCE + ":TacitBlocksV2"]:
        contract = compiled["contracts"][key]
        creation, runtime = bytes.fromhex(contract["bin"]), bytes.fromhex(contract["bin-runtime"])
        contracts[key] = {
            "creation_bytes": len(creation), "runtime_bytes": len(runtime),
            "creation_sha256": hashlib.sha256(creation).hexdigest(),
            "runtime_template_sha256": hashlib.sha256(runtime).hexdigest(),
        }
    record = {
        "status": "compiled", "compiler": version, "source_commit": source_lock.current_tacit(),
        "contract_commit": pinned["commit"],
        "solady_tag": "v0.1.26", "solady_commit": SOLADY_COMMIT,
        "solady_used_source_sha256": SOLADY_FILES,
        "harness_sha256": sha(REPO / HARNESS), "source_sha256": sha(REPO / SOURCE),
        "contracts": contracts, "symbolic_execution": "NOT RUN",
        "scope": "Compiled actual production contract and direct-call harness; exact-transfer token, accepted-proof and owner-hasher stubs; no deployed runtime, test execution or formal EVM verification claim.",
        "specifications": sorted(entry["name"] for entry in
            compiled["contracts"][HARNESS + ":" + HARNESS_CONTRACT]["abi"]
            if entry.get("type") == "function" and entry["name"].startswith("check_")),
    }
    REPORT.write_text(json.dumps(record, indent=2) + "\n")
    print(f"PASS: solc 0.8.39 compiled actual contract and {len(record['specifications'])} financial/liveness/domain specifications.")
    print("NOT RUN: Halmos/Kontrol symbolic execution. Runtime hashes above are compiler templates.")


if __name__ == "__main__":
    main()
