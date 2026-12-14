// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test, Vm} from "forge-std/Test.sol";
import {ConfidentialPoolS} from "../src/ConfidentialPoolS.sol";
import {ConfidentialRouterS} from "../src/ConfidentialRouterS.sol";
import {SMockToken, SMockVerifier, SMockRelay} from "./ConfidentialPoolS.t.sol";

/// ConfidentialRouterS derives ids the way ConfidentialPoolS does (scoped to the pool), so a wrap through it lands under
/// the pool's own ids, and a router bound to another pool lands under THAT pool's (never this one's).
contract ConfidentialRouterSTest is Test {
    bytes32 constant ANCHOR = bytes32(uint256(0xB17C0));
    address constant USER = address(0xA11CE);

    SMockVerifier verifier;
    SMockRelay relay;
    SMockToken token;
    ConfidentialPoolS pool;
    ConfidentialRouterS router;

    function setUp() public {
        vm.chainId(1);
        verifier = new SMockVerifier();
        relay = new SMockRelay(ANCHOR);
        token = new SMockToken(18);
        (pool, router) = _stack();
        token.mint(USER, 100 ether);
    }

    function _stack() internal returns (ConfidentialPoolS p, ConfidentialRouterS r) {
        p = new ConfidentialPoolS(
            address(verifier), bytes32(uint256(0xABCD)), bytes32(uint256(0xBEEF)), address(relay), ANCHOR, 6, bytes32(0), address(0)
        );
        // the router only checks that its AMM and Permit2 targets are contracts; any deployed contract will do
        r = new ConfidentialRouterS(address(p), address(verifier), address(0), address(verifier));
    }

    function _scoped(address p, address underlying) internal view returns (bytes32) {
        return sha256(abi.encodePacked("tacit-evm-token-v2", uint64(block.chainid), p, underlying));
    }

    function _wrapAsset() internal returns (bytes32 assetId) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 sig = keccak256("Wrap(bytes32,bytes32,uint256)");
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == sig) return logs[i].topics[2];
        }
        revert("no Wrap event");
    }

    function test_wrapEthLandsUnderThePoolsScopedId() public {
        vm.deal(USER, 2 ether);
        vm.recordLogs();
        vm.prank(USER);
        router.wrapETH{value: 1 ether}(keccak256("c"));
        assertEq(_wrapAsset(), _scoped(address(pool), address(0)));
        assertEq(address(pool).balance, 1 ether);
    }

    function test_wrapEthViaARouterBoundToAnotherPoolDoesNotTouchThisPool() public {
        (ConfidentialPoolS otherPool, ConfidentialRouterS otherRouter) = _stack();
        vm.deal(USER, 2 ether);
        vm.recordLogs();
        vm.prank(USER);
        otherRouter.wrapETH{value: 1 ether}(keccak256("c"));
        bytes32 id = _wrapAsset();
        assertEq(id, _scoped(address(otherPool), address(0)));
        assertTrue(id != _scoped(address(pool), address(0)), "ids differ per pool");
        assertEq(address(pool).balance, 0, "this pool saw nothing");
    }

    function test_theV1SharedEthIdIsNotWhatTheRouterUses() public {
        vm.deal(USER, 1 ether);
        vm.recordLogs();
        vm.prank(USER);
        router.wrapETH{value: 1 ether}(keccak256("c"));
        assertTrue(_wrapAsset() != 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34);
    }

    function test_unregisteredTokenFailsClosedThenWrapsAfterRegistering() public {
        vm.prank(USER);
        token.approve(address(router), type(uint256).max);
        // not registered: the router derives the scoped id, the pool does not know it, the wrap reverts NotRegistered
        vm.prank(USER);
        vm.expectRevert(ConfidentialPoolS.NotRegistered.selector);
        router.wrapWithPermit(address(token), 2 ether, keccak256("c"), block.timestamp + 1, 0, bytes32(0), bytes32(0));
        // once registered the same call lands under the scoped id (the mock token has no permit; the router's permit is best-effort)
        bytes32 id = pool.registerWrappedAuto(address(token), bytes32(0));
        vm.recordLogs();
        vm.prank(USER);
        router.wrapWithPermit(address(token), 2 ether, keccak256("c"), block.timestamp + 1, 0, bytes32(0), bytes32(0));
        assertEq(_wrapAsset(), id);
        assertEq(id, _scoped(address(pool), address(token)));
        assertEq(token.balanceOf(address(pool)), 2 ether);
    }
}
