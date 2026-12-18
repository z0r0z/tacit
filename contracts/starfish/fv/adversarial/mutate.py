#!/usr/bin/env python3
"""Non-vacuity: each mutant breaks one property of TacitBlocksV2 in a copy (fv/adversarial/mut/, removed afterwards; src/ is never
touched) and the adversarial suite (or a Halmos check) must fail on it.

Usage, from contracts/starfish:  python3 fv/adversarial/mutate.py [ids...]
Env: FV_RUNS, FV_DEPTH (invariant runs and depth, default 256 x 100), FV_HALMOS (a halmos binary: also run the Halmos
checks on each mutant that names one).
"""
import os, pathlib, re, shutil, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parents[2]  # contracts/starfish
MUT_DIR = ROOT / "fv/adversarial/mut"

# id, property, the exact text in src, its replacement, the Halmos check that must fail too (or None)
CHAIN_MUTANTS = [
    ("M01", "C1", "            inChain_[a] -= out;\n            _stash(pay, i, asset, to, out * UNIT);",
     "            _stash(pay, i, asset, to, out * UNIT);", None),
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
    ("M10", "C6", "            if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale(asset, shareCount, amount) && !_pastCaps(asset, _cost(asset, shareCount))) {\n                revert TooSoon();\n            }\n",
     "", "check_reclaim_waits"),
    ("M11", "C8", "* UNIT + totalOwed[TAC_ASSET];\n        switchingSupply = supply;", "* UNIT + totalOwed[TAC_ASSET] + 1;\n        switchingSupply = supply;", None),
    ("M12", "C12", "        if (_deadEnd(to)) revert BadAddress(0);\n        uint256 amount = owed[asset][to];", "        uint256 amount = owed[asset][to];",
     "check_withdraw_never_to_a_dead_end"),
    ("M13", "C12", "        if (locked) revert Reentered();\n", "", None),
    ("M14", "C1", "        if (units > uint256(p.pool) - exodusTaken[asset]) revert Insolvent();\n        exodusTaken[asset] += units;\n", "", None),
    ("M15", "C13", "block.timestamp < queuedAt(queueDone) + FORCE_DELAY + EXODUS_AFTER) revert NotStuck();",
     "false) revert NotStuck();", None),
    ("M16", "C2", "            if (held > _capIn(capsThen, asset)) revert OverCap();\n", "", None),
    ("M17", "C1", "        totalOwed[asset] -= amount;\n        _pay(asset, to, amount);", "        _pay(asset, to, amount);",
     "check_withdraw_keeps_solvency"),
    ("M18", "C1", "        pendingIn[asset] = pendingIn[asset] + amount;\n        pending[key]", "        pendingIn[asset] = pendingIn[asset] + amount + 1;\n        pending[key]",
     "check_deposit_keeps_solvency"),
    ("M19", "C4", "        capsFrom = uint40(block.timestamp);\n", "        capsFrom = uint40(block.timestamp);\n        poolWords[0] = bytes32(0);\n",
     "check_governance_moves_nothing"),
    ("M20", "C2", "            if (out > inChain_[a]) revert Insolvent();\n            inChain_[a] -= out;\n",
     "            if (inChain_[a] > _capIn(capsThen, asset)) revert OverCap();\n            if (out > inChain_[a]) revert Insolvent();\n            inChain_[a] -= out;\n", None),
    ("M21", "C2", "        if (p.refund == address(0)) revert NotPending();\n", "        if (p.refund == address(0)) revert NotPending();\n        if (inChain(asset) + amount > _capIn(caps, asset)) revert OverCap();\n", None),
    ("M22", "C5", "        if (backlog && done == queueDone) revert QueueOverdue();", "        if (backlog && done == queueDone) revert QueueOverdue();\n        if (done > queueDone + MAX_FORCED) revert QueueOverdue();", None),
    ("M23", "C5", "skip > done - queueDone || t < uint256(lastLanded) + wait ||", "skip > done - queueDone || t < uint256(lastLanded) + 2 * wait ||", None),
    ("M24", "C1", "        poolWords[0] = w[13];\n        poolWords[1] = w[14];", "        poolWords[0] = w[14];\n        poolWords[1] = w[13];", None),
    ("M25", "C13", "        poolWords[1] = bytes32(s[STATE_POOLS + 32:STATE_POOLS + 64]);", "        poolWords[1] = bytes32(s[STATE_POOLS:STATE_POOLS + 32]);", None),
    # the obligations of the beta change set (pushed payouts in land, the forced-entry escrow); M28 to M31 need a harness that posts forced
    # entries with FORCE_FEE > 0 (the adversarial harness deploys with 0 and calls force without value), so until then they survive
    ("M26", "C1", "            }\n        }\n        owed[asset][to] += amount;\n        totalOwed[asset] += amount;\n    }",
     "            }\n        }\n    }", None),
    ("M27", "C1", "            }\n        }\n        owed[asset][to] += amount;\n        totalOwed[asset] += amount;\n    }",
     "            }\n        }\n        owed[asset][to] += amount;\n    }", None),
    ("M28", "C1", "        forcedAt[i] = v & ~(uint256(type(uint56).max) << 40);\n        address to", "        address to", None),
    ("M29", "C1", "            forcedEscrow -= uint64(escrow);\n            address payee", "            address payee", None),
    ("M30", "C1", "_stash(pay, pay.length / 3 - 1, ETH_ASSET, uint160(payee), escrow * UNIT);",
     "_stash(pay, pay.length / 3 - 1, ETH_ASSET, uint160(payee), escrow * UNIT + UNIT);", None),
    ("M31", "C5", "if (msg.value < forceFeeNow() || msg.value % UNIT != 0 ||", "if (msg.value % UNIT != 0 ||", None),
    ("M32", "C12", "SafeTransferLib.trySafeTransferETH(to, amount, PUSH_GAS)", "SafeTransferLib.trySafeTransferETH(to, amount, gasleft())", None),
    # forceFeeNow: the floor and the cap hold (a fee below the floor, or above the cap, is a priced-out or free forced entry)
    ("M33", "C5", "        if (fee < FORCE_FEE) fee = FORCE_FEE;\n    }", "    }", None),
    ("M34", "C5", "fee > FORCE_FEE_CAP / FORCE_FEE_GAS ? FORCE_FEE_CAP :", "fee > FORCE_FEE_CAP / FORCE_FEE_GAS ? 2 * FORCE_FEE_CAP :", None),
]
CHAIN = ("TacitBlocksV2.sol", "TacitBlocksV2", "FV_CHAIN_JSON", "TacitBlocksV2AdversarialTest")
BOXES = ("TacitV2Boxes.sol", "TacitV2Boxes", "FV_BOXES_JSON", "BoxesAdversarialTest")
ZAP = ("TacitV2Zap.sol", "TacitV2Zap", "FV_ZAP_JSON", "ZapAdversarialTest")
ZIREN = ("ZirenBlockVerifier.sol", "ZirenBlockVerifier", "FV_ZIREN_JSON", "ZirenLegTest")
SP1 = ("SP1BlockVerifier.sol", "SP1BlockVerifier", "FV_SP1_JSON", "SP1LegTest")

# id, property, target, the exact text in src, its replacement, the Halmos check that must fail too (or None)
MUTANTS = [(m[0], m[1], CHAIN, m[2], m[3], m[4]) for m in CHAIN_MUTANTS] + [
    ("B01", "C9", BOXES, "        used[owner][digest] = true;\n", "", None),
    ("B02", "C9", BOXES, "        if (uint256(s) > HALF_N || (v != 27 && v != 28)) revert BadSignature();", "        if (v != 27 && v != 28) revert BadSignature();", None),
    ("B03", "C9", BOXES, "if (signer == address(0) || signer != owner) revert WrongSigner();", "if (signer == address(0)) revert WrongSigner();", None),
    ("B04", "C9", BOXES, "        if (block.timestamp > validUntil) revert Expired();\n", "", None),
    ("B05", "C9", BOXES, "release(token, to, tip);", "release(token, to, tip + 1);", None),
    ("B06", "C9", BOXES, "if (token == address(0) || token != LIVE_TAC) return;", "return;", None),
    ("B07", "C9", BOXES, "TacitV2Box(payable(box)).release(token, to, amount);", "TacitV2Box(payable(box)).release(token, msg.sender, amount);", None),
    ("B08", "C9", BOXES, "            CHAIN.deposit(asset, shares, amount, body, refund);\n", "            CHAIN.deposit(asset, shares, amount, body, msg.sender);\n", None),
    ("Z01", "C10", ZAP, "            msg.sender,\n            signature", "            d.refund,\n            signature", None),
    ("Z02", "C10", ZAP, "        if (got > base) SafeTransferLib.safeTransfer(WSTETH, d.refund, got - base);\n", "", None),
    ("Z03", "C10", ZAP, "        try IERC2612(token).permit(msg.sender, address(this), base, deadline, v, r, s) {} catch {}", "        IERC2612(token).permit(msg.sender, address(this), base, deadline, v, r, s);", None),
    ("Z04", "C10", ZAP, "        SafeTransferLib.safeApprove(token, address(CHAIN), base);\n        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);\n        if (IERC20Allowance(token).allowance(address(this), address(CHAIN)) != 0) SafeTransferLib.safeApprove(token, address(CHAIN), 0);\n",
     "        SafeTransferLib.safeApprove(token, address(CHAIN), base + 1);\n        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);\n", None),
    ("L01", "C11", ZIREN, "if or(or(eq(op, 0xf4), eq(op, 0xf2)), eq(op, 0xff)) {", "if or(eq(op, 0xf2), eq(op, 0xff)) {", None),
    ("L02", "C11", ZIREN, "if and(gt(op, 0x5f), lt(op, 0x80)) { p := add(p, sub(op, 0x5f)) }", "", None),
    ("L03", "C11", ZIREN, "SHRINK.verify(proof, sha256(publicValues))", "SHRINK.verify(proof, keccak256(publicValues))", None),
    ("L04", "C11", ZIREN, "            return false;\n", "            return true;\n", None),
    ("L05", "C11", ZIREN, "or(eq(op, 0xfd), eq(op, 0xfe)))) { live := 0 }", "or(eq(op, 0xfd), eq(op, 0xfe)))) { live := live }", None),
    ("L06", "C11", SP1, "            return false;\n", "            return true;\n", None),
    ("L07", "C11", SP1, " || programVKey == bytes32(0)) revert BadProgram();", ") revert BadProgram();", None),
    ("L08", "C11", SP1, "        if (!ok || ret.length != 32 || abi.decode(ret, (bytes32)) == bytes32(0)) revert NotAVersionsVerifier();\n", "", None),
    ("L09", "C11", SP1, "SP1.verifyProof(PROGRAM_VKEY, publicValues, proof)", "SP1.verifyProof(PROGRAM_VKEY, publicValues[1:], proof)", None),
]


def mut_path(target):
    return MUT_DIR / target[0].replace(".sol", "Mut.sol")


def write_mutant(target, old, new):
    text = (ROOT / "src" / target[0]).read_text()
    if text.count(old) != 1:
        raise SystemExit(f"mutation text found {text.count(old)} times in {target[0]}: {old!r}")
    text = text.replace(old, new).replace('from "./', 'from "../../../src/')
    MUT_DIR.mkdir(parents=True, exist_ok=True)
    mut_path(target).write_text(text)


def run(cmd, env):
    t = time.time()
    p = subprocess.run(cmd, cwd=ROOT, env=env, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr, time.time() - t


def main():
    want = set(sys.argv[1:])
    # forge collects tests (and compiles the mutant) from fv/adversarial; Halmos builds the default layout
    base_env = dict(os.environ, FOUNDRY_TEST="fv/adversarial")
    base_env.setdefault("FOUNDRY_INVARIANT_RUNS", os.environ.get("FV_RUNS", "256"))
    base_env.setdefault("FOUNDRY_INVARIANT_DEPTH", os.environ.get("FV_DEPTH", "100"))
    halmos = os.environ.get("FV_HALMOS")
    results = []
    try:
        for mid, prop, target, old, new, hcheck in MUTANTS:
            if want and mid not in want:
                continue
            for f in MUT_DIR.glob("*.sol") if MUT_DIR.exists() else []:
                f.unlink()
            write_mutant(target, old, new)
            # forge replays failures it persisted; start each mutant clean, so a kill is this mutant's own
            for d in ("cache/invariant", "cache/fuzz"):
                shutil.rmtree(ROOT / d, ignore_errors=True)
            env = dict(base_env, **{target[2]: f"out/{mut_path(target).name}/{target[1]}.json"})
            henv = {k: v for k, v in env.items() if k != "FOUNDRY_TEST"}
            bc, bout, _ = run(["forge", "build", "--skip", "test/ExodusAudit.t.sol"], env)
            if bc != 0:
                raise SystemExit(f"{mid}: build failed: {bout[-800:]}")
            code, out, dt = run(["forge", "test", "--skip", "test/ExodusAudit.t.sol", "--match-contract", target[3], "-vv"], env)
            fails = re.findall(r"\[FAIL[^\n]*", out)
            # a kill is a property failing, never setUp or the build
            killed = code != 0 and bool(fails) and not any("setUp()" in f or "deploy failed" in f for f in fails)
            line = f"{mid} {prop}: fuzz {'KILLED' if killed else 'SURVIVED'} ({dt:.0f}s)"
            if fails:
                line += " :: " + fails[0][:200]
            if code != 0 and not fails:
                line += " :: forge error: " + out[-400:].replace("\n", " ")
            if halmos and hcheck:
                gen = run([sys.executable, "fv/halmos/gen_fixture.py"], env) if target == CHAIN else (0, "", 0)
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
        if MUT_DIR.exists():
            for f in MUT_DIR.glob("*.sol"):
                f.unlink()
            MUT_DIR.rmdir()
        if halmos:
            run([sys.executable, "fv/halmos/gen_fixture.py"], base_env)  # back to src/
        for d in ("cache/invariant", "cache/fuzz"):
            shutil.rmtree(ROOT / d, ignore_errors=True)
    survived = [r for r in results if "SURVIVED" in r]
    print(f"{len(results) - len(survived)} of {len(results)} killed")
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
