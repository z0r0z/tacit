#!/usr/bin/env python3
"""source-lock.json: the one place that knows its layout.

The lock pins every source the models and differentials read.

  current_tacit  the newest public z0r0z/tacit commit that touched a pinned local
                 source; every pinned local source has its pinned content at it.
  sources        one entry per file: repository, commit, path, sha256, role.
                 External entries may add `url` and `local_snapshot`. A snapshot that
                 differs from the published file by one declared line also carries
                 `snapshot_sha256` (the stored bytes) and `snapshot_edit` (`line`, `text`).

Local entries (repository z0r0z/tacit) are written by scripts/repin.py, never by
hand: `commit` is the last public commit that changed the path and `sha256` the
file at that commit. scripts/check_sources.py compares the working tree with them.
"""
from __future__ import annotations

import hashlib
import json
import tempfile
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
LOCK = ROOT / "source-lock.json"
TACIT = "z0r0z/tacit"
ZIREN = "z0r0z/Ziren"
PLONKY3 = "Plonky3/Plonky3"


def load() -> dict:
    return json.loads(LOCK.read_text())


def dump(lock: dict) -> str:
    return json.dumps(lock, indent=2) + "\n"


def sources(repository: str | None = None, lock: dict | None = None) -> list[dict]:
    items = (lock or load())["sources"]
    return [item for item in items if repository is None or item["repository"] == repository]


def entry(repository: str, path: str, lock: dict | None = None) -> dict:
    found = [item for item in sources(repository, lock) if item["path"] == path]
    assert len(found) == 1, f"missing or ambiguous source-lock entry: {repository}:{path}"
    return found[0]


def snapshot_of(published: bytes, edit: dict | None) -> bytes:
    """The stored copy of a published file: the file itself, or with one declared line replaced."""
    if not edit:
        return published
    lines = published.splitlines(keepends=True)
    index = edit["line"] - 1
    assert 0 <= index < len(lines), "the declared snapshot edit names a line the published file lacks"
    ending = lines[index][len(lines[index].rstrip(b"\r\n")):]
    lines[index] = edit["text"].encode() + ending
    return b"".join(lines)


def current_tacit() -> str:
    return load()["current_tacit"]


def scrub(text: str) -> str:
    """Log text without this machine's absolute paths: the checkout is `.`, the home directory `~`."""
    temp = tempfile.gettempdir()
    for prefix, short in ((str(REPO), "."), (str(Path(temp).resolve()), "<tmp>"), (temp, "<tmp>"),
                          (str(Path.home()), "~")):
        text = text.replace(prefix, short)
    return text


def tacit_sha256(path: str) -> str:
    """The pinned digest of a local source (path relative to the repository root)."""
    return entry(TACIT, path)["sha256"]


def commit_of(repository: str) -> str:
    """The one commit the lock pins for an external repository."""
    commits = {item["commit"] for item in sources(repository)}
    assert len(commits) == 1, f"{repository} must be pinned at exactly one commit, found {sorted(commits)}"
    return commits.pop()


def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_pinned(path: str) -> bytes:
    """Bytes of a local source, refused unless they are the pinned bytes."""
    data = (REPO / path).read_bytes()
    pinned = tacit_sha256(path)
    actual = hashlib.sha256(data).hexdigest()
    if actual != pinned:
        raise SystemExit(f"SOURCE DRIFT: {path}; the lock pins {pinned}, the file is {actual}. "
                         "Review the model, then run scripts/repin.py.")
    return data


def fetch_ziren(path: str, source_dir: Path | None = None) -> bytes:
    """Bytes of a Ziren file at the pinned commit, refused unless they are the pinned bytes.

    With `source_dir` the file is read from a checkout laid out like the repository
    (a local clone or a snapshot of it); otherwise it is fetched from GitHub.
    """
    item = entry(ZIREN, path)
    if source_dir is not None:
        data = (source_dir / path).read_bytes()
    else:
        url = f"https://raw.githubusercontent.com/{ZIREN}/{item['commit']}/{path}"
        request = urllib.request.Request(url, headers={"User-Agent": "tacit-lean/1"})
        with urllib.request.urlopen(request, timeout=45) as response:
            data = response.read()
    actual = hashlib.sha256(data).hexdigest()
    if actual != item["sha256"]:
        raise SystemExit(f"{path}: the lock pins sha256 {item['sha256']} at {item['commit']}, got {actual}")
    return data
