#!/usr/bin/env python3
"""Verify the unchanged source files used by the handwritten models.

Local Tacit files are mandatory. --fetch-external also checks immutable dependency
raw URLs. Source hashing is an alignment guard, not an extraction proof.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fetch-external", action="store_true")
    args = ap.parse_args()
    locked = json.loads((ROOT/"source-lock.json").read_text())
    local = external = skipped = snapshots = 0
    for item in locked["sources"]:
        if "local_snapshot" in item:
            snapshot = ROOT/item["local_snapshot"]
            if hashlib.sha256(snapshot.read_bytes()).hexdigest() != item["sha256"]:
                raise SystemExit("CALCULATOR SNAPSHOT DRIFT: " + str(snapshot))
            snapshots += 1
        if item["repository"] == "z0r0z/tacit":
            data = (REPO/item["path"]).read_bytes()
            local += 1
        elif args.fetch_external:
            url = item.get('url') or f'https://raw.githubusercontent.com/{item["repository"]}/{item["commit"]}/{item["path"]}'
            request = urllib.request.Request(url, headers={"User-Agent":"tacit-lean-source-lock/1"})
            with urllib.request.urlopen(request, timeout=45) as response:
                data = response.read()
            external += 1
        else:
            skipped += 1
            continue
        actual = hashlib.sha256(data).hexdigest()
        if actual != item["sha256"]:
            raise SystemExit(f'SOURCE DRIFT: {item["repository"]}:{item["path"]}; expected {item["sha256"]}, got {actual}. Review the model before repinning.')
    print(f"PASS: {local} local source hashes, {external} external source hashes; {skipped} external hashes not fetched; {snapshots} local calculator snapshots checked.")


if __name__ == "__main__":
    main()
