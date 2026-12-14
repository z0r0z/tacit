// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ConfidentialPoolS} from "../src/ConfidentialPoolS.sol";
import {SMockVerifier, SMockRelay} from "./ConfidentialPoolS.t.sol";

// TacitHeaders pins solc 0.8.37 and pool S pins 0.8.36, so one file cannot import both: the headers contract is deployed from its
// compiled artifact and driven through this interface.
interface IHeaders {
    function append() external returns (bytes32);
    function height() external view returns (uint256);
    function head() external view returns (bytes32);
}

contract HeadersRelay is SMockRelay {
    constructor(bytes32 t) SMockRelay(t) {}

    function tipHeight() external pure returns (uint256) {
        return 1_000_000;
    }
}

/// TacitHeaders chains the pool's note root, note count and reflection digest into one hash-chained record. It reads the
/// pool through three public getters; S must serve all three.
contract TacitHeadersSTest is Test {
    bytes32 constant ANCHOR = bytes32(uint256(0xB17C0));
    bytes32 constant GENESIS_DIGEST = 0x76cd653a3e997bc0fc0c36f6f678ca61438819ca0e34ed3e3125329350239ce5;

    ConfidentialPoolS pool;
    IHeaders headers;

    function setUp() public {
        vm.chainId(1);
        HeadersRelay relay = new HeadersRelay(ANCHOR);
        pool = new ConfidentialPoolS(
            address(new SMockVerifier()), bytes32(uint256(0xABCD)), bytes32(uint256(0xBEEF)), address(relay), ANCHOR, 6, bytes32(0), address(0)
        );
        headers = IHeaders(deployCode("TacitHeaders.sol:TacitHeaders", abi.encode(address(pool), address(relay))));
        vm.roll(100);
    }

    function _settleLeaves(uint256 n) internal {
        ConfidentialPoolS.PublicValues memory pv;
        pv.version = 1;
        pv.chainBinding = keccak256(abi.encodePacked(block.chainid, address(pool)));
        pv.leaves = new bytes32[](n);
        for (uint256 i; i < n; ++i) pv.leaves[i] = keccak256(abi.encodePacked("leaf", i));
        bytes[] memory memos = new bytes[](n);
        bytes32 mr;
        for (uint256 i; i < n; ++i) mr = keccak256(abi.encodePacked(mr, keccak256(memos[i])));
        pv.memoRoot = mr;
        pool.settle(abi.encode(pv), "", memos);
    }

    function test_theViewReturnsTheHeldReflectionDigest() public view {
        assertEq(pool.attestedReflectionDigest(), GENESIS_DIGEST);
        // and it is the very word the guests read from storage
        assertEq(vm.load(address(pool), bytes32(uint256(81))), GENESIS_DIGEST);
    }

    function test_theViewFollowsAMidStreamStart() public {
        bytes32 d = keccak256("empty@H");
        ConfidentialPoolS p = new ConfidentialPoolS(
            address(new SMockVerifier()), bytes32(uint256(0xABCD)), bytes32(uint256(0xBEEF)), address(new HeadersRelay(ANCHOR)), ANCHOR, 6, d, address(0)
        );
        assertEq(p.attestedReflectionDigest(), d);
    }

    function test_appendRecordsThePoolStateAndRefusesAnUnchangedOne() public {
        bytes32 h0 = headers.append();
        assertEq(headers.height(), 1);
        assertEq(headers.head(), h0);
        vm.roll(block.number + 1);
        vm.expectRevert(bytes4(keccak256("Unchanged()")));
        headers.append();
    }

    function test_appendAgainAfterTheTreeMoves() public {
        headers.append();
        vm.roll(block.number + 1);
        _settleLeaves(2);
        bytes32 h1 = headers.append();
        assertEq(headers.height(), 2);
        assertEq(headers.head(), h1);
        assertEq(pool.nextLeafIndex(), 2);
    }
}
