#!/usr/bin/env python3
"""Check the exact supplied entry runtime against pins.json's entry_codehash.

This hashes runtime bytes (including patched immutables and metadata) with
Ethereum Keccak-256, not standardized SHA3-256. It never updates a pin. A file
match is not evidence that those bytes were deployed or generated for the
pinned application: run check-binding.py and the release/deployment checks too.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
VECTORS = {
    b"": "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470",
    b"abc": "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45",
}


def runtime_bytes(path: Path) -> bytes:
    text = path.read_text(encoding="ascii")
    compact = "".join(text.split())
    if compact.startswith(("0x", "0X")):
        compact = compact[2:]
    if not compact or len(compact) % 2 or not re.fullmatch(r"[0-9a-fA-F]+", compact):
        raise ValueError("runtime must be nonempty, even-length hexadecimal bytes; artifact JSON and unresolved placeholders are refused")
    return bytes.fromhex(compact)


def keccak(cast: str, data: bytes) -> str:
    # stdin avoids argument-length limits and shell interpolation of input data.
    process = subprocess.run([cast, "keccak"], input="0x" + data.hex(), text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)
    if process.returncode:
        raise ValueError("cast keccak failed: " + process.stderr.strip())
    digest = process.stdout.strip().lower()
    if not re.fullmatch(r"0x[0-9a-f]{64}", digest):
        raise ValueError("cast did not return exactly one 32-byte Keccak digest")
    return digest


def check(runtime: Path, pins_path: Path, cast: str) -> dict:
    pins = json.loads(pins_path.read_text())
    if not isinstance(pins, dict) or not isinstance(pins.get("ziren"), dict):
        raise ValueError("pins.json and its ziren member must be JSON objects")
    expected = pins["ziren"].get("entry_codehash")
    if not isinstance(expected, str) or not re.fullmatch(r"0x[0-9a-fA-F]{64}", expected):
        raise ValueError("pins.json must contain a complete 32-byte ziren.entry_codehash")
    if int(expected, 16) == 0:
        raise ValueError("zero entry_codehash is not a usable release pin")
    data = runtime_bytes(runtime)
    for message, digest in VECTORS.items():
        if keccak(cast, message) != digest:
            raise ValueError("Keccak backend failed an Ethereum test vector")
    actual = keccak(cast, data)
    version = subprocess.check_output([cast, "--version"], text=True).strip()
    return {
        "status": "pass" if actual == expected.lower() else "mismatch",
        "pin": "ziren.entry_codehash", "expected": expected.lower(), "actual": actual,
        "runtime_bytes": len(data), "runtime_sha256": hashlib.sha256(data).hexdigest(),
        "runtime_file_sha256": hashlib.sha256(runtime.read_bytes()).hexdigest(),
        "pins_file_sha256": hashlib.sha256(pins_path.read_bytes()).hexdigest(),
        "hash_function": "Ethereum Keccak-256", "backend": version,
        "deployment_identity_verified": False,
        "scope": "Exact supplied-runtime-to-pin equality only. Does not validate deployment, compiler templates, application/recursion binding, release finality, or proof soundness.",
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path, help="Exact deployed/generated runtime .hex, not creation code or an unpatched compiler artifact")
    parser.add_argument("--pins", type=Path, default=HERE/"pins.json")
    default_cast = shutil.which("cast")
    if not default_cast and (Path.home()/".foundry/bin/cast").is_file():
        default_cast = str(Path.home()/".foundry/bin/cast")
    parser.add_argument("--cast", default=default_cast)
    args = parser.parse_args()
    if not args.cast:
        parser.error("install Foundry cast or provide --cast /path/to/cast")
    try:
        report = check(args.runtime, args.pins, args.cast)
    except (ValueError, OSError, subprocess.SubprocessError) as exc:
        print(json.dumps({"status":"error", "error":str(exc)}))
        raise SystemExit(2)
    print(json.dumps(report, indent=2))
    raise SystemExit(0 if report["status"] == "pass" else 1)


if __name__ == "__main__":
    main()
