// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {DeployPoolV2} from "../script/DeployPoolV2.s.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {SwapEscrow} from "../src/SwapEscrow.sol";
import {SwapShieldRouter} from "../src/SwapShieldRouter.sol";
import {ShieldBox, ShieldBoxes} from "../src/ShieldBox.sol";
import {HasherStack} from "./HasherStack.sol";
import {TransactVerifierDEV} from "./TransactVerifierDEV.sol";
import {MockToken} from "./PoolV2Mocks.sol";

/// Exposes the script's rerun check (`_check`, which a resumed deployment runs over what an earlier run landed).
contract CheckHarness is DeployPoolV2 {
    function check(Suite memory s, bytes memory verifierRuntime, ShieldedPoolV2.AssetConfig[] memory assets) external view {
        _check(s, verifierRuntime, assets);
    }
}

/// a resumed deployment certifies a ShieldBoxes whose immutables (boxCode, boxInitCodeHash, and so the box's `factory`) are not this
/// build's, because sameCode leaves immutables out and `_check` pins only `boxes.pool()`.
contract DeployPoolV2ResumeTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    CheckHarness h;
    DeployPoolV2.Suite s;
    ShieldedPoolV2.AssetConfig[] assets;
    bytes verifierRuntime;
    address attacker = makeAddr("attacker");

    function setUp() public {
        h = new CheckHarness();
        Poseidon2Hasher hasher = HasherStack.make();
        TransactVerifierDEV verifier = new TransactVerifierDEV();
        verifierRuntime = type(TransactVerifierDEV).runtimeCode;
        assets.push(ShieldedPoolV2.AssetConfig(ETH, address(0), 1e10));
        ShieldedPoolV2 pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), assets);
        s.hasher = address(hasher);
        s.hasherH2 = address(hasher.PART_H2());
        s.hasherH3 = address(hasher.PART_H3());
        s.hasherClimb = address(hasher.PART_CLIMB());
        s.verifier = address(verifier);
        s.pool = address(pool);
        s.escrow = address(new SwapEscrow(pool, makeAddr("admin")));
        s.swapRouter = address(new SwapShieldRouter(pool));
        s.boxes = address(new ShieldBoxes(pool));
    }

    function _check() internal view {
        h.check(s, verifierRuntime, _assets());
    }

    function _assets() internal view returns (ShieldedPoolV2.AssetConfig[] memory a) {
        a = new ShieldedPoolV2.AssetConfig[](assets.length);
        for (uint256 i; i < a.length; ++i) a[i] = assets[i];
    }

    /// replaces every occurrence of the 20 bytes `from` in `at`'s runtime with `to`, and every 32-byte `from32` with `to32`
    function _patch(address at, address from, address to, bytes32 from32, bytes32 to32) internal {
        bytes memory c = at.code;
        for (uint256 i; i + 32 <= c.length; ++i) {
            bool m20 = true;
            for (uint256 k; k < 20; ++k) {
                if (c[i + k] != bytes20(from)[k]) { m20 = false; break; }
            }
            if (m20) for (uint256 k; k < 20; ++k) c[i + k] = bytes20(to)[k];
            if (from32 != bytes32(0)) {
                bool m32 = true;
                for (uint256 k; k < 32; ++k) {
                    if (c[i + k] != from32[k]) { m32 = false; break; }
                }
                if (m32) for (uint256 k; k < 32; ++k) c[i + k] = to32[k];
            }
        }
        vm.etch(at, c);
    }

    function test_controlTheHonestSuitePasses() public view {
        _check();
    }

    /// A ShieldBox deployed by someone else (its immutable `factory` is that account) stands behind every box of a ShieldBoxes whose boxCode
    /// and boxInitCodeHash were set to it at construction. The rerun check passes it; the boxes can then never be moved by their factory.
    function test_aResumedRunRefusesABoxCodeWhoseFactoryIsAnotherAccount() public {
        ShieldBoxes boxes = ShieldBoxes(payable(s.boxes));
        address honestCode = boxes.boxCode();
        bytes32 honestHash = boxes.boxInitCodeHash();
        vm.prank(attacker);
        ShieldBox rogue = new ShieldBox(); // factory = attacker
        _patch(s.boxes, honestCode, address(rogue), bytes32(0), bytes32(0));
        // keep boxOf() consistent with the code boxes now deploys, as a build whose constructor wrote both would
        bytes32 newHash = keccak256(boxes.boxInitCode());
        _patch(s.boxes, address(0xdead), address(0xdead), honestHash, newHash);

        assertEq(boxes.boxCode(), address(rogue));
        assertTrue(ShieldBox(payable(boxes.boxCode())).factory() != s.boxes, "the box code's factory is not the ShieldBoxes");

        // the rerun check refuses it
        vm.expectRevert(bytes("box factory"));
        _check();
    }

    /// The consequence: a payer sends ETH to the box address (boxOf), `complete` can never move it (NotFactory), and the account that is the
    /// box code's factory can move it out once the box exists.
    function test_theCertifiedBoxesStrandOrDivertDeposits() public {
        ShieldBoxes boxes = ShieldBoxes(payable(s.boxes));
        address honestCode = boxes.boxCode();
        bytes32 honestHash = boxes.boxInitCodeHash();
        vm.prank(attacker);
        ShieldBox rogue = new ShieldBox();
        _patch(s.boxes, honestCode, address(rogue), bytes32(0), bytes32(0));
        _patch(s.boxes, address(0xdead), address(0xdead), honestHash, keccak256(boxes.boxInitCode()));

        ShieldBoxes.Intent memory i = ShieldBoxes.Intent(ETH, 123, keccak256(""), makeAddr("victim"), uint64(block.timestamp + 1 days), 0);
        assertEq(boxes.boxInitCodeHash(), keccak256(boxes.boxInitCode()), "hash patched");
        address box = boxes.boxOf(i);
        vm.deal(box, 1 ether); // the depositor's payment
        // honest path: complete reverts (the deployed box refuses its own factory), the refund address is stuck too
        vm.expectRevert(ShieldBox.NotFactory.selector);
        boxes.complete(i, "");
        vm.prank(makeAddr("victim"));
        vm.expectRevert(ShieldBox.NotFactory.selector);
        boxes.refund(i, address(0));
        // the box can still be brought into existence by a zero-amount refund of a token it holds none of, and then its real factory takes the ETH
        vm.warp(block.timestamp + 2 days);
        boxes.refund(i, address(new MockToken()));
        assertGt(box.code.length, 0);
        uint256 before = attacker.balance;
        vm.prank(attacker);
        ShieldBox(payable(box)).move(address(0), attacker, 1 ether);
        assertEq(attacker.balance - before, 1 ether, "the box code's factory took the deposit");
    }

    /// WANTED: the rerun check refuses a box code whose factory is not this ShieldBoxes (fails on c1a4962d7, passes with DeployPoolV2-immutables.patch).
    function test_theRerunCheckRefusesABoxCodeWhoseFactoryIsAnotherAccount() public {
        ShieldBoxes boxes = ShieldBoxes(payable(s.boxes));
        address honestCode = boxes.boxCode();
        bytes32 honestHash = boxes.boxInitCodeHash();
        vm.prank(attacker);
        ShieldBox rogue = new ShieldBox();
        _patch(s.boxes, honestCode, address(rogue), bytes32(0), bytes32(0));
        _patch(s.boxes, address(0xdead), address(0xdead), honestHash, keccak256(boxes.boxInitCode()));
        vm.expectRevert(bytes("box factory"));
        h.check(s, verifierRuntime, _assets());
    }

    /// WANTED: ... nor a boxInitCodeHash that is not the hash of the init code boxes deploys with (boxOf would name addresses it can never deploy to).
    function test_theRerunCheckRefusesAStaleBoxInitCodeHash() public {
        ShieldBoxes boxes = ShieldBoxes(payable(s.boxes));
        _patch(s.boxes, address(0xdead), address(0xdead), boxes.boxInitCodeHash(), bytes32(uint256(0x1234)));
        vm.expectRevert(bytes("box init code hash"));
        h.check(s, verifierRuntime, _assets());
    }
}
