#!/usr/bin/env python3
"""Fetch the exact compiler and Solady source used to compile the symbolic specifications.

Linux x86-64 compiler only. Existing dependencies are checked, never reset.
This installs no Halmos/Kontrol runner and executes no symbolic checks.
"""
from __future__ import annotations
import hashlib
from pathlib import Path
import platform
import subprocess
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
SOLC_SHA256 = "b8b0642d46838575d3177628b685564b52f51f2aee546cb4dce781951d23c666"
SOLC_URL = "https://raw.githubusercontent.com/ethereum/solc-bin/gh-pages/linux-amd64/solc-linux-amd64-v0.8.39+commit.ce47f2c8"
SOLADY_COMMIT = "acd959aa4bd04720d640bf4e6a5c71037510cc4b"


def main():
    if platform.system() != "Linux" or platform.machine() not in ("x86_64", "AMD64"):
        raise SystemExit("Provide a native solc 0.8.39 manually on this platform; this helper downloads Linux x86-64 only.")
    cache = ROOT/".cache"/"tools"
    cache.mkdir(parents=True, exist_ok=True)
    solc = cache/"solc-0.8.39"
    if not solc.exists():
        request = urllib.request.Request(SOLC_URL, headers={"User-Agent":"tacit-lean/1"})
        with urllib.request.urlopen(request, timeout=45) as response:
            data = response.read()
        if hashlib.sha256(data).hexdigest() != SOLC_SHA256:
            raise SystemExit("Downloaded solc hash does not match the reviewed release binary.")
        solc.write_bytes(data)
    if hashlib.sha256(solc.read_bytes()).hexdigest() != SOLC_SHA256:
        raise SystemExit("Existing compiler hash differs; no file was replaced.")
    solc.chmod(0o755)
    dependency = REPO/"contracts/lib/solady"
    if not dependency.exists():
        dependency.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run(["git", "clone", "--depth", "1", "--branch", "v0.1.26",
                        "https://github.com/Vectorized/solady.git", str(dependency)], check=True)
    if (dependency/".git").exists():
        actual = subprocess.check_output(["git", "-C", str(dependency), "rev-parse", "HEAD"], text=True).strip()
        if actual != SOLADY_COMMIT:
            raise SystemExit("Existing Solady revision differs; no checkout or reset was performed.")
    expected_files = {
        "tokens/ERC20.sol": "0b96ce470f2ab3facccaa56c7aa9dd244dffb967ac9331f0747b5ad1c68f203d",
        "utils/SafeTransferLib.sol": "9d3f890f184b26b67f56097085e8a3286089a1c77e390f1a5bd4498cbeb0956e",
    }
    for relative, digest in expected_files.items():
        source = dependency/"src"/relative
        if not source.is_file() or hashlib.sha256(source.read_bytes()).hexdigest() != digest:
            raise SystemExit("Existing Solady used source differs or is absent; no file replaced: " + relative)
    print("solc 0.8.39 SHA-256 verified:", solc)
    print("Solady v0.1.26 used source content verified:", SOLADY_COMMIT)
    print("Run: python3 scripts/validate.py --clean --fetch-external --solc " + str(solc))


if __name__ == "__main__":
    main()
