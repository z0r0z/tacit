// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, stdStorage, StdStorage} from "forge-std/Test.sol";
import {Intent, Call} from "../src/TacitV2Calls.sol";

interface ISwapBackRouter {
    function CORE() external view returns (address);
    function escrowOf(Intent calldata intent) external view returns (address);
    function execute(Intent calldata intent) external;
    function refund(Intent calldata intent, address token) external;
    function ran(address escrow) external view returns (bool);
}

interface ISwapBackCore {
    function tokenOf(bytes32 asset) external view returns (address);
    function owed(bytes32 asset, address to) external view returns (uint256);
    function totalOwed(bytes32 asset) external view returns (uint256);
    function pools(bytes32 asset) external view returns (uint64 pool, uint64 shares);
    function capOf(bytes32 asset) external view returns (uint64);
    function inChain(bytes32 asset) external view returns (uint256);
    function stale(bytes32 asset, uint256 shareCount, uint256 amount) external view returns (bool);
}

interface ISwapBackBoxes {
    function CHAIN() external view returns (address);
    function boxOf(bytes32 asset, address owner) external view returns (address);
    function epoch(address owner, bytes32 asset) external view returns (uint256);
    function completeDigest(
        address owner,
        bytes32 asset,
        uint256 shares,
        uint256 amount,
        bytes32 body,
        address refund,
        uint256 tip,
        address tipTo,
        uint64 validUntil
    ) external view returns (bytes32);
    function complete(
        bytes32 asset,
        address owner,
        uint256 shares,
        uint256 amount,
        bytes32 body,
        address refund,
        uint256 tip,
        address tipTo,
        uint64 validUntil,
        bytes calldata signature
    ) external;
}

interface ISwapBackErc20 {
    function balanceOf(address who) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

interface ISwapBackRouter02 {
    struct ExactInputParams {
        bytes path;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
    }

    function exactInput(ExactInputParams calldata params) external payable returns (uint256 amountOut);
    function unwrapWETH9(uint256 amountMinimum, address recipient) external payable;
    function multicall(bytes[] calldata data) external payable returns (bytes[] memory results);
}

interface ISwapBackQuoter {
    function quoteExactInput(bytes memory path, uint256 amountIn)
        external
        returns (uint256 amountOut, uint160[] memory sqrtPriceX96AfterList, uint32[] memory initializedTicksCrossedList, uint256 gasEstimate);
}

/// A private swap inside Starfish, against the LIVE beta core, the LIVE exit router (TacitV2Calls) and the LIVE deposit boxes
/// (TacitV2Boxes) on a mainnet fork: nothing is sent. One coin exits to the escrow of an intent whose one call is a Uniswap route into the
/// other coin, paid to a deposit box of the wallet's own keys; what is left of the exit's coin goes to that same key's box of the coin
/// that left; the keeper is paid the intent's bounty. The box is then completed into a deposit by its owner's signature, with a tip for
/// whoever sends it. These are the call lists the wallet builds (`swapPlan`), for all six pairs of ETH, DAI and wstETH.
/// The exit is credited to the escrow by writing the beta core's own `owed` and `totalOwed` (and funding it), as a landing that could
/// not push would have; the run pulls it with the core's `withdraw`. Run with `--fork-url`; skipped without a fork.
contract TacitV2CallsSwapBackForkTest is Test {
    using stdStorage for StdStorage;

    ISwapBackRouter constant ROUTER = ISwapBackRouter(0x000000000001D6c63B3B5A3013AB50215C407aFB);
    ISwapBackBoxes constant BOXES = ISwapBackBoxes(0x0000000000004a589bA6E2edA4B4f4909bba600c);
    address constant CORE = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant WSTETH = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant SWAP_ROUTER02 = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    ISwapBackQuoter constant QUOTER2 = ISwapBackQuoter(0x61fFE014bA17989E743c5F6cB21bF9697530B21e);
    address constant ADDRESS_THIS = address(2);
    address constant DAI_TOKEN = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    uint256 constant UNIT = 1e10;

    uint256 constant OWNER_PK = 0xB0C5A11CE;
    address owner = vm.addr(OWNER_PK);
    address keeper = vm.addr(0xC0FFEE13);

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from);

    function setUp() public {
        if (block.chainid != 1) {
            vm.skip(true);
            return;
        }
        require(keeper.code.length == 0 && keeper.balance == 0, "the test's keeper holds code or ether on this chain");
        require(ROUTER.CORE() == CORE, "the live router is not the beta core's");
        require(BOXES.CHAIN() == CORE, "the live boxes are not the beta core's");
        require(ISwapBackCore(CORE).tokenOf(WST) == WSTETH && ISwapBackCore(CORE).tokenOf(DAI) == DAI_TOKEN, "the assets are not the ones expected");
    }

    function _token(bytes32 asset) internal pure returns (address) {
        return asset == WST ? WSTETH : asset == DAI ? DAI_TOKEN : address(0);
    }

    /// The Uniswap route from one coin to another (ETH travels as WETH), as the wallet's `SWAP_PATHS` has it.
    function _path(bytes32 from, bytes32 to) internal pure returns (bytes memory) {
        if (from == DAI && to == ETH) return abi.encodePacked(DAI_TOKEN, uint24(100), USDC, uint24(500), WETH);
        if (from == WST && to == ETH) return abi.encodePacked(WSTETH, uint24(100), WETH);
        if (from == ETH && to == DAI) return abi.encodePacked(WETH, uint24(500), USDC, uint24(100), DAI_TOKEN);
        if (from == ETH && to == WST) return abi.encodePacked(WETH, uint24(100), WSTETH);
        if (from == DAI && to == WST) return abi.encodePacked(DAI_TOKEN, uint24(100), USDC, uint24(500), WETH, uint24(100), WSTETH);
        return abi.encodePacked(WSTETH, uint24(100), WETH, uint24(500), USDC, uint24(100), DAI_TOKEN);
    }

    function _bal(bytes32 asset, address who) internal view returns (uint256) {
        address t = _token(asset);
        return t == address(0) ? who.balance : ISwapBackErc20(t).balanceOf(who);
    }

    function _credit(bytes32 asset, address who, uint256 amount) internal {
        stdstore.target(CORE).sig("owed(bytes32,address)").with_key(asset).with_key(who).checked_write(amount);
        stdstore.target(CORE).sig("totalOwed(bytes32)").with_key(asset).checked_write(ISwapBackCore(CORE).totalOwed(asset) + amount);
        address t = _token(asset);
        if (t == address(0)) vm.deal(CORE, CORE.balance + amount);
        else deal(t, CORE, ISwapBackErc20(t).balanceOf(CORE) + amount);
    }

    /// The intent the wallet makes: `amount` exits, `bounty` of it pays the keeper, `dx` is swapped into `to` and paid to the owner's box
    /// of `to`; the rest of the exit's coin goes to the owner's box of `from`.
    function _intent(bytes32 from, bytes32 to, uint256 amount, uint256 bounty, uint256 dx, uint256 floor, uint256 nonce)
        internal
        view
        returns (Intent memory i)
    {
        address toBox = BOXES.boxOf(to, owner);
        bytes memory data;
        if (to == ETH) {
            bytes[] memory steps = new bytes[](2);
            steps[0] = abi.encodeCall(
                ISwapBackRouter02.exactInput,
                (ISwapBackRouter02.ExactInputParams({path: _path(from, to), recipient: ADDRESS_THIS, amountIn: dx, amountOutMinimum: floor}))
            );
            steps[1] = abi.encodeCall(ISwapBackRouter02.unwrapWETH9, (floor, toBox));
            data = abi.encodeCall(ISwapBackRouter02.multicall, (steps));
        } else {
            data = abi.encodeCall(
                ISwapBackRouter02.exactInput,
                (ISwapBackRouter02.ExactInputParams({path: _path(from, to), recipient: toBox, amountIn: dx, amountOutMinimum: floor}))
            );
        }
        i.asset = from;
        i.amount = amount;
        i.bounty = bounty;
        i.calls = new Call[](1);
        i.calls[0] = from == ETH
            ? Call({target: SWAP_ROUTER02, value: dx, token: address(0), amount: 0, push: false, data: data})
            : Call({target: SWAP_ROUTER02, value: 0, token: _token(from), amount: dx, push: false, data: data});
        i.to = toBox;
        i.refund = BOXES.boxOf(from, owner);
        i.deadline = uint64(block.timestamp + 6 hours);
        i.nonce = nonce;
    }

    struct Run {
        address escrow;
        address toBox;
        address refundBox;
        uint256 got;
        uint256 quoted;
    }

    /// The swap: the exit lands in the escrow, the keeper runs the intent, the bought coin is in the owner's box.
    function _swap(bytes32 from, bytes32 to, uint256 amount, uint256 bounty, uint256 spare) internal returns (Run memory r) {
        uint256 dx = amount - bounty - spare;
        (r.quoted,,,) = QUOTER2.quoteExactInput(_path(from, to), dx);
        uint256 floor = (r.quoted * 9900) / 10000;
        Intent memory i = _intent(from, to, amount, bounty, dx, floor, uint256(keccak256(abi.encode(from, to, amount))));
        r.escrow = ROUTER.escrowOf(i);
        r.toBox = i.to;
        r.refundBox = i.refund;
        assertTrue(r.toBox != r.refundBox, "one key, two boxes");
        _credit(from, r.escrow, amount);
        uint256 boxBefore = _bal(to, r.toBox);
        uint256 refundBefore = _bal(from, r.refundBox);
        uint256 keeperBefore = _bal(from, keeper);
        vm.prank(keeper);
        ROUTER.execute(i);
        r.got = _bal(to, r.toBox) - boxBefore;
        assertGe(r.got, floor, "the box holds at least the floor");
        assertEq(r.got, r.quoted, "exactly what the quoter said (nothing else moved the pools)");
        assertEq(_bal(from, keeper) - keeperBefore, bounty, "the keeper was paid the bounty");
        assertEq(_bal(from, r.refundBox) - refundBefore, spare, "what the swap left of the exit's coin is in the owner's box of that coin");
        assertEq(_bal(from, r.escrow), 0, "none of the exit's coin left in the escrow");
        assertEq(_bal(to, r.escrow), 0, "none of the bought coin left in the escrow");
        assertEq(r.escrow.balance, 0, "no ETH left in the escrow");
        assertEq(ISwapBackErc20(WETH).balanceOf(r.escrow), 0, "no WETH left in the escrow");
        assertEq(ISwapBackErc20(WETH).balanceOf(SWAP_ROUTER02), 0, "no WETH left in SwapRouter02");
        assertEq(SWAP_ROUTER02.balance, 0, "no ETH left in SwapRouter02");
        if (from != ETH) assertEq(ISwapBackErc20(_token(from)).allowance(r.escrow, SWAP_ROUTER02), 0, "no allowance left");
        assertEq(ISwapBackCore(CORE).owed(from, r.escrow), 0, "the credit pulled from the beta core");
        assertTrue(ROUTER.ran(r.escrow));
    }

    struct Completion {
        bytes32 asset;
        address box;
        uint256 amount;
        uint256 bought;
        bytes32 body;
        uint256 tip;
        uint64 validUntil;
    }

    /// What `units` of `asset` buy at the rate the last block left, rounded down (so the deposit is not stale).
    function _bought(bytes32 asset, uint256 units) internal view returns (uint256) {
        (uint64 pool, uint64 shares) = ISwapBackCore(CORE).pools(asset);
        uint256 v = asset == DAI ? 1e8 : 1e5;
        return (units * (uint256(shares) + v)) / (uint256(pool) + v);
    }

    function _signature(uint256 pk, Completion memory c) internal view returns (bytes memory) {
        bytes32 digest = BOXES.completeDigest(owner, c.asset, c.bought, c.amount, c.body, c.box, c.tip, keeper, c.validUntil);
        (uint8 sv, bytes32 sr, bytes32 ss) = vm.sign(pk, digest);
        return abi.encodePacked(sr, ss, sv);
    }

    function _send(Completion memory c, bytes memory signature) internal {
        vm.prank(keeper);
        BOXES.complete(c.asset, owner, c.bought, c.amount, c.body, c.box, c.tip, keeper, c.validUntil, signature);
    }

    /// The way back in: the box's owner signs its completion for everything it holds less the tip, anyone sends it, and the core
    /// records the deposit with the box as its refund address.
    function _complete(bytes32 asset, address box, uint256 tip) internal returns (uint256) {
        Completion memory c;
        c.asset = asset;
        c.box = box;
        c.tip = tip;
        c.amount = (_bal(asset, box) - tip) / UNIT;
        c.bought = _bought(asset, c.amount);
        c.body = keccak256(abi.encode("swap back", asset, c.amount)) & ~BODY_TOP_BITS;
        c.validUntil = uint64(block.timestamp + 1800);
        assertFalse(ISwapBackCore(CORE).stale(asset, c.bought, c.amount), "the deposit buys its shares at the rate now");
        uint256 coreBefore = _bal(asset, CORE);
        uint256 keeperBefore = _bal(asset, keeper);
        uint256 epochBefore = BOXES.epoch(owner, asset);
        bytes memory signature = _signature(OWNER_PK, c);
        vm.expectEmit(true, true, false, true, CORE);
        emit Deposited(asset, c.bought, c.amount, c.body, box, address(BOXES));
        _send(c, signature);
        assertEq(_bal(asset, CORE) - coreBefore, c.amount * UNIT, "the core took the deposit");
        assertEq(_bal(asset, keeper) - keeperBefore, tip, "the relay was paid its tip from the box");
        assertLt(_bal(asset, box), UNIT, "less than one value unit is left in the box");
        assertEq(BOXES.epoch(owner, asset), epochBefore + 1, "the box's epoch moved");
        return c.amount;
    }

    /// Whether the core has room for `amount` value units more of `asset` (a deposit past the cap is refused, and waits in its box).
    function _room(bytes32 asset, uint256 units) internal view returns (bool) {
        return ISwapBackCore(CORE).inChain(asset) + units <= ISwapBackCore(CORE).capOf(asset);
    }

    function _roundTrip(bytes32 from, bytes32 to, uint256 amount, uint256 bounty, uint256 spare, uint256 tip, string memory what) internal {
        Run memory r = _swap(from, to, amount, bounty, spare);
        emit log_named_decimal_uint(what, r.got, 18);
        if (!_room(to, r.got / UNIT)) {
            emit log_string("the pool has no room for this much now: the completion is not run (the coin waits in its box)");
            return;
        }
        uint256 landed = _complete(to, r.toBox, tip);
        assertGe(landed * UNIT + tip + UNIT, r.got, "everything the swap paid is deposited, less the tip and under one unit of dust");
    }

    function test_daiToEth_backIntoThePool() public {
        _roundTrip(DAI, ETH, 2_000 ether, 3 ether, 5e10, 0.0005 ether, "ETH for 1,997 DAI");
    }

    function test_wstethToEth_backIntoThePool() public {
        _roundTrip(WST, ETH, 2 ether, 0.0005 ether, 3e10, 0.0005 ether, "ETH for 1.9995 wstETH");
    }

    function test_ethToDai_backIntoThePool() public {
        _roundTrip(ETH, DAI, 1 ether, 0.0005 ether, 2e10, 1.5 ether, "DAI for 0.9995 ETH");
    }

    function test_ethToWsteth_backIntoThePool() public {
        _roundTrip(ETH, WST, 1 ether, 0.0005 ether, 2e10, 0.0004 ether, "wstETH for 0.9995 ETH");
    }

    function test_daiToWsteth_backIntoThePool() public {
        _roundTrip(DAI, WST, 2_000 ether, 3 ether, 5e10, 0.0004 ether, "wstETH for 1,997 DAI");
    }

    function test_wstethToDai_backIntoThePool() public {
        _roundTrip(WST, DAI, 1 ether, 0.0005 ether, 3e10, 1.5 ether, "DAI for 0.9995 wstETH");
    }

    function test_smallSwap_daiToEth() public {
        _roundTrip(DAI, ETH, 40 ether, 2 ether, 2e10, 0.0005 ether, "ETH for 38 DAI");
    }

    /// A price that moved past the floor fails the run whole, and it runs later once the price is back: here the same intent is refused
    /// with a floor above the pool's price, nothing leaves the escrow, and after the deadline the whole exit goes to the owner's box of
    /// the coin that left, from where its owner completes it back into the pool.
    function test_aMissedFloorKeepsTheExit_andItComesBackThroughTheBox() public {
        uint256 amount = 500 ether;
        (uint256 quoted,,,) = QUOTER2.quoteExactInput(_path(DAI, ETH), amount);
        Intent memory i = _intent(DAI, ETH, amount, 0, amount, quoted + 1, 99);
        address escrow = ROUTER.escrowOf(i);
        _credit(DAI, escrow, amount);
        vm.prank(keeper);
        vm.expectRevert();
        ROUTER.execute(i);
        assertFalse(ROUTER.ran(escrow));
        vm.warp(i.deadline + 1);
        uint256 before = ISwapBackErc20(DAI_TOKEN).balanceOf(i.refund);
        vm.prank(keeper);
        ROUTER.refund(i, DAI_TOKEN);
        assertEq(ISwapBackErc20(DAI_TOKEN).balanceOf(i.refund) - before, amount, "the whole exit is in the owner's DAI box");
        if (_room(DAI, amount / UNIT)) _complete(DAI, i.refund, 1.5 ether);
    }

    /// No one but the box's owner can move what a swap paid it: a completion signed by another key is refused.
    function test_onlyTheOwnersSignatureCompletesTheBox() public {
        Run memory r = _swap(WST, ETH, 1 ether, 0, 0);
        Completion memory c;
        c.asset = ETH;
        c.box = keeper;
        c.amount = r.got / UNIT;
        c.bought = _bought(ETH, c.amount);
        c.body = keccak256("thief") & ~BODY_TOP_BITS;
        c.validUntil = uint64(block.timestamp + 1800);
        bytes memory signature = _signature(0xBAD, c);
        vm.prank(keeper);
        vm.expectRevert();
        BOXES.complete(c.asset, owner, c.bought, c.amount, c.body, c.box, c.tip, keeper, c.validUntil, signature);
        assertEq(r.toBox.balance, r.got, "the box still holds the swap's ETH");
    }
}
