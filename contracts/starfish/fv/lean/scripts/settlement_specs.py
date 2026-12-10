#!/usr/bin/env python3
"""Compile the actual ZkStreamBase symbolic specifications; does not run Halmos.

Use --solc /path/to/solc-0.8.39. Exact source guards identify the framework under
test. The fixtures intentionally check no cryptographic proof.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
SOURCES = {
    "contracts/starfish/src/zk/ZkStreamBase.sol": "ee415bd873228e659b6895742b0e59ca5a4a162adca476fade67687734b5a30b",
    "contracts/starfish/src/zk/IZkStage.sol": "dd01e6cbc499a6857bc4ee444aa9acb86b4188e51aaa72ab2cddfe32478201e7",
}
HARNESS = "contracts/starfish/fv/lean/symbolic/SettlementHalmos.t.sol"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--solc", default=shutil.which("solc"))
    args = ap.parse_args()
    if not args.solc:
        raise SystemExit("Provide --solc /path/to/solc-0.8.39")
    version = subprocess.check_output([args.solc,"--version"],text=True).strip()
    if "Version: 0.8.39+" not in version:
        raise SystemExit("This specification is pinned to solc 0.8.39")
    inputs = {}
    hashes = {}
    for name in [*SOURCES, HARNESS]:
        data = (REPO/name).read_bytes()
        actual = hashlib.sha256(data).hexdigest()
        if name in SOURCES and SOURCES[name] != actual:
            raise SystemExit("Source drift requires review: "+name)
        hashes[name] = actual
        inputs[name] = {"content":data.decode()}
    request = {"language":"Solidity","sources":inputs,"settings":{
        "optimizer":{"enabled":True,"runs":200},"viaIR":True,"evmVersion":"prague",
        "metadata":{"bytecodeHash":"none","appendCBOR":False},
        "outputSelection":{"*":{"*":["abi","evm.bytecode.object","evm.deployedBytecode.object"]}}
    }}
    process = subprocess.run([args.solc,"--standard-json"],input=json.dumps(request),
                             text=True,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
    if process.returncode:
        raise SystemExit(process.stderr)
    output = json.loads(process.stdout)
    errors = output.get("errors",[])
    if any(e.get("severity")=="error" for e in errors):
        raise SystemExit("\n".join(e["formattedMessage"] for e in errors))
    checks = output["contracts"][HARNESS]["SettlementHalmos"]
    names = sorted(item["name"] for item in checks["abi"] if item.get("type")=="function")
    assert len(names)==10 and all(n.startswith("check_") for n in names)
    report = {"source_commit":json.loads((ROOT/"source-lock.json").read_text())["current_tacit"],
        "compiler":version,"optimizer_runs":200,"via_ir":True,"evm_version":"prague",
        "compile_status":"pass","source_sha256":hashes,"checks":names,
        "check_count":len(names),"symbolic_execution":"not run",
        "runtime_bytes":len(checks["evm"]["deployedBytecode"]["object"])//2,
        "runtime_sha256":hashlib.sha256(bytes.fromhex(checks["evm"]["deployedBytecode"]["object"])).hexdigest(),
        "warnings":[e["formattedMessage"] for e in errors],
        "scope":"Actual ZkStreamBase with two-step test plan and deliberately non-cryptographic deterministic stages. Compilation only; no Halmos, Kontrol, EVM execution, real proof verification, final release plan or gas claim."}
    (ROOT/"validation/round5-settlement-specs.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))


if __name__ == "__main__": main()
