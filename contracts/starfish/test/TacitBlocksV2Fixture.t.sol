// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Lands what the block program makes: test/fixtures/tacit-blocks-v2.json holds two blocks as `contracts/starfish/block`
///         (tacit-block-v2, its test `fixture`) commits and publishes them under a stand-in relation. The block proofs are stubs;
///         what this checks is that the contract and the program agree on every word and list: the genesis state, deposit records,
///         the forced-spend queue and its headers, outputs and memos, nullifiers, exits and TAC's pool.
contract TacitBlocksV2FixtureTest is Test {
    string constant FIXTURE = "test/fixtures/tacit-blocks-v2.json";
    uint256 constant UNIT = 1e10;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    address gov = address(0x60F);
    address alice = address(0xA11CE);
    address anyone = address(0xA2);

    TacitBlocksV2 chain;
    TokenV2 tac;
    string json;

    function setUp() public {
        json = vm.readFile(FIXTURE);
        vm.chainId(vm.parseJsonUint(json, ".chainId"));
        address[] memory set = new address[](2);
        set[0] = address(new BlockVerifierStub());
        set[1] = address(new BlockVerifierStub());
        TurnsStub turns = new TurnsStub();
        tac = new TokenV2();
        address lander = vm.parseJsonAddress(json, ".lander");
        // the program binds its spends to this chain id and this address
        deployCodeTo(
            "TacitBlocksV2.sol:TacitBlocksV2",
            abi.encode(
                set,
                gov,
                vm.parseJsonBytes32(json, ".relation"),
                address(turns),
                uint256(600),
                uint256(10 minutes),
                address(tac),
                vm.parseJsonBytes32(json, ".emptyRoot"),
                type(uint256).max,
                type(uint256).max
            ),
            lander
        );
        chain = TacitBlocksV2(lander);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
    }

    function test_landsWhatTheBlockProgramMakes() public {
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".genesis"), "genesis");
        uint256 count = vm.parseJsonUint(json, ".count");
        for (uint256 i; i < count; ++i) {
            string memory k = string.concat(".blocks[", vm.toString(i), "]");
            _make(vm.parseJsonBytes(json, string.concat(k, ".make")));
            bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
            for (uint256 j; j < forced.length; ++j) {
                // a spend that takes a deposit in is queued by the deposit's refund address; anything else by anyone
                vm.prank(uint8(forced[j][64]) & 1 != 0 ? alice : anyone);
                chain.force(forced[j]);
            }
            vm.warp(vm.parseJsonUint(json, string.concat(k, ".time")));
            TacitBlocksV2.Lists memory l;
            l.leaves = vm.parseJsonBytes(json, string.concat(k, ".leaves"));
            l.memos = vm.parseJsonBytes(json, string.concat(k, ".memos"));
            l.nullifiers = _words(vm.parseJsonBytes(json, string.concat(k, ".nullifiers")));
            l.anchors = _words(vm.parseJsonBytes(json, string.concat(k, ".anchors")));
            l.deposits = vm.parseJsonBytes(json, string.concat(k, ".deposits"));
            l.exits = vm.parseJsonBytes(json, string.concat(k, ".exits"));
            vm.prank(anyone);
            chain.land(vm.parseJsonBytes(json, string.concat(k, ".publicValues")), new bytes[](2), l);

            assertEq(chain.height(), i + 1);
            assertEq(chain.state(), vm.parseJsonBytes32(json, string.concat(k, ".state")), "state");
            assertEq(chain.noteRoot(), vm.parseJsonBytes32(json, string.concat(k, ".noteRoot")), "note root");
            assertEq(chain.pool(), vm.parseJsonUint(json, string.concat(k, ".pool")), "pool");
            assertEq(chain.shares(), vm.parseJsonUint(json, string.concat(k, ".shares")), "shares");
            assertEq(chain.inChain(TAC), chain.pool(), "TAC held is the pool");
            assertEq(chain.queueDone(), chain.queued(), "every queued entry passed, taken or not");
            _paid(l);
        }
        // ETH: 0.5 in, 0.2 out to an address, 0.003 to the second block's lander as its spends' fee; the 0.297 left backs the notes
        assertEq(chain.inChain(ETH), 29_700_000, "ETH units behind the notes");
        assertEq(chain.owed(ETH, anyone), 300_000 * UNIT, "the lander's fee");
        chain.withdraw(ETH, anyone);
        assertEq(anyone.balance, 0.003 ether);
        assertEq(address(chain).balance, 0.297 ether);
    }

    /// The deposits a block takes in, made beforehand: 128-byte records asset ‖ shares ‖ body ‖ amount, refunds to alice.
    function _make(bytes memory records) internal {
        for (uint256 at; at < records.length; at += 128) {
            (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(_slice(records, at, 128), (bytes32, uint256, bytes32, uint256));
            vm.startPrank(alice);
            if (asset == ETH) {
                chain.deposit{value: amount * UNIT}(asset, shares, amount, body, alice);
            } else {
                tac.approve(address(chain), amount * UNIT);
                chain.deposit(asset, shares, amount, body, alice);
            }
            vm.stopPrank();
        }
    }

    /// Every exit is owed to its address and withdrawn.
    function _paid(TacitBlocksV2.Lists memory l) internal {
        for (uint256 at; at < l.exits.length; at += 96) {
            (bytes32 asset, uint256 amount, address to) = abi.decode(_slice(l.exits, at, 96), (bytes32, uint256, address));
            assertEq(chain.owed(asset, to), amount * UNIT, "owed");
            uint256 before = asset == ETH ? to.balance : tac.balanceOf(to);
            chain.withdraw(asset, to);
            assertEq((asset == ETH ? to.balance : tac.balanceOf(to)) - before, amount * UNIT, "paid");
        }
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; ++i) {
            out[i] = b[from + i];
        }
    }

    function _words(bytes memory b) internal pure returns (bytes32[] memory w) {
        w = new bytes32[](b.length / 32);
        for (uint256 i; i < w.length; ++i) {
            w[i] = bytes32(_slice(b, 32 * i, 32));
        }
    }
}
