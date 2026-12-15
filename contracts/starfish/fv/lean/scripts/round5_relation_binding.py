#!/usr/bin/env python3
"""Bind the frozen spend identity to actual parameters and its SHA-256 literal.

This is executable source correspondence evidence, not a Lean SHA-256 theorem
or a cryptographic collision-resistance claim. Deliberate in-memory mismatches
check that the gate rejects each part of the relation/description/query link.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
STARFISH = ROOT.parents[1]
REPO = STARFISH.parents[1]
FROZEN_TACIT_COMMIT = "8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45"
P3_COMMIT = "0d803737b681774186cd283b1fd2d8e493655c82"
REVIEWED_SOURCE_HASHES = {
    "contracts/starfish/spend/src/lib.rs": "a17f6a7cd2adc1722fce3697104e53d798311a3847af4a5b0ecc578475786649",
    "contracts/starfish/spend/src/relation.rs": "5bd2bb88e7b6f1e209dd9c924b4b981ec0737e7a04a7638ba30a17f48f973c94",
    "contracts/starfish/spend/Cargo.toml": "b1bce80bc85774a2870191db742a616cf9ca0fb8168552457bde596cdd143a2d",
}
# pins.json is a release artifact that moved after the freeze, so it is checked twice, separately:
# the bytes frozen at FROZEN_TACIT_COMMIT (read through git, hashed against this constant) and the
# current file against the source-lock entry that records it for the current head.
PINS_PATH = "contracts/starfish/programs/pins.json"
FROZEN_PINS_SHA256 = "7dda810c73aaaaa89903d020faa4a300514ad781aec50f7702fe948cd9ca0d4d"


def one(pattern, text):
    found = re.findall(pattern, text, re.M)
    assert len(found) == 1, (pattern, len(found))
    return found[0]


def check_binding(lib, relation, lean_shape, lean_security, pins):
    names = ("NUM_QUERIES", "QUERY_POW_BITS", "RANDOM_CODEWORDS", "ROWS",
             "LOG_BLOWUP", "MAX_LOG_ARITY", "RHO")
    constants = {name: int(one(r"^pub const " + name + r": usize = ([0-9]+);$", lib))
                 for name in names}
    assert constants["NUM_QUERIES"] == 32, "current source query count is not 32"
    description = one(r'^pub const ID_DESCRIPTION: &str = "([^"\\]*)";$', relation)
    expected = (f"tacit-spend-v2 relation 2 split keys rho {constants['RHO']} plonky3 {P3_COMMIT} "
                f"koalabear quintic sha256 hiding {constants['RANDOM_CODEWORDS']} "
                f"rows {constants['ROWS']} blowup 2^{constants['LOG_BLOWUP']} "
                f"queries {constants['NUM_QUERIES']} pow {constants['QUERY_POW_BITS']} "
                f"arity 2^{constants['MAX_LOG_ARITY']}")
    assert description == expected, "description does not name the actual source parameters"
    literal = one(r"^    const ID: \[u8; 32\] = \[([^\]]+)\];$", relation)
    tokens = [token.strip() for token in literal.split(",") if token.strip()]
    assert len(tokens) == 32 and all(re.fullmatch(r"0x[0-9a-fA-F]{2}", t) for t in tokens)
    identity = bytes(int(token, 16) for token in tokens)
    digest = hashlib.sha256(description.encode("utf-8")).digest()
    assert identity == digest, "relation ID is not SHA-256 of the exact UTF-8 description"
    pins = json.loads(pins)
    artifact_relation_pins = {}
    for backend in ("sp1", "ziren"):
        value = pins[backend]["relation_id"]
        assert isinstance(value, str) and re.fullmatch(r"0x[0-9a-f]{64}", value), \
            f"invalid {backend}.relation_id pin"
        assert bytes.fromhex(value[2:]) == identity, f"{backend}.relation_id pin does not match the source ID"
        artifact_relation_pins[f"{backend}.relation_id"] = value
    model_queries = int(one(r"^def queries : Nat := ([0-9]+)$", lean_shape))
    assert model_queries == constants["NUM_QUERIES"], "Lean shape/source query mismatch"
    assert one(r"^def queries : Nat := ([A-Za-z0-9_.]+)$", lean_security) == "Tacit.SpendShape.queries", \
        "security query count must share the shape definition"
    return {"description": description, "description_utf8_hex": description.encode().hex(),
            "relation_id_hex": identity.hex(), "sha256_description_hex": digest.hex(),
            "artifact_relation_pins": artifact_relation_pins,
            "constants": constants, "lean_shape_queries": model_queries,
            "security_query_definition": "Tacit.SpendShape.queries"}


def git_object_type(commit):
    """Batch mode reports a missing object with exit 0; nonzero exit is a genuine Git failure."""
    return subprocess.check_output(["git", "cat-file", "--batch-check=%(objecttype)"],
                                   input=commit+"\n", cwd=REPO, text=True,
                                   stderr=subprocess.PIPE).strip()


def check_frozen_sources():
    """Mandatory reviewed hashes work without Git; Git adds object evidence.

    A missing checkout or unavailable frozen object in a shallow checkout
    never relaxes the exact current_tacit pin or any source digest. Report
    absent object evidence explicitly; actual Git read failures still fail.

    The three frozen spend sources must equal their frozen bytes. pins.json
    moved after the freeze (a release artifact), so it gets two separate
    checks: its FROZEN bytes (Git object at the frozen commit, hashed against
    FROZEN_PINS_SHA256) and its CURRENT bytes against the source-lock entry
    that records it for the current head.
    """
    lock = json.loads((ROOT/"source-lock.json").read_text())
    assert lock["current_tacit"] == FROZEN_TACIT_COMMIT, "source lock is not the frozen Round 5 commit"
    for relative, reviewed_hash in REVIEWED_SOURCE_HASHES.items():
        entries = [entry for entry in lock["sources"]
                   if entry["repository"] == "z0r0z/tacit" and entry["path"] == relative]
        assert len(entries) == 1, f"missing or ambiguous source-lock entry: {relative}"
        assert entries[0]["commit"] == FROZEN_TACIT_COMMIT, f"wrong source commit: {relative}"
        assert entries[0]["sha256"] == reviewed_hash, f"source lock differs from reviewed hash: {relative}"
        actual_hash = hashlib.sha256((REPO/relative).read_bytes()).hexdigest()
        assert actual_hash == reviewed_hash, f"frozen source SHA-256 mismatch: {relative}"
    # current-head comparison for pins.json: the recorded lock entry, the file on disk and (with Git) the blob
    pins_entries = [entry for entry in lock["sources"]
                    if entry["repository"] == "z0r0z/tacit" and entry["path"] == PINS_PATH]
    assert len(pins_entries) == 1, f"missing or ambiguous source-lock entry: {PINS_PATH}"
    pins_entry = pins_entries[0]
    assert re.fullmatch(r"[0-9a-f]{40}", pins_entry["commit"]), "pins.json lock entry has no full commit id"
    current_pins_bytes = (REPO/PINS_PATH).read_bytes()
    current_pins_sha = hashlib.sha256(current_pins_bytes).hexdigest()
    assert pins_entry["sha256"] == current_pins_sha, \
        "current pins.json differs from the source-lock entry recorded for the current head"
    metadata = REPO/".git"
    git_available = metadata.exists() or metadata.is_symlink()
    object_available = False
    compared = False
    pins_current_git = "unavailable"
    pins_frozen_git = "unavailable"
    git_evidence = "unavailable_standalone"
    frozen_pins_bytes = None
    if git_available:
        shallow = subprocess.check_output(["git", "rev-parse", "--is-shallow-repository"],
                                          cwd=REPO, text=True, stderr=subprocess.PIPE).strip()
        assert shallow in ("true", "false"), f"unexpected Git shallow-state response: {shallow!r}"
        object_type = git_object_type(FROZEN_TACIT_COMMIT)
        if object_type == "commit":
            object_available = True
            for relative in REVIEWED_SOURCE_HASHES:
                frozen = subprocess.check_output(["git", "show", f"{FROZEN_TACIT_COMMIT}:{relative}"],
                                                 cwd=REPO, stderr=subprocess.PIPE)
                assert frozen == (REPO/relative).read_bytes(), f"Git-object source mismatch: {relative}"
            # frozen pins.json bytes, read from the frozen commit, against the reviewed constant
            frozen_pins_bytes = subprocess.check_output(["git", "show", f"{FROZEN_TACIT_COMMIT}:{PINS_PATH}"],
                                                        cwd=REPO, stderr=subprocess.PIPE)
            assert hashlib.sha256(frozen_pins_bytes).hexdigest() == FROZEN_PINS_SHA256, \
                "frozen pins.json bytes differ from the reviewed frozen hash"
            pins_frozen_git = "verified_frozen_blob"
            compared = True
            git_evidence = "verified_frozen_objects"
        else:
            assert object_type == FROZEN_TACIT_COMMIT+" missing" and shallow == "true", \
                f"unexpected unavailable Git object: type={object_type!r}, shallow={shallow}"
            git_evidence = "unavailable_shallow_checkout"
        # the commit the lock records for the current pins.json: blob must equal the file when it is present
        entry_type = git_object_type(pins_entry["commit"])
        if entry_type == "commit":
            recorded = subprocess.check_output(["git", "show", f"{pins_entry['commit']}:{PINS_PATH}"],
                                               cwd=REPO, stderr=subprocess.PIPE)
            assert recorded == current_pins_bytes, "pins.json differs from the blob at its recorded commit"
            pins_current_git = "verified_recorded_blob"
        else:
            assert entry_type == pins_entry["commit"]+" missing" and shallow == "true", \
                f"unexpected unavailable pins commit: type={entry_type!r}, shallow={shallow}"
            pins_current_git = "unavailable_shallow_checkout"
    # log both comparisons; the relation identity pins must not have moved between frozen and current
    pins_comparison = {
        "frozen": {"commit": FROZEN_TACIT_COMMIT, "reviewed_sha256": FROZEN_PINS_SHA256,
                   "git_evidence": pins_frozen_git},
        "current": {"lock_entry_commit": pins_entry["commit"], "lock_entry_role": pins_entry.get("role"),
                    "lock_entry_sha256": pins_entry["sha256"], "file_sha256": current_pins_sha,
                    "git_evidence": pins_current_git},
        "file_changed_since_freeze": current_pins_sha != FROZEN_PINS_SHA256,
    }
    if frozen_pins_bytes is not None:
        frozen_pins, current_pins = json.loads(frozen_pins_bytes), json.loads(current_pins_bytes)
        pins_comparison["relation_id_pins_frozen_vs_current"] = {
            backend: {"frozen": frozen_pins[backend]["relation_id"],
                      "current": current_pins[backend]["relation_id"],
                      "equal": frozen_pins[backend]["relation_id"] == current_pins[backend]["relation_id"]}
            for backend in ("sp1", "ziren")}
    return {"current_tacit_verified": FROZEN_TACIT_COMMIT,
            "reviewed_sha256_and_source_lock_verified": True,
            "frozen_source_sha256": REVIEWED_SOURCE_HASHES,
            "pins_json_comparison": pins_comparison,
            "git_metadata_available": git_available,
            "git_frozen_object_available": object_available,
            "git_object_comparison_performed": compared,
            "git_evidence": git_evidence,
            "mode": "reviewed_hashes_plus_git_objects" if compared else
                    ("reviewed_hashes_unavailable_shallow_checkout" if git_available else
                     "reviewed_hashes_standalone")}


def run_check(write=True):
    paths = {"lib": STARFISH/"spend/src/lib.rs", "relation": STARFISH/"spend/src/relation.rs",
             "lean_shape": ROOT/"Tacit/SpendShape.lean", "lean_security": ROOT/"Tacit/SpendSecurity.lean",
             "pins": STARFISH/"programs/pins.json"}
    source_evidence = check_frozen_sources()
    texts = {key: path.read_text() for key, path in paths.items()}
    record = check_binding(**texts)
    manifest = (STARFISH/"spend/Cargo.toml").read_text()
    revisions = re.findall(r'git = "https://github.com/Plonky3/Plonky3", rev = "([0-9a-f]+)"', manifest)
    assert revisions and set(revisions) == {P3_COMMIT}, "description/dependency revision mismatch"
    rejected = []
    alterations = {
        "relation_id_byte_drift": {"relation": texts["relation"].replace("[0x43, 0xf9", "[0x42, 0xf9", 1)},
        "description_query_drift": {"relation": texts["relation"].replace("queries 32 pow", "queries 31 pow", 1)},
        "production_query_drift": {"lib": texts["lib"].replace("NUM_QUERIES: usize = 32", "NUM_QUERIES: usize = 31", 1)},
        "lean_shape_query_drift": {"lean_shape": texts["lean_shape"].replace("def queries : Nat := 32", "def queries : Nat := 31", 1)},
        "independent_security_query_literal": {"lean_security": texts["lean_security"].replace("def queries : Nat := Tacit.SpendShape.queries", "def queries : Nat := 32", 1)},
    }
    for backend in ("sp1", "ziren"):
        changed_pins = json.loads(texts["pins"])
        changed_pins[backend]["relation_id"] = "0x" + "00"*32
        alterations[f"{backend}_relation_pin_drift"] = {"pins": json.dumps(changed_pins)}
    for label, change in alterations.items():
        assert any(texts[key] != value for key, value in change.items()), label
        try:
            check_binding(**(texts | change))
        except AssertionError:
            rejected.append(label)
        else:
            raise AssertionError(f"binding guard accepted {label}")
    record.update(source_commit=FROZEN_TACIT_COMMIT, plonky3_commit=P3_COMMIT,
                  status="PASS_RELATION_DESCRIPTION_QUERY_BINDING", rejected_mismatches=rejected,
                  source_evidence=source_evidence,
                  source_sha256={str(path.relative_to(REPO)): hashlib.sha256(path.read_bytes()).hexdigest()
                                 for path in paths.values()},
                  scope="Executable source identity and parameter binding; no formal SHA-256 or cryptographic security claim.")
    if write:
        (ROOT/"validation/round5-relation-binding.json").write_text(json.dumps(record, indent=2)+"\n")
    return record


if __name__ == "__main__":
    result = run_check()
    print(f"PASS: 32-query source/model binding; SHA-256 ID {result['relation_id_hex']}; "
          f"SP1/Ziren relation pins match; {len(result['rejected_mismatches'])} deliberate mismatches rejected; "
          f"source evidence: {result['source_evidence']['mode']}.")
