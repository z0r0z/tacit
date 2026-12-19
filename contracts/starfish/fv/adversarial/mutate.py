#!/usr/bin/env python3
"""Non-vacuity: each mutant breaks one property of the deployed contracts in a copy (fv/adversarial/mut/, removed afterwards; src/
is never touched) and the adversarial suite (or a Halmos check) must fail on it.

Usage, from contracts/starfish:  python3 fv/adversarial/mutate.py [ids...]
Env:
  FV_RUNS, FV_DEPTH  invariant runs and depth per mutant (default 256 x 100; the recorded run uses 512 x 150).
  FV_JOBS            mutants run at once, each in its own copy of the project (default 1: in place). Warm `forge build`
                     (FOUNDRY_TEST=fv/adversarial) first, so every copy starts from the same cache.
  FV_HALMOS          a halmos binary: also run the Halmos check a mutant names, against the mutant's code.
  FV_HALMOS_ALL=1    with FV_HALMOS: run every Halmos check against each mutant of the chain (and of the SP1 leg), not only the
                     one it names, and print for each check the mutants it fails on (a check that fails on none is listed).
                     Mutants of code the chain fixture does not carry (INPLACE) are written over src/ in the job's own copy,
                     so FV_JOBS must be above 1.
  FV_FUZZ=0          with FV_HALMOS: skip the fuzz run and run only the Halmos checks.
"""
import collections, concurrent.futures, os, pathlib, re, shutil, subprocess, sys, tempfile, threading, time

ROOT = pathlib.Path(__file__).resolve().parents[2]  # contracts/starfish
MUT_DIR = "fv/adversarial/mut"

# id, property, the exact text in src, its replacement, the Halmos check that must fail too (or None)
CHAIN_MUTANTS = [
    # solvency, withdrawals, landing, governance, deposits (C1 to C8, C12)
    ("M01", "C1", "            inChain_[a] -= out;\n            _stash(pay, i, asset, to, out * UNIT);",
     "            _stash(pay, i, asset, to, out * UNIT);", None),
    ("M02", "C7", "        owed[asset][to] = 0;\n", "", "check_withdraw_pays_exactly_once"),
    ("M03", "C3", "            if (!IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i])) revert BadProof(i);",
     "            IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i]);", "check_land_needs_every_verifier"),
    ("M04", "C4", "        if (i == 0 && !stuck()) revert NotStuck();\n", "", None),
    ("M05", "C4", "    function scheduleDrop(uint8 i) external onlyGovernance {", "    function scheduleDrop(uint8 i) external {",
     "check_governance_only"),
    ("M06", "C5", "                && done - queueDone - skip < MAX_FORCED\n", "                && done - queueDone - skip < 0\n", None),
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
    ("M15", "C13", "        if (block.timestamp < late + EXODUS_AFTER) return false;\n", "", "check_freeze_waits_for_the_oldest_entry"),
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
    # pushed payouts in land
    ("M26", "C1", "            }\n        }\n        owed[asset][to] += amount;\n        totalOwed[asset] += amount;\n    }",
     "            }\n        }\n    }", None),
    ("M27", "C1", "            }\n        }\n        owed[asset][to] += amount;\n        totalOwed[asset] += amount;\n    }",
     "            }\n        }\n        owed[asset][to] += amount;\n    }", None),
    ("M32", "C12", "SafeTransferLib.trySafeTransferETH(to, amount, PUSH_GAS)", "SafeTransferLib.trySafeTransferETH(to, amount, gasleft())", None),
    # the forced-entry escrow: booked by force, paid by the block that takes the entry, or credited back after the freeze
    ("M28", "C1", "        forcedAt[i] = v & ~(FEE_MASK << 40);\n        address to", "        address to", "check_refund_forced_credits_once"),
    ("M29", "C1", "            forcedEscrow -= uint64(escrow);\n            address payee", "            address payee", None),
    ("M30", "C1", "_stash(pay, pay.length / 3 - 1, ETH_ASSET, uint160(payee), escrow * UNIT);",
     "_stash(pay, pay.length / 3 - 1, ETH_ASSET, uint160(payee), escrow * UNIT + UNIT);", None),
    ("M31", "C5", "if (msg.value < forceFeeNow() || msg.value % UNIT != 0 ||", "if (msg.value % UNIT != 0 ||", "check_force_escrow_rules"),
    ("M33", "C5", "        if (fee < FORCE_FEE) fee = FORCE_FEE;\n    }", "    }", None),
    ("M34", "C5", "fee > FORCE_FEE_CAP / FORCE_FEE_GAS ? FORCE_FEE_CAP :", "fee > FORCE_FEE_CAP / FORCE_FEE_GAS ? 2 * FORCE_FEE_CAP :", None),
    ("M35", "C5", " || msg.value % UNIT != 0 ||", " ||", "check_force_escrow_rules"),
    ("M36", "C5", " || msg.value / UNIT > FEE_MASK) revert BadValue();", ") revert BadValue();", "check_force_escrow_rules"),
    ("M37", "C1", "        if (fee != 0) forcedEscrow += uint64(fee);\n", "", "check_force_escrow_rules"),
    ("M38", "C5", " | (_lag(i) << LAG_SHIFT) |", " |", None),
    ("M39", "C5", " | (uint256(uint160(msg.sender)) << 96);", ";", "check_force_escrow_rules"),
    ("M40", "C5", "        if (anchor != bytes32(0) && !knownRoot[anchor]) revert UnknownAnchor(anchor);\n", "", None),
    ("M41", "C5", "            if (p.refund != msg.sender) revert NotDepositor();\n", "", None),
    ("M42", "C5", "            if (p.forced > queueDone) revert DepositQueued();\n            p.forced = uint56(i + 1);", "            p.forced = uint56(i + 1);", None),
    ("M43", "C5", "        if (flags & ~uint8(3) != 0) revert BadPayload();\n", "", None),
    ("M44", "C5", "        if (flags & 2 != 0 && !_isAsset(asset)) revert BadAsset(asset);\n", "", None),
    ("M45", "C5", "payload.length < FORCED_HEADER || payload.length < MIN_FORCED_LEN || payload.length > MAX_FORCED_LEN",
     "payload.length < FORCED_HEADER || payload.length > MAX_FORCED_LEN", None),
    ("M46", "C5", "payload.length < FORCED_HEADER || payload.length < MIN_FORCED_LEN || payload.length > MAX_FORCED_LEN",
     "payload.length < FORCED_HEADER || payload.length < MIN_FORCED_LEN", None),
    ("M47", "C5", "sha256(abi.encodePacked(QUEUE_DOMAIN, queueHash[i], sha256(payload)))", "sha256(abi.encodePacked(QUEUE_DOMAIN, queueHash[i], sha256(payload[1:])))", None),
    ("M48", "C5", "        if (frozen) revert Frozen();\n        if (payload.length < FORCED_HEADER", "        if (payload.length < FORCED_HEADER", None),
    # the lag a forced entry carries (how long the entries ahead of it still need at the service rate)
    ("M49", "C13", "        if (lag > ahead) lag = ahead;\n", "", None),
    ("M50", "C13", "        if (lag > MAX_LAG) lag = MAX_LAG;\n", "", "check_force_lag_rule"),
    ("M51", "C13", "((p >> LAG_SHIFT) & LAG_MASK) + SERVICE_TIME;", "((p >> LAG_SHIFT) & LAG_MASK);", None),
    ("M52", "C13", "uint256 ahead = (i - queueDone) * SERVICE_TIME;", "uint256 ahead = (i - queueDone + 1) * SERVICE_TIME;", None),
    # refundForced
    ("M53", "C1", "        if (!frozen) revert NotFrozen();\n        uint256 v = forcedAt[i];", "        uint256 v = forcedAt[i];", "check_refund_forced_refusals"),
    ("M54", "C1", "if (i < queueDone || i >= queued || fee == 0) revert NotPending();", "if (i >= queued || fee == 0) revert NotPending();",
     "check_refund_forced_refusals"),
    ("M55", "C1", "        forcedEscrow -= uint64(fee);\n        owed[ETH_ASSET][to] += fee * UNIT;", "        owed[ETH_ASSET][to] += fee * UNIT;",
     "check_refund_forced_credits_once"),
    ("M56", "C1", "        owed[ETH_ASSET][to] += fee * UNIT;\n        totalOwed[ETH_ASSET] += fee * UNIT;", "        owed[ETH_ASSET][to] += fee * UNIT;",
     "check_refund_forced_credits_once"),
    ("M57", "C1", "        address to = address(uint160(v >> 96));\n        forcedEscrow -= uint64(fee);", "        address to = msg.sender;\n        forcedEscrow -= uint64(fee);",
     "check_refund_forced_credits_once"),
    # freeze and its deadline
    ("M59", "C13", "        if (i >= queued) return false;\n", "", "check_freeze_waits_for_the_oldest_entry"),
    ("M60", "C13", "        if (i < queueDone) i = queueDone;\n", "", "check_freeze_waits_for_the_oldest_entry"),
    ("M61", "C13", "        return block.timestamp >= late + EXODUS_AFTER + ((v >> LAG_SHIFT) & LAG_MASK)\n            || ", "        return true\n            || ",
     "check_freeze_only_when_due"),
    ("M62", "C13", "            || block.timestamp >= uint256(lastLanded) + STUCK_AFTER\n", "", "check_freeze_only_when_due"),
    ("M63", "C13", "            || (skipRun != 0 && queueDone >= runFrom && late < uint256(lastSkipped) + EXODUS_AFTER);", "            ;", "check_freeze_only_when_due"),
    ("M64", "C13", "(skipRun != 0 && queueDone >= runFrom && late < uint256(lastSkipped) + EXODUS_AFTER)", "(skipRun != 0 && late < uint256(lastSkipped) + EXODUS_AFTER)",
     "check_freeze_only_when_due"),
    ("M65", "C13", "(skipRun != 0 && queueDone >= runFrom && late < uint256(lastSkipped) + EXODUS_AFTER)", "(queueDone >= runFrom && late < uint256(lastSkipped) + EXODUS_AFTER)",
     "check_freeze_only_when_due"),
    ("M66", "C13", "late < uint256(lastSkipped) + EXODUS_AFTER);", "late < uint256(lastSkipped) + 2 * EXODUS_AFTER);", "check_freeze_only_when_due"),
    ("M67", "C13", " + (a == 0 ? uint256(forcedEscrow) * UNIT : 0);", ";", "check_freeze_sets_aside_what_the_chain_holds"),
    ("M68", "C13", "            exodusHeld[asset] = held < worth ? held : worth;", "            exodusHeld[asset] = worth;", "check_freeze_sets_aside_what_the_chain_holds"),
    ("M69", "C13", "            if (pool > counted) exodusTaken[asset] = pool - counted;\n", "", "check_freeze_sets_aside_what_the_chain_holds"),
    ("M70", "C13", "if (s.length != STATE_LEN || sha256(abi.encodePacked(STATE_DOMAIN, s)) != state) revert BadState();", "if (s.length != STATE_LEN) revert BadState();", None),
    # which blocks may land: the queue's overdue rule, the window before it applies, and the backlog
    ("M71", "C5", "            block.timestamp >= openUntil() && done < queued &&", "            done < queued &&", None),
    ("M72", "C5", "        return uint256(lastSkipped) + 1 days;", "        return uint256(lastSkipped) + 2 days;", None),
    ("M73", "C5", "return queueDone < queued && block.timestamp >= openUntil() && block.timestamp >= queuedAt(queueDone) + FORCE_DELAY + WINDOW;",
     "return queueDone < queued && block.timestamp >= queuedAt(queueDone) + FORCE_DELAY + WINDOW;", None),
    ("M74", "C5", "block.timestamp >= queuedAt(queueDone) + FORCE_DELAY + WINDOW;\n    }", "block.timestamp >= queuedAt(queueDone) + FORCE_DELAY;\n    }", None),
    ("M75", "C5", "        if (backlog && done == queueDone) revert QueueOverdue();\n    }", "    }", None),
    ("M76", "C5", "        if (nSpends > MAX_SPENDS) revert TooManySpends(nSpends);\n", "", None),
    ("M77", "C1", "        if (feeTo != address(0) && _deadEnd(feeTo)) revert BadFeeTo();\n", "", None),
    ("M78", "C5", " || t < lastTime) revert BadTime();", ") revert BadTime();", None),
    # the escrow's payout in land
    ("M79", "C1", "for (uint256 i = queueDone + skip; i < done; ++i) {", "for (uint256 i = queueDone; i < done; ++i) {", None),
    ("M80", "C1", "            if (payee == address(0)) payee = msg.sender;\n", "", None),
    # the skip run and the stuck rule
    ("M81", "C5", "queuedAt(queueDone) + FORCE_DELAY < uint256(lastSkipped) + EXODUS_AFTER) return skipRun;", "queuedAt(queueDone) + FORCE_DELAY < uint256(lastSkipped) + 2 * EXODUS_AFTER) return skipRun;", None),
    ("M82", "C5", "        return SKIP_AFTER << _skipRun();", "        return SKIP_AFTER;", None),
    ("M83", "C4", "uint256 wait = skipWait() + (STUCK_AFTER - SKIP_AFTER);", "uint256 wait = skipWait();", None),
    ("M84", "C4", "        if (successor == address(0) || queueDone >= queued) return false;", "        if (queueDone >= queued) return false;", None),
    ("M85", "C5", "            if (run == 1) runFrom = queued;\n", "", None),
    # governance and deposit rules
    ("M86", "C8", "        if (pendingIn[TAC_ASSET] != 0) revert PendingTac();\n", "", "check_switch_tac_refusals"),
    ("M87", "C8", "        if (frozen) revert Frozen();\n        uint256 supply", "        uint256 supply", "check_switch_tac_refusals"),
    ("M88", "C4", "if (next.code.length == 0 || _deadEnd(next) || _delegated(next)) revert BadAddress(0);", "if (_deadEnd(next) || _delegated(next)) revert BadAddress(0);",
     "check_retire_refuses_unusable_successors"),
    ("M89", "C4", "if (next.code.length == 0 || _deadEnd(next) || _delegated(next)) revert BadAddress(0);", "if (next.code.length == 0 || _delegated(next)) revert BadAddress(0);",
     "check_retire_refuses_unusable_successors"),
    ("M90", "C4", "if (next.code.length == 0 || _deadEnd(next) || _delegated(next)) revert BadAddress(0);", "if (next.code.length == 0 || _deadEnd(next)) revert BadAddress(0);",
     "check_retire_refuses_a_delegated_account"),
    ("M91", "C4", "        if (successor != address(0)) revert Retired_();\n        // a successor with code", "        // a successor with code", None),
    ("M92", "C6", "            if (p.forced > queueDone) revert DepositQueued();\n        }\n        delete pending[key];", "        }\n        delete pending[key];",
     "check_reclaim_waits_for_a_queued_entry"),
    ("M93", "C6", "        if (successor != address(0)) revert Retired_();\n        if (refund == address(0)", "        if (refund == address(0)", None),
    ("M94", "C6", "        if (refund == address(0) || _deadEnd(refund)) revert BadAddress(0);\n        bytes32 key = depositKey", "        if (refund == address(0)) revert BadAddress(0);\n        bytes32 key = depositKey", None),
    ("M95", "C6", "        if (stale(asset, shareCount, amount)) revert BadValue();\n", "", None),
    ("M96", "C6", "        if (pending[key].refund != address(0)) revert DepositPending();\n", "", None),
    ("M97", "C1", "        if (p.refund == address(0)) revert NotPending();\n        // a deposit goes back", "        // a deposit goes back", None),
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
    ("B09", "C9", BOXES, "        _take(owner, digest, validUntil, signature);\n        ++epoch[owner][asset];\n        _takeDeposit(", "        _take(owner, digest, validUntil, signature);\n        _takeDeposit(", None),
    ("B10", "C9", BOXES, "        _take(owner, digest, validUntil, signature);\n        ++epoch[owner][asset];\n        bytes32 salt = _salt(asset, owner);\n        address box = _boxAt(salt);\n        _collect(box, token);",
     "        _take(owner, digest, validUntil, signature);\n        bytes32 salt = _salt(asset, owner);\n        address box = _boxAt(salt);\n        _collect(box, token);", None),
    ("B11", "C9", BOXES, "        _takeDeposit(owner, depositId(asset, body));\n", "", None),
    ("B12", "C9", BOXES, "keccak256(abi.encode(\"TacitV2Boxes.deposit\", asset, body))", "keccak256(abi.encode(\"TacitV2Boxes.deposit\", body))", None),
    ("B13", "C9", BOXES, "        used[msg.sender][digest] = true;\n        emit Revoked", "        emit Revoked", None),
    ("B14", "C9", BOXES, "if (refund == address(0) || _deadEnd(refund) || (tipTo != address(0) && _deadEnd(tipTo))) revert DeadEnd();",
     "if (refund == address(0) || (tipTo != address(0) && _deadEnd(tipTo))) revert DeadEnd();", None),
    ("B15", "C9", BOXES, "if (refund == address(0) || _deadEnd(refund) || (tipTo != address(0) && _deadEnd(tipTo))) revert DeadEnd();",
     "if (refund == address(0) || _deadEnd(refund)) revert DeadEnd();", None),
    ("B16", "C9", BOXES, "        if (to == address(0) || _deadEnd(to)) revert DeadEnd();\n        bytes32 digest = reclaimDigest", "        if (to == address(0)) revert DeadEnd();\n        bytes32 digest = reclaimDigest", None),
    ("B17", "C9", BOXES, "        if (amount == 0) revert Empty();\n", "", None),
    ("B18", "C9", BOXES, "        require(msg.sender == BOXES);\n", "", None),
    ("B19", "C9", BOXES, "        if (used[owner][digest]) revert Used();\n        if (signature.length != 65)", "        if (signature.length != 65)", None),
    ("B20", "C9", BOXES, "        address to = tipTo == address(0) ? msg.sender : tipTo;", "        address to = tipTo == address(0) ? owner : tipTo;", None),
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


# Mutants the Halmos harnesses read from src/ itself (the old harness builds the chain in its setUp; the SP1 checks build the leg),
# not from the chain fixture: with FV_HALMOS_ALL each is written over src/ in the job's own copy and both harnesses run on it.
INPLACE = {"M46", "M94", "L06", "L07", "L08", "L09"}
HALMOS_ALL = "^TacitBlocksV2Halmos(C)?$"
HALMOS_C = "TacitBlocksV2HalmosC"


def mut_path(root, target):
    return root / MUT_DIR / target[0].replace(".sol", "Mut.sol")


def mutated_text(root, target, old, new):
    text = (root / "src" / target[0]).read_text()
    if text.count(old) != 1:
        raise SystemExit(f"mutation text found {text.count(old)} times in {target[0]}: {old!r}")
    return text.replace(old, new)


def write_mutant(root, target, old, new):
    text = mutated_text(root, target, old, new).replace('from "./', 'from "../../../src/')
    (root / MUT_DIR).mkdir(parents=True, exist_ok=True)
    mut_path(root, target).write_text(text)


def halmos_verdicts(out):
    """check name -> PASS, FAIL (a counterexample), ERROR or TIMEOUT, from a halmos run's output."""
    out = re.sub(r"\x1b\[[0-9;]*m", "", out)
    return {m.group(2): m.group(1) for m in re.finditer(r"^\[(PASS|FAIL|ERROR|TIMEOUT)\]\s+(check_\w+)", out, re.M)}


def run(cmd, env, cwd):
    t = time.time()
    p = subprocess.run(cmd, cwd=cwd, env=env, capture_output=True, text=True)
    return p.returncode, p.stdout + p.stderr, time.time() - t


def fresh(root):
    """forge replays failures it persisted: every mutant starts clean, so a kill is its own."""
    for d in (MUT_DIR, "cache/invariant", "cache/fuzz"):
        shutil.rmtree(root / d, ignore_errors=True)


def make_tree(work, k):
    """A private copy of the project for one job: forge's out/ and cache/ are per project, so jobs cannot share a tree."""
    top = work / f"job{k}"
    tree = top / "contracts/starfish"
    shutil.copytree(ROOT, tree, ignore=shutil.ignore_patterns(".git", "target", "node_modules", "mut", "invariant", "fuzz", "__pycache__"))
    for name in ("lib", "deployments"):
        if (ROOT.parent / name).exists():
            (top / "contracts" / name).symlink_to((ROOT.parent / name).resolve())
    return tree


def one(root, mutant, runs, depth, halmos, fuzz, every=False, private=False):
    """Runs one mutant; returns its result line and, with Halmos on, {check: verdict} for the checks that ran."""
    mid, prop, target, old, new, hcheck = mutant
    fresh(root)
    write_mutant(root, target, old, new)
    # forge collects tests (and compiles the mutant) from fv/adversarial; Halmos builds the default layout
    env = dict(os.environ, FOUNDRY_TEST="fv/adversarial", FOUNDRY_INVARIANT_RUNS=runs, FOUNDRY_INVARIANT_DEPTH=depth,
               **{target[2]: f"out/{mut_path(root, target).name}/{target[1]}.json"})
    bc, bout, _ = run(["forge", "build"], env, root)
    if bc != 0:
        raise SystemExit(f"{mid}: build failed: {bout[-800:]}")
    line = f"{mid} {prop}:"
    verdicts = {}
    if fuzz:
        code, out, dt = run(["forge", "test", "--match-contract", target[3], "-vv"], env, root)
        fails = re.findall(r"\[FAIL[^\n]*", out)
        # a kill is a property failing, never setUp or the build
        killed = code != 0 and bool(fails) and not any("setUp()" in f or "deploy failed" in f for f in fails)
        line += f" fuzz {'KILLED' if killed else 'SURVIVED'} ({dt:.0f}s)"
        # the failing tests' names: a test's at the end of its [FAIL ...] line, an invariant's on the line after its call sequence
        names = []
        for n in [m[-1] for m in (re.findall(r"\]\s+((?:test|invariant)\w*)\(", f) for f in fails) if m] + re.findall(r"^\s+(invariant_\w+)\(\)\s+\(runs:", out, re.M):
            if n not in names:
                names.append(n)
        if names:
            line += " by " + ", ".join(names)
        if fails:
            line += " :: " + fails[0][:200]
        if code != 0 and not fails:
            line += " :: forge error: " + out[-400:].replace("\n", " ")
    if halmos and every and (target == CHAIN or mid in INPLACE):
        sep = ";" if fuzz else ""
        henv = {k: v for k, v in env.items() if k != "FOUNDRY_TEST"}
        henv["FOUNDRY_DYNAMIC_TEST_LINKING"] = "false"
        if mid in INPLACE:
            if not private:
                return line + f"{sep} halmos not run: {mid} is written over src/, which needs FV_JOBS above 1", verdicts
            # the mutant over src/ itself (restored below), the fixture made from it, then both harnesses
            src = root / "src" / target[0]
            pristine = src.read_text()
            src.write_text(mutated_text(root, target, old, new))
            genv = {k: v for k, v in env.items() if k != target[2]}
            hcmd = [halmos, "--root", ".", "--match-contract", HALMOS_ALL, "--loop", "4", "--solver-timeout-assertion", "0"]
            try:
                gen = run([sys.executable, "fv/halmos/gen_fixture.py"], genv, root)
                hc, hout, hdt = run(hcmd, henv, root)
            finally:
                src.write_text(pristine)
        else:
            gen = run([sys.executable, "fv/halmos/gen_fixture.py"], env, root)
            hc, hout, hdt = run([halmos, "--root", ".", "--contract", HALMOS_C, "--loop", "4", "--solver-timeout-assertion", "0"], henv, root)
        verdicts = halmos_verdicts(hout)
        failed = sorted(c for c, v in verdicts.items() if v == "FAIL")
        other = sorted(f"{c} {v}" for c, v in verdicts.items() if v in ("ERROR", "TIMEOUT"))
        line += f"{sep} halmos {'KILLED by ' + ', '.join(failed) if failed else 'SURVIVED'} ({hdt:.0f}s, {len(verdicts)} checks)"
        if other:
            line += " [" + ", ".join(other) + "]"
        if hcheck and hcheck not in failed:
            line += f" [the named check {hcheck} did not fail]"
        if gen[0] != 0:
            line += " [fixture gen failed]"
        if not verdicts:
            line += " [no verdicts: " + hout[-300:].replace("\n", " ") + "]"
    elif halmos and hcheck:
        gen = run([sys.executable, "fv/halmos/gen_fixture.py"], env, root) if target == CHAIN else (0, "", 0)
        henv = {k: v for k, v in env.items() if k != "FOUNDRY_TEST"}
        henv["FOUNDRY_DYNAMIC_TEST_LINKING"] = "false"
        hc, hout, hdt = run([halmos, "--root", ".", "--loop", "4", "--contract", HALMOS_C, "--function", hcheck,
                             "--solver-timeout-assertion", "0"], henv, root)
        verdicts = halmos_verdicts(hout)
        hk = verdicts.get(hcheck) == "FAIL"
        herr = hc != 0 and "Sort mismatch" in hout and "f_sha256" in hout
        verdict = "KILLED" if hk else "ERROR past the guard (Halmos 0.3.3 sha256 sort bug)" if herr else "SURVIVED"
        line += f"{';' if fuzz else ''} halmos {hcheck} {verdict} ({hdt:.0f}s)"
        if gen[0] != 0:
            line += " [fixture gen failed]"
    return line, verdicts


def main():
    want = set(sys.argv[1:])
    runs = os.environ.get("FV_RUNS", "256")
    depth = os.environ.get("FV_DEPTH", "100")
    jobs = int(os.environ.get("FV_JOBS", "1"))
    halmos = os.environ.get("FV_HALMOS")
    every = bool(halmos) and os.environ.get("FV_HALMOS_ALL") == "1"
    fuzz = os.environ.get("FV_FUZZ", "1") != "0"
    todo = [m for m in MUTANTS if not want or m[0] in want]
    if every and not fuzz:  # only the mutants a Halmos harness reads; the ones written over src/ last, when the jobs are free
        todo = [m for m in todo if m[2] == CHAIN or m[0] in INPLACE]
        todo.sort(key=lambda m: m[0] in INPLACE)
    for m in todo:  # every anchor is in the source exactly once, checked before any build
        text = (ROOT / "src" / m[2][0]).read_text()
        if text.count(m[3]) != 1:
            raise SystemExit(f"{m[0]}: mutation text found {text.count(m[3])} times in {m[2][0]}")
    results = {}
    checks = {}  # check -> the mutants it fails on
    seen = collections.defaultdict(collections.Counter)  # check -> how often each verdict came
    lock = threading.Lock()
    work = pathlib.Path(tempfile.mkdtemp(prefix="fv-mutants-")) if jobs > 1 else None
    trees = [make_tree(work, k) for k in range(jobs)] if jobs > 1 else [ROOT]
    free = list(trees)

    def worker(mutant):
        with lock:
            tree = free.pop()
        try:
            line, verdicts = one(tree, mutant, runs, depth, halmos, fuzz, every, jobs > 1)
        finally:
            with lock:
                free.append(tree)
        with lock:
            results[mutant[0]] = line
            for c, v in verdicts.items():
                seen[c][v] += 1
                if v == "FAIL":
                    checks.setdefault(c, []).append(mutant[0])
            print(line, flush=True)

    try:
        with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as ex:
            for f in [ex.submit(worker, m) for m in todo]:
                f.result()
    finally:
        for t in trees:
            fresh(t)
        if work:
            shutil.rmtree(work, ignore_errors=True)
        elif halmos:
            run([sys.executable, "fv/halmos/gen_fixture.py"], dict(os.environ, FOUNDRY_TEST="fv/adversarial"), ROOT)  # back to src/
    if every:
        print(f"Halmos checks, and the mutants each fails on ({len(results)} mutants run):")
        for c in sorted(seen):
            ms = sorted(checks.get(c, []))
            odd = {v: n for v, n in seen[c].items() if v not in ("PASS", "FAIL")}
            print(f"  {c}: {len(ms)}" + (f" ({', '.join(ms)})" if ms else " (kills none)") + (f"; other verdicts {odd}" if odd else ""))
    survived = [r for r in results.values() if ("fuzz SURVIVED" in r if every else "SURVIVED" in r) or "did not fail" in r]
    if not every or fuzz:
        print(f"{len(results) - len(survived)} of {len(results)} killed")
    sys.exit(1 if survived else 0)


if __name__ == "__main__":
    main()
