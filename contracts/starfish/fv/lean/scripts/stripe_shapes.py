#!/usr/bin/env python3
"""Check a supplied shape enumeration against the stripe caps, then emit its Lean certificate.

The caps are read from the Ziren sources pinned in source-lock.json. No registry
is invented: the input, in the format of stripe-shapes.schema.json, must record
each round's packed-cell count immediately before its own next_multiple_of(2^21),
the resulting committed area, and the verifier area. Checking their equality is an
arithmetic consistency check, not a proof that a proof's areas are authenticated
or that the enumeration is complete.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess

import lock

ROOT = lock.ROOT
UNIT = 2**21
PROFILES = ("core", "compress", "wrap", "compact", "zk")
PREFIX = "crates/pcs/src/"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def natural(value, label, positive=False):
    require(type(value) is int and value >= int(positive), f"{label}: expected {'positive' if positive else 'nonnegative'} integer")
    return value


def source_caps(source_dir=None):
    """The stripe cap of each profile and the places the sources enforce it, from the locked text."""
    jagged = lock.fetch_ziren(PREFIX+"whir/jagged.rs", source_dir).decode()
    compact = lock.fetch_ziren(PREFIX+"whir/compact_params.rs", source_dir).decode()
    zk = lock.fetch_ziren(PREFIX+"whir/zk.rs", source_dir).decode()
    pcs = lock.fetch_ziren(PREFIX+"jagged_pcs.rs", source_dir).decode()

    def constant(text, name):
        found = re.search(r"pub const "+name+r": usize = (\d+);", text)
        require(found is not None, f"{name} is not declared")
        return int(found.group(1))

    caps = {"core": constant(jagged, "CORE_MAX_STRIPES"), "compress": constant(jagged, "COMPRESS_MAX_STRIPES"),
            "wrap": constant(jagged, "WRAP_MAX_STRIPES"), "compact": constant(compact, "COMPACT_MAX_STRIPES"),
            "zk": constant(zk, "ZK_MAX_STRIPES")}
    # Each profile reads its own constant, and the verifier rejects a proof past it.
    for pattern in (r"Self::Core \| Self::Shrink => CORE_MAX_STRIPES",
                    r"Self::Compress => COMPRESS_MAX_STRIPES",
                    r"Self::Wrap => WRAP_MAX_STRIPES",
                    r"Self::CompactShrink => super::compact_params::COMPACT_MAX_STRIPES",
                    r"Self::ZkCompactShrink \| Self::ZkPoseidon2 => super::zk::ZK_MAX_STRIPES"):
        require(re.search(pattern, jagged) is not None, f"max_stripes no longer reads: {pattern}")
    require(re.search(r"pub fn check_stripe_cap\(", jagged) is not None and "if total > cap {" in jagged,
            "check_stripe_cap no longer rejects a proof past the cap")
    call = pcs.index("crate::whir::jagged::check_stripe_cap(")
    require(pcs.rfind("fn ", 0, call) == pcs.rfind("fn verify_jagged_no_observe_with_profile", 0, call),
            "check_stripe_cap is not called from verify_jagged_no_observe_with_profile")
    require("if total > ZK_MAX_STRIPES {" in zk, "the zk opening no longer rejects a proof past the cap")
    return caps, {profile: True for profile in PROFILES}


def checked_registry(data, tacit, ziren, caps):
    require(type(data.get("schema_version")) is int and data["schema_version"] == 1,
            "schema_version must be integer 1")
    require(data.get("tacit_commit") == tacit, "Tacit revision mismatch")
    require(data.get("ziren_commit") == ziren, "Ziren revision mismatch")
    enumeration = data.get("enumeration", {})
    for key in ("source_path", "command", "coverage_statement"):
        require(isinstance(enumeration.get(key), str) and enumeration[key].strip(), f"enumeration.{key} is required")
    require(enumeration.get("revision") == ziren, "enumerator must be pinned to the declared Ziren revision")
    require(re.fullmatch(r"[0-9a-f]{64}", enumeration.get("stdout_sha256", "")) is not None,
            "enumeration.stdout_sha256 must identify the unedited enumerator output")
    shapes = data.get("shapes")
    require(isinstance(shapes, list) and shapes, "empty or missing shape registry")
    seen, checked, maxima = set(), [], {p: None for p in caps}
    for shape in shapes:
        name, profile = shape.get("id"), shape.get("profile")
        require(isinstance(name, str) and re.fullmatch(r"[A-Za-z0-9_:/.-]+", name) is not None,
                "shape id must use ASCII letters, digits, underscore, colon, slash, dot, or hyphen")
        require(name not in seen, f"duplicate shape id: {name}")
        seen.add(name)
        require(profile in caps, f"{name}: unknown profile")
        require(shape.get("log_stacking_height") == 21, f"{name}: stacking height must be 21")
        rounds = shape.get("rounds")
        require(isinstance(rounds, list) and rounds, f"{name}: empty round vector")
        require(rounds[-1].get("role") == "main", f"{name}: main round must be last, after preceding_rounds")
        require(all(r.get("role") != "main" for r in rounds[:-1]), f"{name}: main round must occur once")
        areas, cells = [], []
        for index, rd in enumerate(rounds):
            label = f"{name}/round/{index}"
            require(isinstance(rd.get("role"), str) and rd["role"], f"{label}: round role required")
            raw = natural(rd.get("packed_cells_before_stripe_padding"), label+"/packed_cells", positive=True)
            area = natural(rd.get("committed_area"), label+"/committed_area", positive=True)
            declared = natural(rd.get("verifier_area"), label+"/verifier_area", positive=True)
            expected = ((raw+UNIT-1)//UNIT)*UNIT
            require(area == expected, f"{label}: area is not the per-round next_multiple_of(2^21)")
            require(area == declared, f"{label}: committed/verifier area mismatch")
            require(area % UNIT == 0, f"{label}: partial stripe")
            # Any emitted 64-bit usize input and its sum must fit; this does not
            # establish that every runtime addition uses checked arithmetic.
            require(area <= 2**64-1, f"{label}: area exceeds 64-bit usize")
            areas.append(area)
            cells.append(raw)
        require(sum(areas) <= 2**64-1, f"{name}: summed areas exceed 64-bit usize")
        total = sum(area >> 21 for area in areas)
        require(total == sum(areas) >> 21, f"{name}: unexpected alignment inconsistency")
        require(total <= caps[profile], f"{name}: {total} stripes exceeds {profile} cap {caps[profile]}")
        maxima[profile] = max(maxima[profile] or 0, total)
        checked.append({"id": name, "profile": profile, "round_areas": areas,
                        "packed_cells": cells, "total_stripes": total, "cap": caps[profile]})
    require(all(maxima[p] is not None for p in caps), "enumeration must cover all five named profiles")
    return checked, maxima


def lean_certificate(checked):
    lines = ["import Tacit.StripeBounds", "", "namespace Tacit.SuppliedStripeRegistry",
             "open Tacit.StripeBounds", "", "def suppliedShapes : List Shape := ["]
    for i, shape in enumerate(checked):
        areas = ",".join(map(str, shape["round_areas"]))
        end = "," if i+1 < len(checked) else "]"
        lines.append(f'  ⟨"{shape["id"]}",.{shape["profile"]},[{areas}]⟩{end}')
    lines += ["", "theorem supplied_shapes_satisfy_cap_certificate :",
              "    registryCertificate suppliedShapes = true := by decide", "",
              "-- Completeness and area authentication remain external premises.",
              "end Tacit.SuppliedStripeRegistry", ""]
    return "\n".join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", nargs="?", type=Path)
    parser.add_argument("--tacit-commit", default=lock.current_tacit())
    parser.add_argument("--ziren-commit", default=lock.commit_of(lock.ZIREN))
    parser.add_argument("--source-dir", type=Path, help="a Ziren checkout (or snapshot) laid out like the repository")
    parser.add_argument("--lean", action="store_true", help="compile the emitted registry certificate")
    args = parser.parse_args()
    if args.registry is None:
        print("PENDING: no shape enumeration supplied; no actual shape-cap claim made.")
        raise SystemExit(2)
    for sha in (args.tacit_commit, args.ziren_commit):
        require(re.fullmatch(r"[0-9a-f]{40}", sha) is not None, "full 40-hex source revisions required")
    caps, runtime_cap_checks = source_caps(args.source_dir)
    raw = args.registry.read_bytes()
    data = json.loads(raw)
    checked, maxima = checked_registry(data, args.tacit_commit, args.ziren_commit, caps)
    certificate = ROOT/"validation/stripe-registry.lean"
    certificate.write_text(lean_certificate(checked))
    if args.lean:
        lake = shutil.which("lake") or str(Path.home()/".elan/bin/lake")
        result = subprocess.run([lake, "build", "Tacit.StripeBounds"], cwd=ROOT, capture_output=True, text=True)
        log = result.stdout+result.stderr
        if result.returncode == 0:
            result = subprocess.run([lake, "env", "lean", str(certificate)], cwd=ROOT, capture_output=True, text=True)
            log += result.stdout+result.stderr
        (ROOT/"validation/stripe-registry-lean.log").write_text(lock.scrub(log))
        require(result.returncode == 0, "Lean rejected supplied shape certificate; see validation log")
    status = {"status": "PASS_SUPPLIED_ARITHMETIC", "tacit_commit": args.tacit_commit,
              "ziren_commit": args.ziren_commit, "registry_sha256": hashlib.sha256(raw).hexdigest(),
              "shape_count": len(checked), "per_profile_maxima": maxima, "caps": caps,
              "runtime_cap_checks_in_source": runtime_cap_checks,
              "shapes": checked, "lean_certificate_rechecked": args.lean,
              "registry_completeness_proved": False, "runtime_area_authentication_proved": False,
              "native_cap_enforcement_verified_by_this_checker": False,
              "scope": "Pinned supplied enumeration arithmetic and area consistency only; runtime coverage is a separate premise."}
    (ROOT/"validation/stripe-registry.json").write_text(json.dumps(status, indent=2)+"\n")
    print(f"PASS: {len(checked)} supplied shapes satisfy per-round padding, area consistency, and all five caps.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, json.JSONDecodeError) as error:
        raise SystemExit(f"FAIL: {error}")
