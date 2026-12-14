// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {Test} from "forge-std/Test.sol";
import {ConfidentialPoolS} from "../src/ConfidentialPoolS.sol";
import {TacitPublicAmm} from "../src/TacitPublicAmm.sol";
import {SMockToken, SMockVerifier, SMockRelay} from "./ConfidentialPoolS.t.sol";

/// TacitPublicAmm is id-agnostic (callers pass asset ids, it derives none), so it should work against pool S unchanged. This runs
/// the real funds path end to end against S: found a pair (ETH + token, both under S's SCOPED ids), swap, and quote.
contract TacitPublicAmmSTest is Test {
    bytes32 constant ANCHOR = bytes32(uint256(0xB17C0));
    address constant USER = address(0xA11CE);
    address constant TO = address(0xB0B);

    ConfidentialPoolS pool;
    TacitPublicAmm amm;
    SMockToken token;
    bytes32 ethId;
    bytes32 tokId;

    function setUp() public {
        vm.chainId(1);
        SMockVerifier verifier = new SMockVerifier();
        SMockRelay relay = new SMockRelay(ANCHOR);
        amm = new TacitPublicAmm(address(this));
        pool = new ConfidentialPoolS(
            address(verifier), bytes32(uint256(0xABCD)), bytes32(uint256(0xBEEF)), address(relay), ANCHOR, 6, bytes32(0), address(amm)
        );
        amm.initialize(address(pool));
        token = new SMockToken(18);
        token.mint(USER, 2_000 ether);
        vm.prank(USER);
        token.approve(address(amm), type(uint256).max);
        ethId = sha256(abi.encodePacked("tacit-evm-token-v2", uint64(1), address(pool), address(0)));
        tokId = pool.registerWrappedAuto(address(token), bytes32(0));
        vm.deal(USER, 100 ether);
    }

    function _found() internal returns (uint256 shares) {
        vm.prank(USER);
        shares = amm.createPairAndAddLiquidityPublic{value: 10 ether}(
            ethId, tokId, 30, 10 ether, 1_000 ether, 0, uint64(block.timestamp + 1 hours), USER
        );
    }

    function test_foundingAPairUnderScopedIdsEscrowsBothLegs() public {
        uint256 shares = _found();
        assertGt(shares, 0, "LP shares credited");
        assertEq(address(pool).balance, 10 ether, "ETH escrowed in S");
        assertEq(token.balanceOf(address(pool)), 1_000 ether, "token escrowed in S");
    }

    function test_theAmmAndThePoolAgreeOnThePoolId() public {
        _found();
        // the AMM derives the pool id itself and reads reserves from S: a non-zero quote proves both sides computed the same id
        uint256 q = amm.quoteSwap(ethId, tokId, 30, 1 ether);
        assertGt(q, 0);
    }

    function test_swapEthForTokenPaysTheQuote() public {
        _found();
        uint256 quote = amm.quoteSwap(ethId, tokId, 30, 1 ether);
        vm.prank(USER);
        uint256 out = amm.swapPublic{value: 1 ether}(ethId, tokId, 30, 1 ether, quote, uint64(block.timestamp + 1 hours), TO);
        assertEq(out, quote);
        assertEq(token.balanceOf(TO), out);
        assertEq(address(pool).balance, 11 ether);
        assertEq(token.balanceOf(address(pool)), 1_000 ether - out);
    }

    function test_swapTokenForEth() public {
        _found();
        uint256 quote = amm.quoteSwap(tokId, ethId, 30, 10 ether);
        uint256 before = TO.balance;
        vm.prank(USER);
        uint256 out = amm.swapPublic(tokId, ethId, 30, 10 ether, quote, uint64(block.timestamp + 1 hours), TO);
        assertEq(out, quote);
        assertEq(TO.balance - before, out);
    }

    function test_swapOnAnIdFromAnotherPoolFailsClosed() public {
        _found();
        bytes32 foreign = sha256(abi.encodePacked("tacit-evm-token-v2", uint64(1), address(0xdead), address(0)));
        vm.prank(USER);
        vm.expectRevert();
        amm.swapPublic{value: 1 ether}(foreign, tokId, 30, 1 ether, 0, uint64(block.timestamp + 1 hours), TO);
    }

    function test_removeLiquidityReturnsBothLegs() public {
        uint256 shares = _found();
        uint256 ethBefore = TO.balance;
        vm.prank(USER);
        (uint256 a, uint256 b) = amm.removeLiquidityPublic(ethId, tokId, 30, shares, 0, 0, uint64(block.timestamp + 1 hours), TO);
        assertGt(a + b, 0);
        assertGt(TO.balance, ethBefore);
        assertGt(token.balanceOf(TO), 0);
    }
}
