#!/usr/bin/env python3
"""Bind the spend relation identity to the actual parameters and to its SHA-256 literal.

The relation ID in spend/src/relation.rs must be the SHA-256 of its own description string,
the description must name the parameters spend/src/lib.rs really has and the Plonky3 revision
the manifest pins, programs/pins.json must carry that ID for both backends, and the Lean
shape model must use the same query count. This is executable source correspondence
evidence, not a Lean SHA-256 theorem or a collision-resistance claim. Deliberate in-memory
mismatches check that the gate rejects each part of the link.

Every source must be the byte-exact file source-lock.json pins. pins.json is read from the
working tree and hashed there; nothing about it is hard-coded.
"""
from __future__ import annotations

import hashlib
import json
import re
import subprocess

import lock as source_lock

ROOT = source_lock.ROOT
REPO = source_lock.REPO
SPEND_LIB = "contracts/starfish/spend/src/lib.rs"
SPEND_RELATION = "contracts/starfish/spend/src/relation.rs"
SPEND_MANIFEST = "contracts/starfish/spend/Cargo.toml"
PINS_PATH = "contracts/starfish/programs/pins.json"
LEAN_SHAPE = "Tacit/SpendShape.lean"
LEAN_SECURITY = "Tacit/SpendSecurity.lean"
PINNED = (SPEND_LIB, SPEND_RELATION, SPEND_MANIFEST, PINS_PATH)


def one(pattern, text):
    found = re.findall(pattern, text, re.M)
    assert len(found) == 1, (pattern, len(found))
    return found[0]


def check_binding(lib, relation, lean_shape, lean_security, pins, plonky3):
    names = ("NUM_QUERIES", "QUERY_POW_BITS", "RANDOM_CODEWORDS", "ROWS",
             "LOG_BLOWUP", "MAX_LOG_ARITY", "RHO")
    constants = {name: int(one(r"^pub const " + name + r": usize = ([0-9]+);$", lib))
                 for name in names}
    assert constants["NUM_QUERIES"] == 32, "current source query count is not 32"
    description = one(r'^pub const ID_DESCRIPTION: &str = "([^"\\]*)";$', relation)
    expected = (f"tacit-spend-v2 relation 2 split keys rho {constants['RHO']} plonky3 {plonky3} "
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


def git_blob_evidence(commit, path, data):
    """Compare the working bytes with the blob at the pinned commit when Git has it.

    The digest check never depends on Git. A shallow checkout lacks most pinned commits:
    that is reported, never counted as a pass of the Git comparison. Real Git failures raise."""
    metadata = REPO/".git"
    if not (metadata.exists() or metadata.is_symlink()):
        return "no_git_metadata"
    shallow = subprocess.check_output(["git", "rev-parse", "--is-shallow-repository"],
                                      cwd=REPO, text=True, stderr=subprocess.PIPE).strip()
    assert shallow in ("true", "false"), f"unexpected Git shallow-state response: {shallow!r}"
    object_type = git_object_type(commit)
    if object_type == "commit":
        blob = subprocess.check_output(["git", "show", f"{commit}:{path}"], cwd=REPO,
                                       stderr=subprocess.PIPE)
        assert blob == data, f"{path} differs from its blob at the pinned commit {commit}"
        return "blob_verified"
    assert object_type == commit+" missing" and shallow == "true", \
        f"unexpected unavailable Git object: type={object_type!r}, shallow={shallow}"
    return "shallow_checkout_object_missing"


def check_pinned_sources():
    """Each source this check reads must be the pinned bytes; returns evidence for the report."""
    pinned, git = {}, {}
    for path in PINNED:
        item = source_lock.entry(source_lock.TACIT, path)
        assert re.fullmatch(r"[0-9a-f]{40}", item["commit"]), f"{path}: lock entry has no full commit id"
        data = (REPO/path).read_bytes()
        assert hashlib.sha256(data).hexdigest() == item["sha256"], \
            f"{path} differs from the source lock; run scripts/repin.py after review"
        git[path] = git_blob_evidence(item["commit"], path, data)
        pinned[path] = {"commit": item["commit"], "sha256": item["sha256"]}
    return pinned, git


def run_check(write=True):
    pinned, git = check_pinned_sources()
    plonky3 = source_lock.commit_of(source_lock.PLONKY3)
    paths = {"lib": REPO/SPEND_LIB, "relation": REPO/SPEND_RELATION,
             "lean_shape": ROOT/LEAN_SHAPE, "lean_security": ROOT/LEAN_SECURITY,
             "pins": REPO/PINS_PATH}
    texts = {key: path.read_text() for key, path in paths.items()}
    record = check_binding(**texts, plonky3=plonky3)
    manifest = (REPO/SPEND_MANIFEST).read_text()
    revisions = re.findall(r'git = "https://github.com/Plonky3/Plonky3", rev = "([0-9a-f]+)"', manifest)
    assert revisions and set(revisions) == {plonky3}, "description/dependency revision mismatch"
    queries = record["constants"]["NUM_QUERIES"]
    first_byte = one(r"^    const ID: \[u8; 32\] = \[(0x[0-9a-fA-F]{2})", texts["relation"])
    other_byte = "0x00" if first_byte.lower() != "0x00" else "0x01"
    rejected = []
    alterations = {
        "relation_id_byte_drift": {"relation": texts["relation"].replace(
            f"const ID: [u8; 32] = [{first_byte}", f"const ID: [u8; 32] = [{other_byte}", 1)},
        "description_query_drift": {"relation": texts["relation"].replace(
            f"queries {queries} pow", f"queries {queries - 1} pow", 1)},
        "production_query_drift": {"lib": texts["lib"].replace(
            f"NUM_QUERIES: usize = {queries}", f"NUM_QUERIES: usize = {queries - 1}", 1)},
        "lean_shape_query_drift": {"lean_shape": texts["lean_shape"].replace(
            f"def queries : Nat := {queries}", f"def queries : Nat := {queries - 1}", 1)},
        "independent_security_query_literal": {"lean_security": texts["lean_security"].replace(
            "def queries : Nat := Tacit.SpendShape.queries", f"def queries : Nat := {queries}", 1)},
    }
    for backend in ("sp1", "ziren"):
        changed_pins = json.loads(texts["pins"])
        changed_pins[backend]["relation_id"] = "0x" + "00"*32
        alterations[f"{backend}_relation_pin_drift"] = {"pins": json.dumps(changed_pins)}
    for label, change in alterations.items():
        assert any(texts[key] != value for key, value in change.items()), label
        try:
            check_binding(**(texts | change), plonky3=plonky3)
        except AssertionError:
            rejected.append(label)
        else:
            raise AssertionError(f"binding guard accepted {label}")
    record.update(source_commit=source_lock.current_tacit(), plonky3_commit=plonky3,
                  status="PASS_RELATION_DESCRIPTION_QUERY_BINDING", rejected_mismatches=rejected,
                  pinned_sources=pinned,
                  source_sha256={str(path.relative_to(REPO)): hashlib.sha256(path.read_bytes()).hexdigest()
                                 for path in paths.values()},
                  scope="Executable source identity and parameter binding; no formal SHA-256 or cryptographic security claim.")
    if write:
        (ROOT/"validation/relation-binding.json").write_text(json.dumps(record, indent=2)+"\n")
    return record | {"git_comparison": git}


if __name__ == "__main__":
    result = run_check()
    states = ", ".join(sorted(set(result["git_comparison"].values())))
    print(f"PASS: {result['constants']['NUM_QUERIES']}-query source/model binding; "
          f"SHA-256 ID {result['relation_id_hex']}; SP1/Ziren relation pins match; "
          f"{len(result['rejected_mismatches'])} deliberate mismatches rejected; "
          f"{len(PINNED)} sources are the pinned bytes; Git comparison: {states}.")
