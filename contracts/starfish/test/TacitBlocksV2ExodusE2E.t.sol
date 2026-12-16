// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {BlockVerifierStub, TurnsStub, TokenV2} from "./TacitBlocksV2.t.sol";

/// @notice The exodus end to end on a chain the block program built: test/fixtures/tacit-blocks-v2-exodus.json holds four blocks in
///         all four assets that `contracts/starfish/wallet` (its test `exodus_fixture`) lands with the block program over the spend
///         relation's real Poseidon2 note tree (the spend proofs and block proofs are stand-ins), three wallets' notes spent and
///         unspent, and each wallet's own commit, bind and exit calldata. This lands the blocks, lets the chain stall until anyone
///         may freeze it, freezes it on the last state's bytes, binds each wallet's notes and pays every unspent note out, each
///         wallet's total exactly what the frozen rate gives; it refuses every spent note, by the frozen tree's record just below its
///         nullifier and by a record that showed it absent before it was spent; and every credit withdraws in full.
contract TacitBlocksV2ExodusE2ETest is Test {
    string constant FIXTURE = "test/fixtures/tacit-blocks-v2-exodus.json";
    uint256 constant UNIT = 1e10;
    uint256 constant TX_GAS_CAP = 1 << 24;
    address gov = address(0x60F);
    address anyone = address(0xA2);

    TacitBlocksV2 chain;
    TokenV2 tac;
    TokenV2 dai;
    TokenV2 wst;
    address refund;
    string json;

    function setUp() public {
        json = vm.readFile(FIXTURE);
        vm.chainId(vm.parseJsonUint(json, ".chainId"));
        address[] memory set = new address[](2);
        set[0] = address(new BlockVerifierStub());
        set[1] = address(new BlockVerifierStub());
        tac = new TokenV2();
        dai = new TokenV2();
        wst = new TokenV2();
        uint256 none = type(uint256).max;
        // the wallets bind their spends to this chain id and this address
        deployCodeTo(
            "TacitBlocksV2.sol:TacitBlocksV2",
            abi.encode(
                set,
                gov,
                vm.parseJsonBytes32(json, ".relation"),
                address(new TurnsStub()),
                uint256(600),
                uint256(10 minutes),
                address(tac),
                address(dai),
                address(wst),
                vm.parseJsonBytes32(json, ".emptyRoot"),
                [none, none, none, none],
                bytes32(0),
                address(new TacitV2Hasher()),
                uint256(0),
                uint256(0)
            ),
            vm.parseJsonAddress(json, ".lander")
        );
        chain = TacitBlocksV2(vm.parseJsonAddress(json, ".lander"));
        refund = vm.parseJsonAddress(json, ".refund");
        vm.deal(refund, 100 ether);
        tac.mint(refund, 1_000_000e18);
        dai.mint(refund, 1_000_000e18);
        wst.mint(refund, 1_000_000e18);
    }

    function test_theExodusPaysEveryUnspentNoteOfTheBlockProgramsChain() public {
        _landAll();
        uint256 count = vm.parseJsonUint(json, ".count");
        uint256 lastTime = vm.parseJsonUint(json, string.concat(".blocks[", vm.toString(count - 1), "].time"));

        // Alice commits while the chain still runs; then an entry is queued and no block lands for EXODUS_AFTER past its due time
        bytes memory commit = _owner(0, "commitCall");
        console2.log("commit gas", _send(commit), "calldata", commit.length);
        vm.warp(lastTime + 1);
        vm.prank(anyone);
        chain.force(new bytes(65));
        vm.warp(lastTime + 1 + chain.FORCE_DELAY() + uint256(30 days));
        bytes memory s = vm.parseJsonBytes(json, ".stateBytes");
        uint256 g = gasleft();
        vm.prank(anyone);
        chain.freeze(s, 0);
        console2.log("freeze gas", g - gasleft(), "calldata", abi.encodeCall(chain.freeze, (s, 0)).length);
        assertTrue(chain.frozen());
        assertEq(chain.noteRoot(), vm.parseJsonBytes32(json, ".noteRoot"));
        assertEq(vm.load(address(chain), bytes32(uint256(20))), vm.parseJsonBytes32(json, ".nfRoot"));
        uint256[] memory pools = vm.parseJsonUintArray(json, ".pools");
        for (uint256 a; a < 4; ++a) {
            (uint64 p, uint64 sh) = chain.pools(bytes32(a + 1));
            assertEq(p, pools[2 * a], "pool");
            assertEq(sh, pools[2 * a + 1], "shares");
            assertEq(chain.exodusHeld(bytes32(a + 1)), pools[2 * a] * UNIT, "the chain holds every unit of the pool: no shortfall");
        }

        // Bob and Carol commit after the freeze; an hour on each binds, and a day after that each binding pays
        _send(_owner(1, "commitCall"));
        _send(_owner(2, "commitCall"));
        vm.warp(vm.getBlockTimestamp() + uint256(1 hours));
        for (uint256 o; o < 3; ++o) {
            bytes memory bind = _owner(o, "bindCall");
            g = _send(bind);
            if (o == 0) console2.log("bind gas", g, "calldata", bind.length);
            (address to,,) = chain.bindings(vm.parseJsonBytes32(json, _key(o, "owner")));
            assertEq(to, vm.parseJsonAddress(json, _key(o, "to")));
        }
        vm.warp(vm.getBlockTimestamp() + uint256(1 days));

        // every spent note is refused: by the frozen tree's record just below its nullifier (which points at it), and by the record
        // that showed it absent after block 1, before it was spent (a root the freeze did not keep)
        _refuseAll(vm.parseJsonBytesArray(json, ".spent"));
        _refuseAll(vm.parseJsonBytesArray(json, ".stale"));

        // every unspent note pays its shares at the frozen rate, sent by anyone; and once out, never again
        uint256[] memory totals = vm.parseJsonUintArray(json, ".totals");
        uint256[4] memory sum;
        for (uint256 o; o < 3; ++o) {
            address to = vm.parseJsonAddress(json, _key(o, "to"));
            bytes[] memory calls = vm.parseJsonBytesArray(json, _key(o, "exitCalls"));
            uint256[] memory paid = vm.parseJsonUintArray(json, _key(o, "paid"));
            for (uint256 c; c < calls.length; ++c) {
                vm.prank(address(uint160(0xBEEF + c)));
                g = _send(calls[c]);
                uint256 notes = (calls[c].length - 100) / (73 * 32);
                console2.log("exit gas", g, "notes", notes);
                console2.log("  calldata", calls[c].length);
                assertLt(g, TX_GAS_CAP, "fits a transaction");
            }
            for (uint256 a; a < 4; ++a) {
                assertEq(chain.owed(bytes32(a + 1), to), paid[a] * UNIT, "what the wallet's exits pay");
                sum[a] += paid[a];
            }
            (address bound,,) = chain.bindings(vm.parseJsonBytes32(json, _key(o, "owner")));
            assertEq(bound, to, "each wallet's notes paid where it bound them");
            (bool ok, bytes memory ret) = address(chain).call(calls[0]);
            assertFalse(ok);
            assertEq(bytes4(ret), TacitBlocksV2.AlreadyExited.selector, "a note out is out");
        }
        for (uint256 a; a < 4; ++a) {
            assertEq(sum[a], totals[a], "the wallets' totals");
            assertEq(chain.inChain(bytes32(a + 1)), pools[2 * a] - totals[a], "the exits drew the pool down by what they paid");
            // what stays is VIRTUAL's part of what the fees added and rounding: a small part of what the pool holds above its shares
            assertLe(pools[2 * a] - totals[a], (pools[2 * a] - pools[2 * a + 1]) / 2 + 10, "what stays behind");
        }

        // every credit withdraws in full: the exodus's, and the exits and tips the blocks themselves paid
        for (uint256 o; o < 3; ++o) {
            _withdrawAll(vm.parseJsonAddress(json, _key(o, "to")));
        }
        for (uint256 i; i < count; ++i) {
            bytes memory exits = vm.parseJsonBytes(json, string.concat(".blocks[", vm.toString(i), "].exits"));
            for (uint256 at; at < exits.length; at += 96) {
                (,, address to) = abi.decode(_slice(exits, at, 96), (bytes32, uint256, address));
                _withdrawAll(to);
            }
        }
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            assertEq(chain.totalOwed(asset), 0);
            assertEq(_balance(asset, address(chain)), chain.inChain(asset) * UNIT, "left: what stays behind, and nothing else");
        }
    }

    /// The fixture's blocks land as the block program made them, and its frozen state is the last one's.
    function test_theFrozenStateIsTheLastLanded() public {
        _landAll();
        bytes memory s = vm.parseJsonBytes(json, ".stateBytes");
        assertEq(sha256(abi.encodePacked("tacit-v2-state", s)), chain.state());
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".state"));
        assertEq(chain.noteRoot(), vm.parseJsonBytes32(json, ".noteRoot"));
        // and before the chain stalls nobody can freeze it
        vm.expectRevert(TacitBlocksV2.NotStuck.selector);
        chain.freeze(s, 0);
    }

    function _landAll() internal {
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".genesis"), "genesis");
        uint256 count = vm.parseJsonUint(json, ".count");
        for (uint256 i; i < count; ++i) {
            string memory k = string.concat(".blocks[", vm.toString(i), "]");
            vm.warp(vm.parseJsonUint(json, string.concat(k, ".time")));
            TacitBlocksV2.Lists memory l = _lists(k);
            _make(l.deposits);
            bytes[] memory forced = vm.parseJsonBytesArray(json, string.concat(k, ".forced"));
            for (uint256 j; j < forced.length; ++j) {
                // a spend that takes a deposit in is queued by the deposit's refund address; anything else by anyone
                vm.prank(uint8(forced[j][64]) & 1 != 0 ? refund : anyone);
                chain.force(forced[j]);
            }
            vm.prank(anyone);
            chain.land(vm.parseJsonBytes(json, string.concat(k, ".publicValues")), new bytes[](2), l);
            assertEq(chain.queueDone(), chain.queued(), "every queued entry taken");
        }
        assertEq(chain.height(), count);
        assertEq(chain.state(), vm.parseJsonBytes32(json, ".state"), "the last state");
    }

    function _refuseAll(bytes[] memory calls) internal {
        assertGt(calls.length, 0);
        for (uint256 i; i < calls.length; ++i) {
            (bool ok, bytes memory ret) = address(chain).call(calls[i]);
            assertFalse(ok, "a spent note");
            assertEq(bytes4(ret), TacitBlocksV2.BadWitness.selector, "its nullifier is in the frozen tree");
        }
    }

    function _withdrawAll(address to) internal {
        for (uint256 a; a < 4; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint256 o = chain.owed(asset, to);
            if (o == 0) continue;
            uint256 before = _balance(asset, to);
            chain.withdraw(asset, to);
            assertEq(_balance(asset, to) - before, o, "paid in full");
        }
    }

    function _send(bytes memory c) internal returns (uint256 used) {
        uint256 g = gasleft();
        (bool ok, bytes memory ret) = address(chain).call(c);
        used = g - gasleft();
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 32), mload(ret))
            }
        }
    }

    function _key(uint256 o, string memory field) internal pure returns (string memory) {
        return string.concat(".owners[", vm.toString(o), "].", field);
    }

    function _owner(uint256 o, string memory field) internal view returns (bytes memory) {
        return vm.parseJsonBytes(json, _key(o, field));
    }

    /// Block `k`'s lists as the fixture holds them, every deposit refunded to the wallets' refund address.
    function _lists(string memory k) internal view returns (TacitBlocksV2.Lists memory l) {
        l.leaves = vm.parseJsonBytes(json, string.concat(k, ".leaves"));
        l.memos = vm.parseJsonBytes(json, string.concat(k, ".memos"));
        l.nullifiers = _words(vm.parseJsonBytes(json, string.concat(k, ".nullifiers")));
        l.anchors = _words(vm.parseJsonBytes(json, string.concat(k, ".anchors")));
        l.deposits = vm.parseJsonBytes(json, string.concat(k, ".deposits"));
        l.exits = vm.parseJsonBytes(json, string.concat(k, ".exits"));
        l.refunds = new address[](l.deposits.length / 128);
        for (uint256 i; i < l.refunds.length; ++i) {
            l.refunds[i] = refund;
        }
    }

    /// The deposits a block takes in, made beforehand: 128-byte records asset ‖ shares ‖ body ‖ amount.
    function _make(bytes memory records) internal {
        for (uint256 at; at < records.length; at += 128) {
            (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) = abi.decode(_slice(records, at, 128), (bytes32, uint256, bytes32, uint256));
            vm.startPrank(refund);
            if (asset == bytes32(uint256(1))) {
                chain.deposit{value: amount * UNIT}(asset, shares, amount, body, refund);
            } else {
                _token(asset).approve(address(chain), amount * UNIT);
                chain.deposit(asset, shares, amount, body, refund);
            }
            vm.stopPrank();
        }
    }

    function _token(bytes32 asset) internal view returns (TokenV2) {
        return asset == bytes32(uint256(2)) ? tac : asset == bytes32(uint256(3)) ? dai : wst;
    }

    function _balance(bytes32 asset, address who) internal view returns (uint256) {
        return asset == bytes32(uint256(1)) ? who.balance : _token(asset).balanceOf(who);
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
