#!/usr/bin/env python3
"""Non-vacuity: each mutant breaks one property of TacitBlocksV2 in a copy (fv/adversarial/mut/, removed afterwards; src/ is never
touched) and the adversarial suite (or a Halmos check) must fail on it.

Usage, from contracts/starfish:  python3 fv/adversarial/mutate.py [ids...]
Env: FV_RUNS, FV_DEPTH (invariant runs and depth, default 256 x 100), FV_HALMOS (a halmos binary: also run the Halmos
checks on each mutant that names one).
"""
import os, pathlib, re, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parents[2]  # contracts/starfish
SRC = ROOT / "src/TacitBlocksV2.sol"
MUT_DIR = ROOT / "fv/adversarial/mut"
MUT = MUT_DIR / "TacitBlocksV2Mut.sol"

# id, property, the exact text in src, its replacement, the Halmos check that must fail too (or None)
MUTANTS = [
    ("M01", "C1", "            inChain[asset] -= out;\n            owed[asset][address(uint160(to))] += out * UNIT;\n            totalOwed[asset] += out * UNIT;\n        }\n        _migrate(",
     "            owed[asset][address(uint160(to))] += out * UNIT;\n            totalOwed[asset] += out * UNIT;\n        }\n        _migrate(", None),
    ("M02", "C7", "        owed[asset][to] = 0;\n", "", "check_withdraw_pays_exactly_once"),
    ("M03", "C3", "            if (!IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i])) revert BadProof(i);",
     "            IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i]);", "check_land_needs_every_verifier"),
    ("M04", "C4", "        if (i == 0 && !stuck()) revert NotStuck();\n", "", None),
    ("M05", "C4", "    function scheduleDrop(uint8 i) external onlyGovernance {", "    function scheduleDrop(uint8 i) external {",
     "check_governance_only"),
    ("M06", "C5", "done - queueDone - skip < MAX_FORCED) revert QueueOverdue();", "done - queueDone - skip < 0) revert QueueOverdue();", None),
    ("M07", "C5", "skip > done - queueDone || t < uint256(lastLanded) + wait ||", "skip > done - queueDone ||", None),
    ("M08", "C13", "        if (b.to != address(0) && t >= b.committedAt) revert AlreadyBound();\n", "", None),
    ("M09", "C13", "        exited[nf] = true;\n", "", None),
    ("M10", "C6", "            if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale(asset, shareCount, amount) && !_pastCaps(asset, amount)) {\n                revert TooSoon();\n            }\n",
     "", "check_reclaim_waits"),
    ("M11", "C8", "* UNIT + totalOwed[TAC_ASSET];\n        switchingSupply = supply;", "* UNIT + totalOwed[TAC_ASSET] + 1;\n        switchingSupply = supply;", None),
    ("M12", "C12", "        if (_deadEnd(to)) revert BadAddress(0);\n        uint256 amount = owed[asset][to];", "        uint256 amount = owed[asset][to];",
     "check_withdraw_never_to_a_dead_end"),
    ("M13", "C12", "        if (locked) revert Reentered();\n", "", None),
    ("M14", "C1", "        if (units > inChain[asset]) revert Insolvent();\n        inChain[asset] -= units;\n", "", None),
    ("M15", "C13", "            block.timestamp < uint256(lastLanded) + EXODUS_AFTER || queueDone >= queued\n",
     "            block.timestamp < uint256(lastLanded) + EXODUS_AFTER\n", None),
    ("M16", "C2", "            if (held > _capIn(capsThen, asset)) revert OverCap();\n", "", None),
    ("M17", "C1", "        totalOwed[asset] -= amount;\n        _pay(asset, to, amount);", "        _pay(asset, to, amount);",
     "check_withdraw_keeps_solvency"),
    ("M18", "C1", "        pendingIn[asset] = pendingIn[asset] + amount;\n        pending[key]", "        pendingIn[asset] = pendingIn[asset] + amount + 1;\n        pending[key]",
     "check_deposit_keeps_solvency"),
    ("M19", "C4", "        capsFrom = uint40(block.timestamp);\n", "        capsFrom = uint40(block.timestamp);\n        inChain[ETH_ASSET] = 0;\n",
     "check_governance_moves_nothing"),
]


def write_mutant(old, new):
    text = SRC.read_text()
    if text.count(old) != 1:
        raise SystemExit(f"mutation text found {text.count(old)} times: {old!r}")
    text = text.replace(old, new).replace('from "./TacitV2Hasher.sol"', 'from "../../../src/TacitV2Hasher.sol"')
    MUT_DIR.mkdir(parents=True, exist_ok=True)
    MUT.write_text(text)


def run(cmd, env):
    t = time.time()
    p = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr, time.time() - t


def main():
    want = set(sys.argv[1:])
    # forge collects tests (and compiles the mutant) from fv/adversarial; Halmos builds the default layout
    env = dict(os.environ, FV_CHAIN_JSON="out/TacitBlocksV2Mut.sol/TacitBlocksV2.json", FOUNDRY_TEST="fv/adversarial")
    henv = {k: v for k, v in env.items() if k != "FOUNDRY_TEST"}
    env.setdefault("FOUNDRY_INVARIANT_RUNS", os.environ.get("FV_RUNS", "256"))
    env.setdefault("FOUNDRY_INVARIANT_DEPTH", os.environ.get("FV_DEPTH", "100"))
    halmos = os.environ.get("FV_HALMOS")
    results = []
    try:
        for mid, prop, old, new, hcheck in MUTANTS:
            if want and mid not in want:
                continue
            write_mutant(old, new)
            bc, bout, _ = run(["forge", "build", "--skip", "test/ExodusAudit.t.sol"], env)
            if bc != 0:
                raise SystemExit(f"{mid}: build failed: {bout[-800:]}")
            code, out, dt = run(["forge", "test", "--skip", "test/ExodusAudit.t.sol", "--match-contract", "TacitBlocksV2AdversarialTest", "-vv"], env)
            fails = re.findall(r"\[FAIL[^\n]*", out)
            # a kill is a property failing, never setUp or the build
            killed = code != 0 and bool(fails) and not any("setUp()" in f or "deploy failed" in f for f in fails)
            line = f"{mid} {prop}: fuzz {'KILLED' if killed else 'SURVIVED'} ({dt:.0f}s)"
            if fails:
                line += " :: " + fails[0][:200]
            if code != 0 and not fails:
                line += " :: forge error: " + out[-400:].replace("\n", " ")
            if halmos and hcheck:
                gen = run([sys.executable, "fv/halmos/gen_fixture.py"], env)
                hc, hout, hdt = run([halmos, "--root", ".", "--loop", "4", "--contract", "TacitBlocksV2HalmosC", "--function", hcheck], henv)
                hk = hc != 0 and ("Counterexample" in hout or "[FAIL]" in hout)
                herr = hc != 0 and "Sort mismatch" in hout and "f_sha256" in hout
                verdict = "KILLED" if hk else "ERROR past the guard (Halmos 0.3.3 sha256 sort bug)" if herr else "SURVIVED"
                line += f"; halmos {hcheck} {verdict} ({hdt:.0f}s)"
                if gen[0] != 0:
                    line += " [fixture gen failed]"
            print(line, flush=True)
            results.append(line)
    finally:
        if MUT.exists():
            MUT.unlink()
        if MUT_DIR.exists() and not any(MUT_DIR.iterdir()):
            MUT_DIR.rmdir()
    survived = [r for r in results if "SURVIVED" in r]
    print(f"{len(results) - len(survived)} of {len(results)} killed")
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
