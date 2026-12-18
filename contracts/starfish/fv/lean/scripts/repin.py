#!/usr/bin/env python3
"""Pin every z0r0z/tacit source of source-lock.json to public history, then refresh its reports.

For each local entry the commit is the last commit on the ref that changed the path and the
sha256 is the file at that commit. The run refuses unless the working tree holds exactly those
bytes, so every pin names a public commit and scripts/check_sources.py stays a real freshness
gate. `current_tacit` becomes the newest of those commits.

    python3 scripts/repin.py                      pin to origin/main, refresh the cheap reports
    python3 scripts/repin.py --fetch              fetch origin/main first
    python3 scripts/repin.py --solc S --solady-dir D [--cast C]
                                                  also the compiled reports (minutes)
    python3 scripts/repin.py --check              change nothing; exit 1 if the lock is stale

Reports refreshed here: validation/source-review.json, validation/relation-binding.json and,
with --solc, validation/settlement-specs.json, validation/solvency-solc.json and
validation/symbolic-evidence.json (with --cast also validation/entry-pin.json). Every other
validation file that records source_commit is rewritten by scripts/validate.py.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import subprocess
import sys

import lock as source_lock

ROOT = source_lock.ROOT
REPO = source_lock.REPO
REVIEW = ROOT / "validation/source-review.json"


def git(*args: str, check: bool = True) -> subprocess.CompletedProcess:
    result = subprocess.run(["git", *args], cwd=REPO, capture_output=True)
    if check and result.returncode:
        raise SystemExit(f"git {' '.join(args)} failed: {result.stderr.decode().strip()}")
    return result


def resolve(ref: str) -> str:
    result = git("rev-parse", "--verify", "--quiet", ref + "^{commit}", check=False)
    if result.returncode or not result.stdout.strip():
        raise SystemExit(f"cannot resolve {ref}; run `git fetch origin main` first (or pass --fetch)")
    return result.stdout.decode().strip()


def require_public_origin() -> None:
    url = git("remote", "get-url", "origin").stdout.decode().strip()
    if not re.search(r"[:/]z0r0z/tacit(\.git)?/?$", url):
        raise SystemExit(f"remote `origin` is {url}, not z0r0z/tacit; pins must name public commits")


def last_commit(ref_commit: str, paths: list[str]) -> str:
    return git("log", "-1", "--format=%H", ref_commit, "--", *paths).stdout.decode().strip()


def pin_all(lock: dict, ref_commit: str) -> tuple[dict[str, dict], str]:
    """Pin of every local entry at ref_commit and the newest pinned commit.

    Refused unless the working tree holds exactly the pinned bytes of every entry."""
    found: dict[str, dict] = {}
    differing: list[str] = []
    for item in source_lock.sources(source_lock.TACIT, lock):
        path = item["path"]
        commit = last_commit(ref_commit, [path])
        if not commit:
            raise SystemExit(f"{path} is not on the ref; remove its lock entry or fix the path")
        data = git("show", f"{commit}:{path}").stdout
        local = REPO / path
        if not local.is_file() or local.read_bytes() != data:
            differing.append(path)
        found[path] = {"commit": commit, "sha256": hashlib.sha256(data).hexdigest(),
                       "git_blob": git("rev-parse", f"{commit}:{path}").stdout.decode().strip()}
    if differing:
        raise SystemExit("working tree differs from the ref for:\n  " + "\n  ".join(differing) +
                         "\nA pin must name a public commit. Rebase onto the ref (git fetch origin main && "
                         "git rebase origin/main), or merge your change to those files first.")
    newest = last_commit(ref_commit, list(found))
    for path, pin in found.items():
        assert hashlib.sha256(git("show", f"{newest}:{path}").stdout).hexdigest() == pin["sha256"], \
            f"{path} changed after {newest}"
    return found, newest


def apply(lock: dict, found: dict[str, dict], newest: str) -> dict:
    result = json.loads(json.dumps(lock))
    result["current_tacit"] = newest
    for item in source_lock.sources(source_lock.TACIT, result):
        item["commit"] = found[item["path"]]["commit"]
        item["sha256"] = found[item["path"]]["sha256"]
    return result


def review(lock: dict, found: dict[str, dict]) -> str:
    """The current source review: the git objects the models were checked against."""
    body = {"current_tacit": lock["current_tacit"],
            "working_tree_equals_public_blobs": True,
            "local_sources": [{"path": item["path"], "commit": item["commit"],
                               "git_blob": found[item["path"]]["git_blob"], "sha256": item["sha256"]}
                              for item in source_lock.sources(source_lock.TACIT, lock)]}
    return json.dumps(body, indent=2) + "\n"


def run(script: str, *args: str) -> None:
    command = [sys.executable, f"scripts/{script}", *args]
    print("RUN:", " ".join(command), flush=True)
    if subprocess.run(command, cwd=ROOT, text=True).returncode:
        raise SystemExit(f"{script} failed; the lock is already rewritten: fix the cause and rerun")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--ref", default="origin/main", help="public history to pin to (default origin/main)")
    ap.add_argument("--fetch", action="store_true", help="git fetch origin main first")
    ap.add_argument("--check", action="store_true", help="change nothing; exit 1 if the lock or review is stale")
    ap.add_argument("--solc", help="solc 0.8.39: also refresh the settlement and solvency compile reports")
    ap.add_argument("--solady-dir", help="Solady v0.1.26 checkout for the solvency compile")
    ap.add_argument("--cast", help="Foundry cast: also refresh the entry-pin report")
    args = ap.parse_args()
    require_public_origin()
    if args.fetch:
        git("fetch", "origin", "main")
    ref_commit = resolve(args.ref)
    old = source_lock.load()
    found, newest = pin_all(old, ref_commit)
    new = apply(old, found, newest)
    new_review = review(new, found)
    stale = source_lock.dump(new) != source_lock.LOCK.read_text() or \
        not REVIEW.exists() or REVIEW.read_text() != new_review
    if args.check:
        print(("STALE" if stale else "CURRENT") + f": source-lock.json against {args.ref} "
              f"({ref_commit[:9]}), current_tacit {newest[:9]}")
        raise SystemExit(1 if stale else 0)
    before = {item["path"]: item for item in source_lock.sources(source_lock.TACIT, old)}
    changed = [item["path"] for item in source_lock.sources(source_lock.TACIT, new)
               if item != before[item["path"]]]
    source_lock.LOCK.write_text(source_lock.dump(new))
    REVIEW.write_text(new_review)
    print(f"pinned {len(before)} local sources at {args.ref} ({ref_commit[:9]}); "
          f"current_tacit {newest[:9]}; {len(changed)} entries moved" + "".join(f"\n  {p}" for p in changed))
    run("check_sources.py")
    run("relation_binding.py")
    if args.solc:
        run("settlement_specs.py", "--solc", args.solc)
        run("compile_solvency.py", "--solc", args.solc,
            *(["--solady-dir", args.solady_dir] if args.solady_dir else []))
        run("symbolic_results.py")
    else:
        print("NOT REFRESHED (needs --solc): validation/settlement-specs.json, validation/solvency-solc.json and .log, "
              "validation/symbolic-evidence.json")
    if args.cast:
        run("check_entry_pin.py", "--cast", args.cast)
    else:
        print("NOT REFRESHED (needs --cast): validation/entry-pin.json")
    print("Every other validation file that records source_commit is rewritten by scripts/validate.py.")


if __name__ == "__main__":
    main()
