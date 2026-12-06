// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice Lands what the block program makes: test/fixtures/tacit-blocks-v2.json holds two blocks as `contracts/starfish/block`
///         (tacit-block-v2, its test `fixture`) commits and publishes them under a stand-in relation. The block proofs are stubs;
///         what this checks is that the contract and the program agree on every word and list: the genesis state, deposit records,
///         the forced-spend queue and its headers, outputs and memos, nullifiers, exits, migrations and TAC's pool.
contract TacitBlocksV2FixtureTest is Test {
    string constant FIXTURE = "test/fixtures/tacit-blocks-v2.json";
    uint256 constant UNIT = 1e10;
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
                uint256(2),
                gov,
                vm.parseJsonBytes32(json, ".relation"),
                address(turns),
                uint256(600),
                uint256(10 minutes),
                address(tac),
                vm.parseJsonBytes32(json, ".emptyRoot")
            ),
            lander
        );
        chain = TacitBlocksV2(lander);
        vm.deal(alice, 100 ether);
        tac.mint(alice, 1_000_000e18);
    }

    function test_landsWhatTheBlockProgramMakes() public {
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".genesis"), "genesis");
        assertEq(chain.TAC_ASSET(), vm.parseJsonBytes32(json, ".tacAsset"));
        assertEq(chain.ETH_ASSET(), vm.parseJsonBytes32(json, ".ethAsset"));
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
            l.migrations = vm.parseJsonBytes(json, string.concat(k, ".migrations"));
            l.migrationTotals = vm.parseJsonBytes(json, string.concat(k, ".migrationTotals"));
            bytes[] memory proofs = new bytes[](2);
            uint8[] memory which = new uint8[](2);
            which[1] = 1;
            vm.prank(anyone);
            chain.land(vm.parseJsonBytes(json, string.concat(k, ".publicValues")), proofs, which, l);

            assertEq(chain.height(), i + 1);
            assertEq(chain.state(), vm.parseJsonBytes32(json, string.concat(k, ".state")), "state");
            assertEq(chain.noteRoot(), vm.parseJsonBytes32(json, string.concat(k, ".noteRoot")), "note root");
            assertEq(chain.pool(), vm.parseJsonUint(json, string.concat(k, ".pool")), "pool");
            assertEq(chain.shares(), vm.parseJsonUint(json, string.concat(k, ".shares")), "shares");
            assertEq(chain.inChain(chain.TAC_ASSET()), chain.pool(), "TAC held is the pool");
            assertEq(chain.queueDone(), chain.queued(), "every queued entry passed, taken or not");
            _paid(l, i + 1);
        }
        assertEq(chain.inChain(chain.ETH_ASSET()), 0, "every ETH unit left by an exit or a move");
    }

    /// The deposits a block takes in, made beforehand: 128-byte records asset ‖ shares ‖ body ‖ amount, refunds to alice.
    function _make(bytes memory records) internal {
        for (uint256 at; at < records.length; at += 128) {
            (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(_slice(records, at, 128), (bytes32, uint256, bytes32, uint256));
            vm.startPrank(alice);
            if (asset == chain.ETH_ASSET()) {
                chain.deposit{value: amount * UNIT}(asset, shares, amount, body, alice);
            } else {
                tac.approve(address(chain), amount * UNIT);
                chain.deposit(asset, shares, amount, body, alice);
            }
            vm.stopPrank();
        }
    }

    /// Every exit is owed to its address and withdrawn; every successor is credited its totals.
    function _paid(TacitBlocksV2.Lists memory l, uint256 h) internal {
        for (uint256 at; at < l.exits.length; at += 96) {
            (bytes32 asset, uint256 amount, address to) = abi.decode(_slice(l.exits, at, 96), (bytes32, uint256, address));
            assertEq(chain.owed(asset, to), amount * UNIT, "owed");
            uint256 before = asset == chain.ETH_ASSET() ? to.balance : tac.balanceOf(to);
            chain.withdraw(asset, to);
            assertEq((asset == chain.ETH_ASSET() ? to.balance : tac.balanceOf(to)) - before, amount * UNIT, "paid");
        }
        for (uint256 at; at < l.migrationTotals.length; at += 96) {
            (address to, bytes32 asset, uint256 value) = abi.decode(_slice(l.migrationTotals, at, 96), (address, bytes32, uint256));
            assertEq(chain.migrated(h, to, asset), value, "migrated");
            assertEq(chain.owed(asset, to), value * UNIT, "owed to the successor");
        }
        if (l.migrations.length != 0) {
            bytes32 want = sha256(abi.encodePacked("tacit-v2-list", uint8(8), uint64(l.migrations.length / 84), l.migrations));
            assertEq(chain.migrationsOf(h), want, "moves kept for the successor");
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
