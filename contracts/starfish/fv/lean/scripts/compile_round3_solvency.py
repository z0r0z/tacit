#!/usr/bin/env python3
"""Compile the actual production contract and round-three solvency harness.

This is a reproducible compiler check, not a symbolic execution or EVM proof.
Only Python's standard library and solc 0.8.39 are required. Solady's two used
source files are pinned by content, including for ZIP snapshots without .git.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import shlex
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
COMMIT = json.loads((ROOT/"source-lock.json").read_text())["current_tacit"]
SOLADY_COMMIT = "acd959aa4bd04720d640bf4e6a5c71037510cc4b"
SOURCE = Path("contracts/starfish/src/TacitBlocksV2.sol")
SOURCE_SHA256 = "15151e854738028320b93335ab79f5556bb4098172626ca17ebb6491675bd3d4"
HARNESS = Path("contracts/starfish/fv/lean/symbolic/TacitRound3Solvency.t.sol")
SOLADY_FILES = {
    "tokens/ERC20.sol": "0b96ce470f2ab3facccaa56c7aa9dd244dffb967ac9331f0747b5ad1c68f203d",
    "utils/SafeTransferLib.sol": "9d3f890f184b26b67f56097085e8a3286089a1c77e390f1a5bd4498cbeb0956e",
}


def sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--solc", default=shutil.which("solc"))
    parser.add_argument("--solady-dir", type=Path, default=REPO / "contracts/lib/solady")
    args = parser.parse_args()
    if not args.solc:
        parser.error("supply --solc /path/to/solc-0.8.39 or put solc 0.8.39 on PATH")
    version = subprocess.check_output([args.solc, "--version"], text=True).strip()
    if "Version: 0.8.39+commit.ce47f2c8" not in version:
        raise SystemExit(f"Wrong compiler: {version}")
    if sha(REPO / SOURCE) != SOURCE_SHA256:
        raise SystemExit("TacitBlocksV2.sol differs from the reviewed source bytes")
    solady_src = args.solady_dir.resolve() / "src"
    for relative, expected in SOLADY_FILES.items():
        if sha(solady_src / relative) != expected:
            raise SystemExit(f"Solady v0.1.26 content mismatch: {relative}")
    # A relative remapping keeps solc metadata/source identifiers reproducible.
    try:
        remap_target = str(solady_src.relative_to(REPO)) + "/"
    except ValueError:
        remap_target = str(solady_src) + "/"
    command = [args.solc, "--base-path", str(REPO), "--via-ir", "--optimize",
        "--optimize-runs", "200", "--evm-version", "prague", "--metadata-hash", "none",
        "--no-cbor-metadata", "--combined-json", "abi,bin,bin-runtime,storage-layout",
        "solady/=" + remap_target, str(HARNESS)]
    result = subprocess.run(command, cwd=REPO, capture_output=True, text=True)
    out = ROOT / "validation"
    out.mkdir(exist_ok=True)
    (out / "round3-solvency-solc.log").write_text(
        shlex.join(command) + "\n" + result.stderr + f"\nEXIT={result.returncode}\n")
    if result.returncode:
        raise SystemExit(result.stderr)
    compiled = json.loads(result.stdout)
    contracts = {}
    for key in [str(HARNESS) + ":TacitRound3Solvency", str(SOURCE) + ":TacitBlocksV2"]:
        contract = compiled["contracts"][key]
        creation, runtime = bytes.fromhex(contract["bin"]), bytes.fromhex(contract["bin-runtime"])
        contracts[key] = {
            "creation_bytes": len(creation), "runtime_bytes": len(runtime),
            "creation_sha256": hashlib.sha256(creation).hexdigest(),
            "runtime_template_sha256": hashlib.sha256(runtime).hexdigest(),
        }
    record = {
        "status": "compiled", "compiler": version, "source_commit": COMMIT,
        "solady_tag": "v0.1.26", "solady_commit": SOLADY_COMMIT,
        "solady_used_source_sha256": SOLADY_FILES,
        "harness_sha256": sha(REPO / HARNESS), "source_sha256": sha(REPO / SOURCE),
        "contracts": contracts, "symbolic_execution": "NOT RUN",
        "scope": "Compiled actual production contract and direct-call harness; exact-transfer token and accepted-proof stubs; no deployed runtime or formal EVM verification claim.",
    }
    (out / "round3-solvency-solc.json").write_text(json.dumps(record, indent=2) + "\n")
    print("PASS: solc 0.8.39 compiled actual contract and five financial/liveness specifications.")
    print("NOT RUN: Halmos/Kontrol symbolic execution. Runtime hashes above are compiler templates.")


if __name__ == "__main__":
    main()
