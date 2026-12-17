// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script} from "forge-std/Script.sol";
import {TacitBlocksV2, IBlockVerifier, ITurns} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "../test/TacitBlocksV2.t.sol";

/// @notice Measures what a forced entry costs as a real transaction (receipt gasUsed), on a local node: deploys a chain with stub
///         verifiers and posts one entry of each size in SIZES (default 65,536, 123,000 and MAX_FORCED_LEN), its bytes all nonzero
///         after the header, as a proof's nearly are. `anvil --hardfork prague`, then
///         `forge script script/MeasureForcedEntry.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key <anvil key 0>`;
///         the receipts are in broadcast/.
contract MeasureForcedEntry is Script {
    function run() external {
        uint256[] memory sizes = vm.envOr("SIZES", ",", _defaults());
        vm.startBroadcast();
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(new BlockVerifierStub()), address(new BlockVerifierStub()));
        uint256 none = type(uint256).max;
        TacitBlocksV2 chain = new TacitBlocksV2(set, msg.sender, bytes32(uint256(0x5bd)), ITurns(address(new TurnsStub())), 600, 10 minutes,
            address(new TokenV2()), address(new TokenV2()), address(new TokenV2()), bytes32(uint256(0xe0)), [none, none, none, none],
            bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0);
        for (uint256 i; i < sizes.length; ++i) {
            chain.force(_spend(bytes32(0), sizes[i])); // anchor 0: no root named
        }
        vm.stopBroadcast();
    }

    function _defaults() internal pure returns (uint256[] memory s) {
        s = new uint256[](3);
        (s[0], s[1], s[2]) = (65_536, 123_000, 126_976);
    }

    function _spend(bytes32 anchor, uint256 len) internal pure returns (bytes memory p) {
        p = abi.encodePacked(anchor, bytes32(uint256(1)), uint8(2), new bytes(len - 65));
        for (uint256 i = 65; i < len; ++i) {
            p[i] = bytes1(uint8(1 + uint256(keccak256(abi.encode(i))) % 255));
        }
    }
}
