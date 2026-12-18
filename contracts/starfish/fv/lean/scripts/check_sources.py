#!/usr/bin/env python3
"""Verify the unchanged source files used by the handwritten models.

Local Tacit files are mandatory. --fetch-external also checks immutable dependency
raw URLs. Source hashing is an alignment guard, not an extraction proof.

The Ziren commit whose accounting sources the lock pins is also the one the block
program is built from: it must equal every `rev` of the host crate's Ziren
dependencies and the Ziren commits recorded in programs/pins.json.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import re
import urllib.request

import lock as source_lock

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]


def ziren_binding() -> str:
    """The pinned Ziren commit, after checking it against what the block program is built from."""
    pinned = source_lock.commit_of(source_lock.ZIREN)
    starfish = REPO/"contracts/starfish"
    revs = re.findall(r'git = "https://github.com/z0r0z/Ziren\.git", rev = "([0-9a-f]{40})"',
                      (starfish/"ziren-block/host/Cargo.toml").read_text())
    pins = json.loads((starfish/"programs/pins.json").read_text())
    recorded = {"ziren-block/host/Cargo.toml rev": set(revs),
                "programs/pins.json ziren.guest_runtime_commit": {pins["ziren"]["guest_runtime_commit"]},
                "programs/pins.json ziren_zk.commit": {pins["ziren_zk"]["commit"]}}
    for where, commits in recorded.items():
        if commits != {pinned}:
            raise SystemExit(f"ZIREN PIN DRIFT: the lock pins the accounting sources at {pinned}, but {where} is "
                             f"{sorted(commits) or 'absent'}. Review the parameter models, set the Ziren entries of source-lock.json "
                             f"to the new commit and the sha256 of each file there, and rerun scripts/current_parameters.py --write.")
    return pinned


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--fetch-external", action="store_true")
    args = ap.parse_args()
    locked = json.loads((ROOT/"source-lock.json").read_text())
    ziren = ziren_binding()
    local = external = skipped = snapshots = 0
    for item in locked["sources"]:
        stored = None
        if "local_snapshot" in item:
            stored = (ROOT/item["local_snapshot"]).read_bytes()
            if hashlib.sha256(stored).hexdigest() != item.get("snapshot_sha256", item["sha256"]):
                raise SystemExit("CALCULATOR SNAPSHOT DRIFT: " + item["local_snapshot"])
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
        if stored is not None and source_lock.snapshot_of(data, item.get("snapshot_edit")) != stored:
            raise SystemExit("CALCULATOR SNAPSHOT DRIFT: " + item["local_snapshot"] +
                             " differs from the published file by more than its declared edit")
    print(f"PASS: {local} local source hashes, {external} external source hashes; {skipped} external hashes not fetched; {snapshots} local calculator snapshots checked; Ziren {ziren[:9]} is the host crate's and pins.json's.")


if __name__ == "__main__":
    main()
