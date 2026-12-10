// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IZkStage, ZkCtx} from "./IZkStage.sol";

/// @notice TEST ONLY: a stand-in for a stage library that has not landed. It replays the native verifier's dumped transcript
///         states (`e2e/zk/stages/*.transcript.json`): for each segment it may require the incoming ctx to hash to the dumped start
///         state and returns the dumped end state; a segment with no dumped end returns keccak(ctx, data) so the carried state
///         still depends on everything streamed. `data` is hashed so the stub's cost scales with what a real stage reads.
///         It accepts any data: never deploy it.
contract ZkStubStage is IZkStage {
    bytes32[] internal expectIn;
    bytes[] internal out;

    error StubStateMismatch(uint256 segment, bytes32 got, bytes32 want);

    constructor(bytes32[] memory expectIn_, bytes[] memory out_) {
        expectIn = expectIn_;
        out = out_;
    }

    function run(bytes32, uint256 segment, bytes calldata ctx, bytes calldata data) external view returns (bytes memory next) {
        bytes32 h = keccak256(data);
        if (segment < expectIn.length && expectIn[segment] != 0 && keccak256(ctx) != expectIn[segment]) {
            revert StubStateMismatch(segment, keccak256(ctx), expectIn[segment]);
        }
        if (segment < out.length && out[segment].length != 0) return out[segment];
        return abi.encodePacked(keccak256(abi.encodePacked(ctx, h)));
    }
}
