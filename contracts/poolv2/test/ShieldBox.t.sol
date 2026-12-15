// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {ShieldBox, ShieldBoxes} from "../src/ShieldBox.sol";
import {FlagVerifier, MockToken, RefusesEth} from "./PoolV2Mocks.sol";

/// A keeper whose tip payout tries to re-enter the factory (and records why it could not).
contract ReenteringKeeper {
    ShieldBoxes public boxes;
    ShieldBoxes.Intent public intent;
    bytes public lastError;

    constructor(ShieldBoxes b) {
        boxes = b;
    }

    function run(ShieldBoxes.Intent calldata i, bytes calldata memo) external {
        intent = i;
        boxes.complete(i, memo);
    }

    receive() external payable {
        ShieldBoxes.Intent memory i = intent;
        try boxes.refund(i, address(0)) {}
        catch (bytes memory e) {
            lastError = e;
        }
    }
}

/// A token whose transfer hook tries to re-enter the factory while a refund is moving it, and records why it could not.
contract ReenteringToken is MockToken {
    ShieldBoxes public boxes;
    ShieldBoxes.Intent public intent;
    bytes public lastError;
    bool public armed;

    function arm(ShieldBoxes b, ShieldBoxes.Intent calldata i) external {
        boxes = b;
        intent = i;
        armed = true;
    }

    function transfer(address to, uint256 amount) public override returns (bool ok) {
        if (armed) {
            armed = false;
            ShieldBoxes.Intent memory i = intent;
            try boxes.refund(i, address(this)) {}
            catch (bytes memory e) {
                lastError = e;
            }
        }
        return super.transfer(to, amount);
    }
}

/// A payer that forwards only Solidity's 2300-gas stipend.
contract StipendPayer {
    function pay(address payable to, uint256 value) external {
        to.transfer(value);
    }
}

contract ShieldBoxTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    Poseidon2Hasher hasher;
    FlagVerifier verifier;
    MockToken txbtc;
    ShieldedPoolV2 pool;
    ShieldBoxes boxes;
    address alice = makeAddr("alice");
    address payer = makeAddr("payer");
    address keeper = makeAddr("keeper");
    address stranger = makeAddr("stranger");

    function setUp() public {
        hasher = HasherStack.make();
        verifier = new FlagVerifier();
        txbtc = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(txbtc), UNIT);
        pool = new ShieldedPoolV2(IPoolV2Verifier(address(verifier)), IPoolV2Hasher(address(hasher)), cfg);
        boxes = new ShieldBoxes(pool);
        vm.deal(payer, 1000 ether);
    }

    function _memo() internal pure returns (bytes memory m) {
        m = new bytes(1152);
        m[5] = 0x55;
    }

    function _intent(uint256 asset, uint256 tip) internal view returns (ShieldBoxes.Intent memory) {
        return ShieldBoxes.Intent(asset, 0xabc, keccak256(_memo()), alice, uint64(block.timestamp + 1 days), tip);
    }

    function _pay(address to, uint256 value) internal {
        vm.prank(payer);
        (bool ok,) = to.call{value: value}("");
        assertTrue(ok);
    }

    // ─────────── complete ───────────

    function test_ethBoxCompletes() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0.001 ether);
        address box = boxes.boxOf(i);
        assertEq(box.code.length, 0);
        // paid before it exists, as by an old pool's withdrawal or an exchange
        _pay(box, 1.234567890123456789 ether);

        uint256 units = (1.234567890123456789 ether - 0.001 ether) / UNIT;
        vm.expectEmit(address(pool));
        emit ShieldedPoolV2.Shielded(ETH, address(boxes), hasher.h3(3, ETH, units, 0xabc), 0, uint64(units), 0xabc, _memo());
        vm.expectEmit(address(boxes));
        emit ShieldBoxes.Completed(box, ETH, 0, uint64(units), 0.001 ether);
        vm.prank(keeper);
        (uint256 index, uint64 got) = boxes.complete(i, _memo());
        assertEq(index, 0);
        assertEq(got, units);
        assertTrue(box.code.length != 0);
        assertEq(pool.held(ETH), units);
        assertEq(address(pool).balance, units * UNIT);
        assertEq(keeper.balance, 0.001 ether);
        // the part below one unit stays in the box
        assertEq(box.balance, (1.234567890123456789 ether - 0.001 ether) % UNIT);
        assertEq(address(boxes).balance, 0);

        // paid again: a second note to the same inner
        _pay(box, 0.5 ether);
        (index, got) = boxes.complete(i, _memo());
        assertEq(index, 2);
        assertEq(pool.held(ETH), units + got);
    }

    /// A deployed box takes a plain payment without running its proxy: a payer forwarding 2300 gas (`transfer`) pays it
    /// after its first complete, again and again, and a cold call to the box's code (2600 gas alone) never happens.
    function test_deployedBoxTakesAStipendPayment() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        _pay(box, 1 ether);
        boxes.complete(i, _memo());
        assertTrue(box.code.length != 0);
        StipendPayer p = new StipendPayer();
        vm.deal(address(p), 10 ether);
        for (uint256 k = 0; k < 3; k++) {
            // as in a transaction of its own: the box's code not yet touched (a proxy call to it would cost 2600 gas)
            vm.cool(boxes.boxCode());
            vm.cool(box);
            uint256 before = box.balance;
            p.pay(payable(box), 1 ether);
            assertEq(box.balance, before + 1 ether);
            boxes.complete(i, _memo());
        }
        assertEq(pool.held(ETH), 4 ether / UNIT);
        // the stipend alone (a call with value and no gas of its own) is enough
        vm.cool(boxes.boxCode());
        (bool ok,) = box.call{value: 1, gas: 0}("");
        assertTrue(ok);
    }

    function test_boxCodeIsTheProxyBehindThePaymentCheck() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        assertEq(keccak256(boxes.boxInitCode()), boxes.boxInitCodeHash());
        _pay(box, 1 ether);
        boxes.complete(i, _memo());
        assertEq(
            box.code,
            abi.encodePacked(hex"36600557005b", hex"3d3d3d3d363d3d37363d73", boxes.boxCode(), hex"5af43d3d93803e603057fd5bf3")
        );
        // a call with calldata runs ShieldBox's code: the factory it names, and its refusal of anyone else's `move`
        assertEq(ShieldBox(payable(box)).factory(), address(boxes));
        vm.expectRevert(ShieldBox.NotFactory.selector);
        ShieldBox(payable(box)).move(address(0), stranger, 1);
    }

    function test_tokenBoxCompletes() public {
        ShieldBoxes.Intent memory i = _intent(TXBTC, 100 * UNIT);
        address box = boxes.boxOf(i);
        txbtc.mint(box, 50_000 * UNIT + 7);
        vm.prank(keeper);
        (, uint64 units) = boxes.complete(i, _memo());
        assertEq(units, 49_900);
        assertEq(pool.held(TXBTC), 49_900);
        assertEq(txbtc.balanceOf(address(pool)), 49_900 * UNIT);
        assertEq(txbtc.balanceOf(keeper), 100 * UNIT);
        assertEq(txbtc.balanceOf(box), 7);
        assertEq(txbtc.allowance(address(boxes), address(pool)), 0);
    }

    function test_completeRefusals() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0.01 ether);
        address box = boxes.boxOf(i);
        vm.expectRevert(ShieldBoxes.TooLittle.selector);
        boxes.complete(i, _memo()); // empty
        _pay(box, 0.01 ether);
        vm.expectRevert(ShieldBoxes.TooLittle.selector);
        boxes.complete(i, _memo()); // only the tip
        _pay(box, UNIT - 1);
        vm.expectRevert(ShieldBoxes.TooLittle.selector);
        boxes.complete(i, _memo()); // under one unit past the tip
        _pay(box, 1);
        vm.expectRevert(ShieldBoxes.BadMemo.selector);
        boxes.complete(i, "");
        boxes.complete(i, _memo()); // exactly one unit
        assertEq(pool.held(ETH), 1);

        ShieldBoxes.Intent memory j = _intent(7, 0);
        vm.expectRevert(ShieldedPoolV2.UnknownAsset.selector);
        boxes.complete(j, _memo());
    }

    /// There is no cap: a box worth more than the old 10 ETH limit shields whole.
    function test_aLargeBoxShieldsWhole() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        _pay(box, 11 ether);
        boxes.complete(i, _memo());
        assertEq(pool.held(ETH), 11e8);
        assertEq(box.balance, 0);
    }

    // ─────────── refund ───────────

    function test_refund() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        _pay(box, 3 ether);
        txbtc.mint(box, 5); // a token paid by mistake

        vm.prank(stranger);
        vm.expectRevert(ShieldBoxes.NotYet.selector);
        boxes.refund(i, address(0));

        vm.expectEmit(address(boxes));
        emit ShieldBoxes.Refunded(box, address(0), alice, 3 ether);
        vm.prank(alice);
        assertEq(boxes.refund(i, address(0)), 3 ether);
        assertEq(alice.balance, 3 ether);

        // after the deadline anyone may send what is left back to the refund address
        vm.warp(i.deadline + 1);
        _pay(box, 1 ether);
        vm.startPrank(stranger);
        boxes.refund(i, address(0));
        boxes.refund(i, address(txbtc));
        vm.stopPrank();
        assertEq(alice.balance, 4 ether);
        assertEq(txbtc.balanceOf(alice), 5);
        assertEq(box.balance, 0);
        // nothing left: a no-op
        assertEq(boxes.refund(i, address(0)), 0);
    }

    function test_refundForcesEthToARefusingAddress() public {
        RefusesEth r = new RefusesEth();
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        i.refund = address(r);
        address box = boxes.boxOf(i);
        _pay(box, 2 ether);
        vm.prank(address(r));
        boxes.refund(i, address(0));
        assertEq(address(r).balance, 2 ether);
    }

    /// While a refund is moving a token, the token's own transfer hook cannot re-enter the factory.
    function test_reentryFromARefundedTokenIsRefused() public {
        ReenteringToken rt = new ReenteringToken();
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        rt.mint(box, 7);
        rt.arm(boxes, i);
        vm.prank(alice);
        boxes.refund(i, address(rt));
        assertEq(rt.balanceOf(alice), 7);
        assertEq(bytes4(rt.lastError()), ShieldBoxes.Busy.selector, "the hook was refused, not served");
    }

    // ─────────── guards ───────────

    function test_onlyTheFactoryMovesABoxsFunds() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0);
        address box = boxes.boxOf(i);
        _pay(box, 1 ether);
        vm.prank(alice);
        boxes.refund(i, address(0)); // deploys it
        _pay(box, 1 ether);
        vm.prank(stranger);
        vm.expectRevert(ShieldBox.NotFactory.selector);
        ShieldBox(payable(box)).move(address(0), stranger, 1 ether);
        ShieldBox code = ShieldBox(payable(boxes.boxCode()));
        vm.expectRevert(ShieldBox.NotFactory.selector);
        code.move(address(0), stranger, 0);
        assertEq(ShieldBox(payable(box)).factory(), address(boxes));
    }

    function test_factoryTakesEthOnlyDuringAComplete() public {
        vm.prank(payer);
        (bool ok,) = address(boxes).call{value: 1 ether}("");
        assertFalse(ok);
    }

    function test_reentryFromTheTipIsRefused() public {
        ReenteringKeeper k = new ReenteringKeeper(boxes);
        ShieldBoxes.Intent memory i = _intent(ETH, 0.01 ether);
        _pay(boxes.boxOf(i), 1 ether);
        k.run(i, _memo());
        assertEq(k.lastError(), abi.encodeWithSelector(ShieldBoxes.Busy.selector));
        assertEq(address(k).balance, 0.01 ether);
        assertEq(pool.held(ETH), 0.99 ether / UNIT);
    }

    function testFuzz_completeConservesEverything(uint96 paid, uint64 tip) public {
        paid = uint96(bound(paid, 1, 10 ether));
        ShieldBoxes.Intent memory i = _intent(ETH, tip);
        address box = boxes.boxOf(i);
        _pay(box, paid);
        vm.prank(keeper);
        try boxes.complete(i, _memo()) returns (uint256, uint64 units) {
            assertEq(uint256(units), (paid - tip) / UNIT);
            assertEq(uint256(units) * UNIT + tip + box.balance, paid);
            assertEq(keeper.balance, tip);
            assertEq(address(pool).balance, uint256(units) * UNIT);
        } catch (bytes memory e) {
            assertEq(e, abi.encodeWithSelector(ShieldBoxes.TooLittle.selector));
            assertTrue(paid <= tip || paid - tip < UNIT);
            assertEq(box.balance, paid);
        }
    }

    function test_gas() public {
        ShieldBoxes.Intent memory i = _intent(ETH, 0.001 ether);
        address box = boxes.boxOf(i);
        _pay(box, 1 ether);
        vm.prank(keeper);
        uint256 g = gasleft();
        boxes.complete(i, _memo());
        emit log_named_uint("complete, ETH, first (deploys the box)", g - gasleft());
        _pay(box, 1 ether);
        vm.prank(keeper);
        g = gasleft();
        boxes.complete(i, _memo());
        emit log_named_uint("complete, ETH, box exists", g - gasleft());
        bytes memory memo = _memo();
        vm.prank(payer);
        g = gasleft();
        pool.shield{value: 1 ether}(ETH, 1e8, 0xabc, memo);
        emit log_named_uint("pool.shield, ETH, direct (same tree state class)", g - gasleft());
    }
}
