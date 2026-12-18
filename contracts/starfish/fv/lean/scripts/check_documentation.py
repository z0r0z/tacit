#!/usr/bin/env python3
"""Ensure every Lean theorem has a plain-English README entry and source link.

--write regenerates the index from the reviewed theorem-map.json.
"""
from __future__ import annotations
import argparse
import json
from pathlib import Path
from audit_axioms import declarations

ROOT = Path(__file__).resolve().parents[1]
START = "<!-- THEOREM_INDEX_START -->"
END = "<!-- THEOREM_INDEX_END -->"


def index(names, mapping):
    parts = []
    previous = None
    for item in names:
        module = item["name"].rsplit(".",1)[0]
        if module != previous:
            parts += ["",f"### {module}","",
                      "| Theorem | Plain-English checked statement | Pinned source / modeled use |",
                      "|---|---|---|"]
            previous = module
        entry = mapping[item["name"]]
        parts.append(f'| [`{item["name"]}`]({item["file"]}#L{item["line"]}) | {entry["statement"]} | {entry["source"]} |')
    return "\n".join(parts)+"\n\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--write",action="store_true")
    args=ap.parse_args()
    names=declarations()
    mapping=json.loads((ROOT/"theorem-map.json").read_text())
    expected={x["name"] for x in names}
    if expected != set(mapping):
        raise SystemExit(f"Theorem mapping mismatch: missing={expected-set(mapping)}, extra={set(mapping)-expected}")
    for name,entry in mapping.items():
        if not entry["statement"].strip() or "https://" not in entry["source"]:
            raise SystemExit(f"Missing English statement/source for {name}")
    readme=ROOT/"README.md"
    text=readme.read_text()
    before,tail=text.split(START,1)
    old,after=tail.split(END,1)
    new="\n"+index(names,mapping)
    if args.write:
        readme.write_text(before+START+new+END+after)
    elif old != new:
        raise SystemExit("README theorem index is stale; review theorem-map.json then run with --write")
    print(f"PASS: {len(names)} theorems have matching README statements and source links.")


if __name__ == "__main__":
    main()
