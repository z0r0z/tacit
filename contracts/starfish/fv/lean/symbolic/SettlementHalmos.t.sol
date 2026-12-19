// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ZkStreamBase, IZkStage} from "../../../src/zk/ZkStreamBase.sol";
import {ZkCtx} from "../../../src/zk/IZkStage.sol";

/// Test-only deterministic stage: validates no cryptographic proof.
/// Its purpose is to exercise the actual ZkStreamBase control flow and storage.
contract SettlementStageFixture is IZkStage {
    bool immutable acceptFinal;
    error FixtureRejected();

    constructor(bool acceptFinal_) { acceptFinal = acceptFinal_; }

    function run(bytes32 digest, uint256 segment, bytes calldata ctx, bytes calldata data)
        external view returns (bytes memory)
    {
        if (data.length != 1 || data[0] == 0xff) revert FixtureRejected();
        if (segment == 2) return abi.encodePacked(acceptFinal ? ZkCtx.ACCEPT : bytes32(0));
        return abi.encodePacked(keccak256(abi.encode(digest, segment, ctx, data)));
    }
}

/// The real framework with a small, explicitly test-only begin + two-step plan.
contract SettlementStreamHarness is ZkStreamBase {
    constructor(IZkStage[6] memory stages) ZkStreamBase(stages) {}

    function _steps() internal pure override returns (uint256) { return 2; }

    function _plan(uint256 k) internal pure override returns (uint256, bytes memory, bytes memory) {
        if (k > 2) revert BadStep();
        return (1, abi.encodePacked(uint8(0), uint8(k), uint32(0), uint32(1)), hex"");
    }

    function hasRecord(uint256 index, bytes memory state) external view returns (bool) {
        bytes32 digest;
        assembly ("memory-safe") { digest := mload(add(state, 32)) }
        return recorded[keccak256(abi.encode(digest, index, keccak256(state)))];
    }
}

/// Makes the entry observe a caller different from the contract that began.
contract SettlementStranger {
    function advance(SettlementStreamHarness v, uint256 index, bytes calldata state, bytes calldata chunk)
        external returns (bytes memory)
    { return v.step(index, state, chunk); }
}

/// Halmos check_* specifications against the actual compiled base contract.
/// No forge-std dependency. symbolic-map.json states each specification and the Lean theorems it corresponds to.
contract SettlementHalmos {
    function _new(bool acceptFinal) internal returns (SettlementStreamHarness) {
        IZkStage stage = IZkStage(address(new SettlementStageFixture(acceptFinal)));
        return new SettlementStreamHarness([stage, stage, stage, stage, stage, stage]);
    }

    function _good(uint8 b) internal pure returns (bytes memory) {
        return abi.encodePacked(b == 255 ? uint8(254) : b);
    }

    // Tacit.Settlement.empty_invariant, Tacit.Settlement.step_unrecorded, Tacit.Settlement.step_past_last.
    function check_unrecorded_rejected(bytes32 digest, bytes32 ctx, uint256 index) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = abi.encodePacked(digest, ctx);
        (bool ok,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (index, state, hex"01")));
        assert(!ok);
        assert(!v.verified(digest));
        assert(!v.hasRecord(index, state));
    }

    // Tacit.Settlement.begin_records_zero, Tacit.Settlement.begin_does_not_verify.
    function check_begin_only_records_zero(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        assert(state.length == 64);
        assert(v.hasRecord(0, state));
        assert(!v.hasRecord(1, state));
        assert(!v.verified(digest));
    }

    // Tacit.Settlement.accepted_step_has_prior_prefix, Tacit.Settlement.verified_checks_every_index.
    function check_cannot_skip_index(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        (bool ok,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (1, state, hex"01")));
        assert(!ok);
        assert(v.hasRecord(0, state));
        assert(!v.verified(digest));
    }

    // Tacit.Settlement.step_consumes_record, Tacit.Settlement.step_no_immediate_replay,
    // Tacit.Settlement.no_replay_of_binding.
    function check_consumed_record_rejects_replay(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        bytes memory next = v.step(0, state, hex"01");
        assert(!v.hasRecord(0, state));
        assert(v.hasRecord(1, next));
        assert(!v.verified(digest));
        (bool ok,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (0, state, hex"01")));
        assert(!ok);
        assert(v.hasRecord(1, next));
    }

    // Tacit.Settlement.failed_transaction_unchanged, Tacit.Settlement.failed_stage_rollback.
    function check_failed_calls_restore_record(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        (bool badLength,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (0, state, hex"")));
        assert(!badLength);
        assert(v.hasRecord(0, state));
        (bool badStage,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (0, state, hex"ff")));
        assert(!badStage);
        assert(v.hasRecord(0, state));
        assert(!v.verified(digest));
    }

    // Tacit.Settlement.final_step_consumes_and_verifies, Tacit.Settlement.finish_verified_only_last,
    // Tacit.Settlement.intermediate_step_does_not_verify.
    function check_verifies_only_after_last(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        assert(!v.verified(digest));
        bytes memory next = v.step(0, state, hex"01");
        assert(!v.verified(digest));
        bytes memory end = v.step(1, next, hex"01");
        assert(end.length == 0);
        assert(v.verified(digest));
        assert(!v.hasRecord(0, state));
        assert(!v.hasRecord(1, next));
    }

    // Tacit.Settlement.failed_transaction_unchanged,
    // Tacit.Settlement.final_step_consumes_and_verifies: failure rollback also covers rejection of the final ACCEPT word.
    function check_wrong_accept_reverts_final(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(false);
        bytes memory state = v.begin(_good(b), digest);
        bytes memory next = v.step(0, state, hex"01");
        (bool ok,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (1, next, hex"01")));
        assert(!ok);
        assert(v.hasRecord(1, next));
        assert(!v.verified(digest));
    }

    // Tacit.Settlement.caller_neutral,
    // Tacit.Settlement.stranger_preserves_verified: a stranger can honestly complete the same stream.
    function check_stranger_can_advance(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        SettlementStranger stranger = new SettlementStranger();
        bytes memory state = v.begin(_good(b), digest);
        bytes memory next = stranger.advance(v, 0, state, hex"01");
        stranger.advance(v, 1, next, hex"01");
        assert(v.verified(digest));
    }

    // Tacit.Settlement.begin_rerecords. Global never-replay is deliberately NOT asserted.
    function check_restart_can_recreate_consumed_key(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory chunk = _good(b);
        bytes memory state = v.begin(chunk, digest);
        v.step(0, state, hex"01");
        assert(!v.hasRecord(0, state));
        bytes memory restarted = v.begin(chunk, digest);
        assert(keccak256(restarted) == keccak256(state));
        assert(v.hasRecord(0, state));
        v.step(0, state, hex"01");
        assert(!v.hasRecord(0, state));
    }

    // Tacit.Settlement.transaction_verified_monotone,
    // Tacit.Settlement.stranger_preserves_verified: neither failure nor restart revokes it.
    function check_verified_stays_true(bytes32 digest, uint8 b) public {
        SettlementStreamHarness v = _new(true);
        bytes memory state = v.begin(_good(b), digest);
        bytes memory next = v.step(0, state, hex"01");
        v.step(1, next, hex"01");
        (bool ok,) = address(v).call(abi.encodeCall(ZkStreamBase.step, (1, next, hex"01")));
        assert(!ok);
        assert(v.verified(digest));
        v.begin(_good(b), digest);
        assert(v.verified(digest));
    }
}
