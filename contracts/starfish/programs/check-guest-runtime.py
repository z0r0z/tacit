#!/usr/bin/env python3
"""Refuses a Ziren guest that does not take its runtime from our fork.

  check-guest-runtime.py <cargo metadata json> <staged fork root>
  check-guest-runtime.py --self-test

`pins.sh ziren` runs `cargo metadata --locked` on the staged guest and hands the JSON here. The guest's `zkm-zkvm` (the entrypoint, the allocator,
the input reads), and the `zkm-lib` and `zkm-primitives` it brings, must be PATH crates under the fork's staged `crates/` (guest/Cargo.toml's
[patch]): a guest resolved from upstream's git source, or from a path anywhere else, is built on upstream's allocator (no live-frame guard, no
STACK_RESERVE, no input cap, no zeroed fresh blocks) and is refused here before any build, so a missing redirect can never produce a pin.
"""
import json, os, sys

# package name -> its manifest directory under the fork root
EXPECT = {
    "zkm-zkvm": "crates/zkvm/entrypoint",
    "zkm-lib": "crates/zkvm/lib",
    "zkm-primitives": "crates/primitives",
}


def check(meta: dict, fork_root: str) -> list:
    problems = []
    root = os.path.realpath(fork_root)
    for name, rel in EXPECT.items():
        found = [p for p in meta.get("packages", []) if p.get("name") == name]
        if len(found) != 1:
            problems.append(f"{name}: {len(found)} packages of that name in the guest's resolution (one expected)")
            continue
        pkg = found[0]
        if pkg.get("source") is not None:
            problems.append(f"{name}: resolved from {pkg['source']}, not from the fork (no [patch] in force: upstream's runtime)")
            continue
        manifest = os.path.realpath(pkg.get("manifest_path", ""))
        want = os.path.join(root, rel, "Cargo.toml")
        if manifest != want:
            problems.append(f"{name}: resolved from {manifest}, expected the fork's {want}")
    return problems


def self_test() -> None:
    root = "/tmp/tacit-v2-guests/ziren-fork"

    def pkg(name, rel, source=None, base=root):
        return {"name": name, "source": source, "manifest_path": os.path.join(base, rel, "Cargo.toml")}

    good = {"packages": [pkg(n, r) for n, r in EXPECT.items()] + [{"name": "sha2", "source": "registry+x", "manifest_path": "/x/Cargo.toml"}]}
    assert check(good, root) == [], "the fork's runtime must pass"
    upstream = {"packages": [pkg(n, r, "git+https://github.com/ProjectZKM/Ziren?rev=d991994c#d991994c", "/home/u/.cargo/git/checkouts/ziren") for n, r in EXPECT.items()]}
    assert len(check(upstream, root)) == 3, "upstream's runtime must be refused, one problem each"
    elsewhere = {"packages": [pkg(n, r, None, "/home/u/ziren-fork") for n, r in EXPECT.items()]}
    assert len(check(elsewhere, root)) == 3, "a path crate outside the staged fork must be refused"
    mixed = {"packages": [pkg("zkm-zkvm", EXPECT["zkm-zkvm"]), pkg("zkm-lib", EXPECT["zkm-lib"], "git+https://github.com/ProjectZKM/Ziren#x"), pkg("zkm-primitives", EXPECT["zkm-primitives"])]}
    assert len(check(mixed, root)) == 1 and "zkm-lib" in check(mixed, root)[0]
    missing = {"packages": [pkg("zkm-lib", EXPECT["zkm-lib"]), pkg("zkm-primitives", EXPECT["zkm-primitives"])]}
    assert any("zkm-zkvm" in p for p in check(missing, root)), "a guest with no zkm-zkvm must be refused"
    twice = {"packages": good["packages"] + [pkg("zkm-zkvm", EXPECT["zkm-zkvm"], "git+https://github.com/ProjectZKM/Ziren#x")]}
    assert any("zkm-zkvm" in p for p in check(twice, root)), "both upstream's and the fork's zkm-zkvm in one guest must be refused"
    print("check-guest-runtime: self-test ok")


def main() -> None:
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    problems = check(json.load(open(sys.argv[1])), sys.argv[2])
    if problems:
        sys.exit("check-guest-runtime: the guest is not built on the fork's runtime:\n  " + "\n  ".join(problems))
    print("check-guest-runtime: the guest's zkm-zkvm, zkm-lib and zkm-primitives are the fork's")


if __name__ == "__main__":
    main()
