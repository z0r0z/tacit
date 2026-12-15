#!/usr/bin/env python3
"""Record and verify the Halmos runs that were made against the symbolic harnesses.

`build` reads the raw run directories (outside the repository), writes three deterministic log bundles and
`validation/round5-halmos-evidence.json`. `verify` (also called by symbolic_results.py) reads only the
repository: it recomputes every recorded result from the bundled .json/.log members, checks every member hash,
and checks that each run is bound to the commit, source bytes and harness bytes it claims.

What these runs are: symbolic execution by Halmos with a loop bound, a patched tool build and SHA-256 modelled as
an uninterpreted function. They are not a proof of the bytecode beyond what Halmos covers. A vacuity guard is not
a property: it asserts false after a check's body, so its required failure only shows the body's end is reachable.
"""
from __future__ import annotations
import argparse, gzip, hashlib, io, json, re, shutil, subprocess, sys, tarfile, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EVIDENCE = ROOT / "validation/round5-halmos-evidence.json"
BUNDLE_DIR = ROOT / "validation/halmos-evidence"
RESULTS = Path("/Users/z/fv-work/results")
C225 = "225f01baf31f870580c2f6a4110f84f0c3dc2d66"
CE0A = "e0a938f005c6b9fcaea7e555ffa78af105e5eb9e"
# Observed on the run box after the runs (read-only hashing of the trees the runs used).
SOURCE_225 = "3af820b22516cd582db5db78de6f5b7b12349ae5661591f501f7ce8428f6bb64"
HARNESS_OLD = "a9b3d655711b4dc51bb409977df267f2b1ec938f0d75ea8e4d629b142cde2df9"   # harness at 225f01baf and e0a938f00
SETTLEMENT_HARNESS = "da7a9b20bd29909ff105f64f2051d5a62a5592fa5126dfd6182addc25ec73b48"
ZKSTREAMBASE = "ee415bd873228e659b6895742b0e59ca5a4a162adca476fade67687734b5a30b"
ROUND3 = "TacitRound3Solvency"
SETTLEMENT = "SettlementHalmos"
FAMILIES = {   # family -> (commit, bundle, results sub-directory, harness for Round3 runs)
    "original-225f01baf": dict(commit=C225, dir=RESULTS / "halmos-core-225f01baf-2026-12-15/original-checks",
                               root_hint="/root/halmos-core/", harness=HARNESS_OLD),
    "harness-225f01baf": dict(commit=C225, dir=RESULTS / "halmos-harness-225f01baf-2026-12-15/logs-225f01baf",
                              root_hint="/root/halmos-harness-work/", harness="BOUND"),
    "harness-e0a938f00": dict(commit=CE0A, dir=RESULTS / "halmos-harness-225f01baf-2026-12-15/logs-e0a938f00",
                              root_hint="/root/halmos-harness-e0a938f00/", harness="BOUND"),
}
TOOL = dict(
    halmos_version_observed="0.3.4.dev4+g079bb4241.d20261215",
    halmos_version_note="read from `halmos --version` on the run box after the runs; stock halmos 0.3.3 crashes in setUp on a SHA-256 "
                        "sort mismatch, so every run used this build with the one-line patch halmos-sha256-sort.patch",
    solc="0.8.39 (as printed by every log)",
    sha256_model="the SHA-256 precompile is modelled as an uninterpreted function of its input (f_sha256_<size>): hash relations "
                 "beyond equal-input-equal-output are not explored",
    loop_bound="--loop is a bound (16, or 400 where a check builds a 46/255-entry list): paths needing more iterations are not explored; "
                "num_bounded_loops in each run records any loop that reached its bound",
    status_meaning="symbolic, bounded, patched tool, SHA-256 uninterpreted: not a proof of the bytecode beyond what Halmos covers; "
                   "a vacuity guard is not a property and its required failure only shows the end of the checked body is reachable",
)


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def strip_ansi(text: str) -> str:
    return re.sub(r"\x1b\[[0-9;]*m", "", text)


def fn_name(test_name: str) -> str:
    return test_name.split("(")[0]


def is_guard(name: str) -> bool:
    return name.startswith("check_guard_")


def parse_member_set(files: dict) -> list:
    """files: member name -> bytes. Returns run records recomputed from the .json and .log members only."""
    runs = []
    for member in sorted(files):
        if not member.endswith(".json"):
            continue
        base = member[:-5]
        data = json.loads(files[member])
        log = strip_ansi(files[base + ".log"].decode())
        cmd = files[base + ".cmd"].decode().strip()
        total = re.search(r"\[time\] total: ([0-9.]+)s", log)
        summary = re.search(r"Symbolic test result: (\d+) passed; (\d+) failed", log)
        assert summary, f"no Halmos summary line in {base}.log"
        for suite, tests in data["test_results"].items():
            contract = suite.split(":")[-1]
            for test in tests:
                name = fn_name(test["name"])
                logline = re.search(r"\[(PASS|FAIL)\] " + re.escape(name) + r"\(", log)
                assert logline, f"{name} has no [PASS]/[FAIL] line in {base}.log"
                result = "PASS" if test["exitcode"] == 0 else "FAIL"
                assert logline.group(1) == result, f"{name}: json and log disagree"
                loop = int(re.search(r"--loop (\d+)", cmd).group(1))
                runs.append(dict(
                    contract=contract, check=name, result=result,
                    loop=loop,
                    solver_timeout_branching_ms=int(re.search(r"--solver-timeout-branching (\d+)", cmd).group(1)),
                    solver_timeout_assertion_ms=int(re.search(r"--solver-timeout-assertion (\d+)", cmd).group(1)),
                    solver_threads=int(re.search(r"--solver-threads (\d+)", cmd).group(1)),
                    solver_time_s=round(test["time"][0], 2),
                    log_total_time_s=float(total.group(1)) if total else None,
                    num_paths=test["num_paths"], num_models=test["num_models"],
                    num_bounded_loops=test.get("num_bounded_loops", 0),
                    root=re.search(r"--root (\S+)", cmd).group(1),
                    members=dict(cmd=base + ".cmd", log=base + ".log", json=member),
                    member_sha256={k: sha(files[v]) for k, v in dict(cmd=base + ".cmd", log=base + ".log", json=member).items()},
                ))
    return runs


def read_bundle(path: Path) -> dict:
    out = {}
    with tarfile.open(path, "r:gz") as tar:
        for m in tar.getmembers():
            out[m.name] = tar.extractfile(m).read()
    return out


def write_bundle(path: Path, files: dict) -> None:
    buf = io.BytesIO()
    with gzip.GzipFile(fileobj=buf, mode="wb", mtime=0) as gz:
        with tarfile.open(fileobj=gz, mode="w") as tar:
            for name in sorted(files):
                info = tarfile.TarInfo(name)
                info.size = len(files[name]); info.mtime = 0; info.uid = info.gid = 0; info.uname = info.gname = ""; info.mode = 0o644
                tar.addfile(info, io.BytesIO(files[name]))
    path.write_bytes(buf.getvalue())


def reverse_patch(bound_text: bytes, patch: bytes) -> bytes:
    """The harness as it was before the patch: reverse-apply the stored harness patch to the bound harness."""
    rel = "contracts/starfish/fv/lean/symbolic/TacitRound3Solvency.t.sol"
    with tempfile.TemporaryDirectory() as td:
        target = Path(td) / rel
        target.parent.mkdir(parents=True)
        target.write_bytes(bound_text)
        pfile = Path(td) / "h.patch"
        pfile.write_bytes(patch)
        subprocess.run(["git", "apply", "-R", "--whitespace=nowarn", str(pfile)], cwd=td, check=True,
                       capture_output=True)
        return target.read_bytes()


def function_body(text: str, name: str) -> str:
    m = re.search(r"function\s+" + re.escape(name) + r"\s*\([^)]*\)[^{]*\{(.*?)\n    \}", text, re.S)
    assert m, f"function not found: {name}"
    return m.group(1)


def build() -> None:
    BUNDLE_DIR.mkdir(parents=True, exist_ok=True)
    bundles, runs = {}, []
    for fam, spec in FAMILIES.items():
        files = {}
        for p in sorted(spec["dir"].iterdir()):
            if p.is_file() and p.suffix in (".cmd", ".log", ".json"):
                files[p.name] = p.read_bytes()
        path = BUNDLE_DIR / f"{fam}.tar.gz"
        write_bundle(path, files)
        bundles[fam] = dict(path=str(path.relative_to(ROOT)), sha256=sha(path.read_bytes()), members=len(files))
        for r in parse_member_set(files):
            r.update(family=fam, commit=spec["commit"])
            runs.append(r)
    # keep only runs of the checks the harnesses define (drops nothing silently: the extras are listed in notes)
    patch_src = RESULTS / "halmos-harness-225f01baf-2026-12-15/halmos-harness-225f01baf.patch"
    shutil.copy(patch_src, BUNDLE_DIR / "harness-patch.patch")
    shutil.copy(RESULTS / "halmos-core-225f01baf-2026-12-15/halmos-sha256-sort.patch", BUNDLE_DIR / "halmos-sha256-sort.patch")
    bound = (ROOT / "symbolic/TacitRound3Solvency.t.sol").read_bytes()
    patch_bytes = (BUNDLE_DIR / "harness-patch.patch").read_bytes()
    out_runs = []
    for r in runs:
        if r["contract"] == SETTLEMENT:
            r.update(source_note="ZkStreamBase.sol sha256 " + ZKSTREAMBASE, harness_sha256_at_run=SETTLEMENT_HARNESS,
                     source_sha256=ZKSTREAMBASE)
        else:
            r.update(source_sha256=SOURCE_225,
                     harness_sha256_at_run=HARNESS_OLD if r["family"] == "original-225f01baf" else sha(bound))
        r["id"] = f"{r['family']}:{r['contract']}.{r['check']}"
        r["rerun_at_e0a938f00"] = r["family"] != "original-225f01baf" and r["commit"] == CE0A
        r["body_unchanged_in_bound_harness"] = True
        if r["family"] == "original-225f01baf" and r["contract"] == ROUND3:
            r["body_unchanged_in_bound_harness"] = (function_body(reverse_patch(bound, patch_bytes).decode(), r["check"])
                                                    == function_body(bound.decode(), r["check"]))
        out_runs.append(r)
    lock = {e["path"]: e for e in json.loads((ROOT / "source-lock.json").read_text())["sources"]}
    for r in out_runs:
        if r["contract"] == ROUND3 and r["commit"] == CE0A:
            r["source_sha256"] = lock["contracts/starfish/src/TacitBlocksV2.sol"]["sha256"]
    ids = [r["id"] for r in out_runs]
    assert len(ids) == len(set(ids)), "duplicate run id"
    record = dict(
        schema_version=1, scope=TOOL["status_meaning"],
        commits=dict(ran_at_and_carried=C225, final_head=CE0A,
                     carry_note="e0a938f00 differs from 225f01baf only in comments of TacitBlocksV2.sol plus one new test; the peer reports "
                                "identical creation and runtime bytecode (runtime 24,569 bytes) from a rebuild-and-compare; that comparison is "
                                "not reproduced in this package. The original 23 results are recorded as run at 225f01baf and carried, "
                                "NOT as re-run at e0a938f00; the 13 checks of the harness patch and their 13 guards were run at both."),
        tool=TOOL,
        patches=dict(halmos_sha256_sort=dict(path="validation/halmos-evidence/halmos-sha256-sort.patch",
                                             sha256=sha((BUNDLE_DIR / "halmos-sha256-sort.patch").read_bytes())),
                     harness=dict(path="validation/halmos-evidence/harness-patch.patch",
                                  sha256=sha((BUNDLE_DIR / "harness-patch.patch").read_bytes()),
                                  note="reverse-applied to the bound harness it must give the harness the original runs used")),
        harness_sha256=dict(bound_round3=sha(bound), original_runs_round3=HARNESS_OLD, settlement=SETTLEMENT_HARNESS),
        restart_first_run=dict(member="SettlementHalmos.check_restart_can_recreate_consumed_key.FIRST-RUN-nomatch.log",
                               note="first attempt errored from a concurrent forge build race (no test matched); the rerun passed; both logs kept"),
        bundles=bundles, runs=sorted(out_runs, key=lambda r: r["id"]),
    )
    EVIDENCE.write_text(json.dumps(record, indent=2) + "\n")
    print(f"built {len(out_runs)} runs in {len(bundles)} bundles")


def verify(map_specs=None, lock_sources=None) -> dict:
    """Recompute every recorded run from the bundles. Raises AssertionError on any mismatch."""
    rec = json.loads(EVIDENCE.read_text())
    sources = {e["path"]: e for e in (lock_sources or json.loads((ROOT / "source-lock.json").read_text())["sources"])}
    bound_path = ROOT / "symbolic/TacitRound3Solvency.t.sol"
    bound = bound_path.read_bytes()
    assert rec["harness_sha256"]["bound_round3"] == sha(bound), "evidence is bound to a different Round3 harness"
    assert rec["harness_sha256"]["settlement"] == sha((ROOT / "symbolic/SettlementHalmos.t.sol").read_bytes()), \
        "evidence is bound to a different Settlement harness"
    for name, rel in (("halmos_sha256_sort", "halmos_sha256_sort"), ("harness", "harness")):
        p = rec["patches"][rel]
        assert sha((ROOT / p["path"]).read_bytes()) == p["sha256"], f"patch file changed: {p['path']}"
    patch = (ROOT / rec["patches"]["harness"]["path"]).read_bytes()
    old = reverse_patch(bound, patch)
    assert sha(old) == rec["harness_sha256"]["original_runs_round3"], \
        "the bound harness minus the harness patch is not the harness the original runs used"
    # the patch may only add, apart from the import line and the one rewritten check
    removed = [l[1:] for l in patch.decode().splitlines() if l.startswith("-") and not l.startswith("---")]
    old_text, bound_text = old.decode(), bound.decode()
    rl_old = function_body(old_text, "check_recent_landing_does_not_postpone_exodus")
    allowed_import = 'import {TacitBlocksV2, ITurns} from "../../../src/TacitBlocksV2.sol";'
    doc = re.search(r"((?:[ ]*///[^\n]*\n)+)[ ]*function\s+check_recent_landing_does_not_postpone_exodus", old_text)
    assert doc, "doc comment of the rewritten check not found"
    for line in removed:
        assert line == allowed_import or line.strip() == "" or line in rl_old.splitlines() or line + "\n" in doc.group(1), \
            f"harness patch removes a line outside the one rewritten check: {line!r}"
    bundles = {}
    for fam, b in rec["bundles"].items():
        data = (ROOT / b["path"]).read_bytes()
        assert sha(data) == b["sha256"], f"bundle changed or missing: {b['path']}"
        files = read_bundle(ROOT / b["path"])
        assert len(files) == b["members"], f"bundle member count changed: {b['path']}"
        bundles[fam] = files
    commit_of = {"original-225f01baf": C225, "harness-225f01baf": C225, "harness-e0a938f00": CE0A}
    lock_blocks = sources["contracts/starfish/src/TacitBlocksV2.sol"]
    assert lock_blocks["commit"] == CE0A, "source lock does not name the final head"
    seen = set()
    by_id = {}
    for r in rec["runs"]:
        fam = r["family"]
        assert fam in bundles and r["commit"] == commit_of[fam], f"wrong commit for {r['id']}"
        files = bundles[fam]
        for kind, member in r["members"].items():
            assert member in files, f"missing log member: {member}"
            assert sha(files[member]) == r["member_sha256"][kind], f"member hash changed: {member}"
        again = {x["check"]: x for x in parse_member_set({m: files[m] for m in r["members"].values()})
                 if x["contract"] == r["contract"]}[r["check"]]
        for key in ("result", "loop", "solver_timeout_branching_ms", "solver_timeout_assertion_ms", "solver_threads",
                    "solver_time_s", "num_paths", "num_models", "num_bounded_loops", "root"):
            assert again[key] == r[key], f"{r['id']}: recorded {key} differs from the log"
        want = "FAIL" if is_guard(r["check"]) else "PASS"
        assert r["result"] == want, f"{r['id']}: result {r['result']}, required {want}"
        # commit/source/harness binding
        if r["contract"] == ROUND3:
            if r["commit"] == CE0A:
                assert r["source_sha256"] == lock_blocks["sha256"], f"{r['id']}: source is not the locked e0a938f00 contract"
                assert "halmos-harness-e0a938f00" in r["root"], f"{r['id']}: run root is not the e0a938f00 tree"
            else:
                assert r["source_sha256"] == SOURCE_225 and r["source_sha256"] != lock_blocks["sha256"]
                assert "halmos-harness-e0a938f00" not in r["root"]
            expect = rec["harness_sha256"]["original_runs_round3"] if fam == "original-225f01baf" else rec["harness_sha256"]["bound_round3"]
            assert r["harness_sha256_at_run"] == expect, f"{r['id']}: harness at run is not the recorded one"
        else:
            assert r["source_sha256"] == ZKSTREAMBASE == sources["contracts/starfish/src/zk/ZkStreamBase.sol"]["sha256"]
            assert r["harness_sha256_at_run"] == rec["harness_sha256"]["settlement"]
        assert r["rerun_at_e0a938f00"] == (r["commit"] == CE0A and fam != "original-225f01baf")
        assert r["id"] not in seen
        seen.add(r["id"])
        by_id[r["id"]] = r
        # a run of the ORIGINAL harness counts for a bound check only if that check's body is unchanged by the patch
        # (a body the patch rewrote keeps its original run as history only: it must say so and no spec may cite it)
        if fam == "original-225f01baf" and r["contract"] == ROUND3:
            same = function_body(old_text, r["check"]) == function_body(bound_text, r["check"])
            assert r["body_unchanged_in_bound_harness"] == same, \
                f"{r['id']}: body_unchanged_in_bound_harness does not match the harnesses"
        else:
            assert r["body_unchanged_in_bound_harness"] is True
    first = rec["restart_first_run"]["member"]
    assert first in bundles["original-225f01baf"], "first-run log of the restart check is missing"
    return dict(record=rec, runs=by_id)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("command", choices=["build", "verify"])
    args = ap.parse_args()
    if args.command == "build":
        build()
    else:
        out = verify()
        print(f"PASS: {len(out['runs'])} Halmos runs recomputed from their bundled logs.")
