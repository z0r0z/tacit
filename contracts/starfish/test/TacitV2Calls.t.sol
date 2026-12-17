// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitV2Calls, TacitV2CallBox, ICallsCore, Intent, Call} from "../src/TacitV2Calls.sol";

/// A token with what the router touches: balances, allowances, and an optional demand that an allowance is zero before it is set (as
/// USDT has).
contract CallsToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public zeroFirst;

    function setZeroFirst(bool z) external {
        zeroFirst = z;
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        require(!zeroFirst || a == 0 || allowance[msg.sender][s] == 0, "zero first");
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// The part of the core the router reads: assets 1 to 4 (ETH, TAC, DAI, wstETH), what an exit credited and the pull of it.
contract CallsCoreMock {
    uint256 public constant ASSETS = 4;
    mapping(bytes32 => address) internal tokens;
    mapping(bytes32 => mapping(address => uint256)) public owed;
    uint256 public pulls;
    bool public down;

    function setDown(bool d) external {
        down = d;
    }

    error BadAsset(bytes32 asset);

    constructor(address tac, address dai, address wst) {
        tokens[bytes32(uint256(2))] = tac;
        tokens[bytes32(uint256(3))] = dai;
        tokens[bytes32(uint256(4))] = wst;
    }

    /// As the core's: an asset it has not is an error, never a token.
    function tokenOf(bytes32 asset) public view returns (address) {
        if (asset == 0 || uint256(asset) > ASSETS) revert BadAsset(asset);
        return tokens[asset];
    }

    receive() external payable {}

    function setToken(bytes32 asset, address t) external {
        tokens[asset] = t;
    }

    /// An exit the core credited `to` (the test funds the core with it).
    function credit(bytes32 asset, address to, uint256 amount) external {
        owed[asset][to] += amount;
    }

    function withdraw(bytes32 asset, address to) external {
        uint256 a = owed[asset][to];
        require(!down, "down");
        require(a != 0, "nothing owed");
        owed[asset][to] = 0;
        ++pulls;
        address t = tokens[asset];
        if (t == address(0)) SafeTransferLib.safeTransferETH(to, a);
        else SafeTransferLib.safeTransfer(t, to, a);
    }
}

/// An exchange that pays whoever called it, or a named receiver, at two out for one in, and one that always fails.
contract CallsDex {
    receive() external payable {}

    function buyWithEth(CallsToken out) external payable {
        out.mint(msg.sender, msg.value * 2);
    }

    function buyWithEthTo(CallsToken out, address to) external payable {
        out.mint(to, msg.value * 2);
    }

    function sellForEth(CallsToken tokenIn, uint256 amountIn) external {
        tokenIn.transferFrom(msg.sender, address(this), amountIn);
        SafeTransferLib.safeTransferETH(msg.sender, amountIn / 2);
    }

    /// Pays for what it was sent (its whole balance of `tokenIn`), as a router that is pushed its input does.
    function sellPushed(CallsToken tokenIn, CallsToken tokenOut) external {
        uint256 b = tokenIn.balanceOf(address(this));
        tokenOut.mint(msg.sender, b * 2);
    }

    function pay() external payable {}

    /// Tries a purchase and returns normally whether or not it worked.
    function tryBuy(CallsToken out_, bool works) external payable {
        try this.maybeBuy(out_, msg.sender, msg.value, works) {} catch {}
    }

    function maybeBuy(CallsToken out_, address to, uint256 value, bool works) external {
        require(works, "inner");
        out_.mint(to, value * 2);
    }

    function boom() external pure {
        revert("boom");
    }

    function reenter(TacitV2Calls router, Intent calldata other) external {
        router.execute(other);
    }

    function reenterRefund(TacitV2Calls router, Intent calldata other, address token) external {
        router.refund(other, token);
    }
}

/// A keeper that tries to run another intent when it is paid its bounty (it is paid in ETH here, with 100,000 gas).
contract CallsKeeper {
    TacitV2Calls internal router;
    Intent internal other;
    bytes public lastError;
    uint256 public attempts;

    function arm(TacitV2Calls r, Intent calldata o) external {
        router = r;
        other = o;
    }

    function go(Intent calldata i) external {
        router.execute(i);
    }

    receive() external payable {
        if (address(router) == address(0)) return;
        ++attempts;
        try router.execute(other) {} catch (bytes memory e) {
            lastError = e;
        }
    }
}

contract CallsBase is Test {
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));

    CallsToken tac;
    CallsToken dai;
    CallsToken wst;
    CallsToken out; // a token the core does not know
    CallsCoreMock core;
    TacitV2Calls router;
    CallsDex dex;

    address user = address(0xAA11);
    address keeper = address(0xBEE);
    address other = address(0xC0FFEE);

    function setUp() public virtual {
        tac = new CallsToken();
        dai = new CallsToken();
        wst = new CallsToken();
        out = new CallsToken();
        core = new CallsCoreMock(address(tac), address(dai), address(wst));
        router = new TacitV2Calls(ICallsCore(address(core)), address(0), address(0));
        dex = new CallsDex();
        vm.deal(address(core), 1_000 ether);
        vm.deal(address(dex), 1_000 ether);
        dai.mint(address(core), 1_000_000e18);
        tac.mint(address(core), 1_000_000e18);
        vm.warp(1_000_000);
    }

    function _token(bytes32 asset) internal view returns (address) {
        return core.tokenOf(asset);
    }

    function _intent(bytes32 asset, uint256 amount) internal view returns (Intent memory i) {
        i.asset = asset;
        i.amount = amount;
        i.to = user;
        i.refund = user;
        i.deadline = uint64(block.timestamp + 1 hours);
        i.nonce = 1;
    }

    function _calls(Call memory a) internal pure returns (Call[] memory cs) {
        cs = new Call[](1);
        cs[0] = a;
    }

    function _call(address target, uint256 value, bytes memory data) internal pure returns (Call memory) {
        return Call({target: target, value: value, token: address(0), amount: 0, push: false, data: data});
    }

    function _outs(address t, uint256 min) internal pure returns (address[] memory ts, uint256[] memory ms) {
        ts = new address[](1);
        ms = new uint256[](1);
        ts[0] = t;
        ms[0] = min;
    }

    /// The core credits the escrow of `i` (an exit it could not push), the router pulls it.
    function _credit(Intent memory i) internal {
        core.credit(i.asset, router.escrowOf(i), i.amount);
    }

    /// The exit is paid straight to the escrow, as a push payout does inside the landing.
    function _push(Intent memory i) internal {
        address box = router.escrowOf(i);
        address t = _token(i.asset);
        if (t == address(0)) vm.deal(box, box.balance + i.amount);
        else CallsToken(t).mint(box, i.amount);
    }

    function _bal(address t, address who) internal view returns (uint256) {
        return t == address(0) ? who.balance : CallsToken(t).balanceOf(who);
    }
}

contract TacitV2CallsTest is CallsBase {
    // ──────────────────── the escrow ────────────────────

    function test_theEscrowCommitsToEveryFieldOfTheIntent() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 0.01 ether;
        (i.outTokens, i.minOuts) = _outs(address(out), 5);
        i.calls = _calls(_call(address(dex), 0.1 ether, abi.encodeCall(CallsDex.pay, ())));
        address e = router.escrowOf(i);
        assertEq(router.escrowOf(i), e, "stable");

        Intent memory m = _intent(ETH, 1 ether);
        m.bounty = i.bounty;
        m.outTokens = i.outTokens;
        m.minOuts = i.minOuts;
        m.calls = i.calls;
        assertEq(router.escrowOf(m), e, "equal fields, equal escrow");

        m.asset = TAC;
        assertTrue(router.escrowOf(m) != e, "asset");
        m.asset = ETH;
        m.amount += 1;
        assertTrue(router.escrowOf(m) != e, "amount");
        m.amount = i.amount;
        m.bounty += 1;
        assertTrue(router.escrowOf(m) != e, "bounty");
        m.bounty = i.bounty;
        m.to = other;
        assertTrue(router.escrowOf(m) != e, "to");
        m.to = i.to;
        m.refund = other;
        assertTrue(router.escrowOf(m) != e, "refund");
        m.refund = i.refund;
        m.deadline += 1;
        assertTrue(router.escrowOf(m) != e, "deadline");
        m.deadline = i.deadline;
        m.nonce += 1;
        assertTrue(router.escrowOf(m) != e, "nonce");
        m.nonce = i.nonce;
        m.minOuts = new uint256[](1);
        m.minOuts[0] = 6;
        assertTrue(router.escrowOf(m) != e, "minOuts");
        m.minOuts = i.minOuts;
        m.outTokens = new address[](1);
        m.outTokens[0] = address(dai);
        assertTrue(router.escrowOf(m) != e, "outTokens");
        m.outTokens = i.outTokens;
        // each field of a call
        Call memory k = i.calls[0];
        m.calls = _calls(Call(address(core), k.value, k.token, k.amount, k.push, k.data));
        assertTrue(router.escrowOf(m) != e, "call target");
        m.calls = _calls(Call(k.target, k.value + 1, k.token, k.amount, k.push, k.data));
        assertTrue(router.escrowOf(m) != e, "call value");
        m.calls = _calls(Call(k.target, k.value, address(dai), k.amount, k.push, k.data));
        assertTrue(router.escrowOf(m) != e, "call token");
        m.calls = _calls(Call(k.target, k.value, k.token, k.amount + 1, k.push, k.data));
        assertTrue(router.escrowOf(m) != e, "call amount");
        m.calls = _calls(Call(k.target, k.value, k.token, k.amount, !k.push, k.data));
        assertTrue(router.escrowOf(m) != e, "call push");
        m.calls = _calls(Call(k.target, k.value, k.token, k.amount, k.push, hex"01"));
        assertTrue(router.escrowOf(m) != e, "call data");
        m.calls = new Call[](2);
        m.calls[0] = k;
        m.calls[1] = k;
        assertTrue(router.escrowOf(m) != e, "another call count");
        m.calls = new Call[](0);
        assertTrue(router.escrowOf(m) != e, "no calls");
    }

    function test_theEscrowFollowsTheChainAndTheRouter() public {
        Intent memory i = _intent(ETH, 1 ether);
        address e = router.escrowOf(i);
        uint256 id = vm.getChainId(); // not block.chainid: under via_ir it may be read again after the change
        vm.chainId(id + 1);
        assertTrue(router.escrowOf(i) != e, "another chain");
        vm.chainId(id);
        assertEq(router.escrowOf(i), e);
        TacitV2Calls second = new TacitV2Calls(ICallsCore(address(core)), address(0), address(0));
        assertTrue(second.escrowOf(i) != e, "another router");
        assertTrue(second.BOX_IMPL() != router.BOX_IMPL());
    }

    function test_theEscrowTakesPaymentBeforeItExistsAndAfter() public {
        Intent memory i = _intent(ETH, 1 ether);
        address box = router.escrowOf(i);
        vm.deal(address(this), 10 ether);
        (bool ok,) = box.call{value: 1 ether}("");
        assertTrue(ok, "a plain send to the counterfactual address");
        assertEq(box.code.length, 0);
        router.execute(i);
        assertEq(box.code.length, 45, "a PUSH0 clone");
        (ok,) = box.call{value: 1 ether}(""); // after: through the clone's receive
        assertTrue(ok, "a plain send to the box");
        assertEq(box.balance, 1 ether);
        // what the core's push payout gives (10,000 gas, and the stipend) is enough for the clone's delegation to a cold implementation
        // (a sender that forwards only the 2,300 stipend may not manage it, as with any proxy: EIP-2929 prices that delegation at
        // 2,600; forge's EVM did not show it, so nothing here relies on it)
        vm.cool(router.BOX_IMPL());
        (ok,) = box.call{value: 1, gas: 10_000}("");
        assertTrue(ok, "10,000 gas, the core's push payout limit, can");
    }

    // ──────────────────── exit and call ────────────────────

    /// An ETH exit the core credited: the keeper's call pulls it, swaps half of it for a token through the exchange (which pays the
    /// escrow), and the router sweeps the token to the receiver, the keeper's bounty out of the exit and the rest of the ETH back.
    function test_anEthExitIsPulledSwappedAndSwept() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 0.01 ether;
        i.calls = _calls(_call(address(dex), 0.5 ether, abi.encodeCall(CallsDex.buyWithEth, (out))));
        (i.outTokens, i.minOuts) = _outs(address(out), 1 ether);
        i.to = other;
        _credit(i);
        address box = router.escrowOf(i);
        assertEq(box.balance, 0);
        vm.expectEmit(true, true, false, true, address(router));
        emit TacitV2Calls.Executed(box, keeper, 0.01 ether);
        vm.prank(keeper);
        router.execute(i);
        assertEq(core.pulls(), 1, "the credit was pulled");
        assertEq(keeper.balance, 0.01 ether, "the bounty");
        assertEq(out.balanceOf(other), 1 ether, "the swap's output, swept to the receiver");
        assertEq(user.balance, 1 ether - 0.01 ether - 0.5 ether, "the rest of the exit, to the refund address");
        assertEq(box.balance, 0);
        assertEq(out.balanceOf(box), 0);
        assertEq(address(router).balance, 0);
        assertEq(box.code.length, 45);
    }

    /// A token exit, the exchange pulls what the escrow approved; the approval is back to zero after.
    function test_aTokenExitIsApprovedSwappedAndSwept() public {
        Intent memory i = _intent(DAI, 1_000e18);
        i.bounty = 10e18;
        Call memory k = _call(address(dex), 0, abi.encodeCall(CallsDex.sellForEth, (dai, 600e18)));
        k.token = address(dai);
        k.amount = 600e18;
        i.calls = _calls(k);
        (i.outTokens, i.minOuts) = _outs(address(0), 300e18);
        _credit(i);
        vm.prank(keeper);
        router.execute(i);
        address box = router.escrowOf(i);
        assertEq(dai.balanceOf(keeper), 10e18, "the bounty in the exit's token");
        assertEq(dai.balanceOf(address(dex)), 600e18);
        assertEq(user.balance, 300e18, "the swap's ETH to the receiver");
        assertEq(dai.balanceOf(user), 390e18, "what the swap left of the exit");
        assertEq(dai.allowance(box, address(dex)), 0, "no approval left");
        assertEq(dai.balanceOf(box), 0);
    }

    /// A token handed over by transfer instead of approval.
    function test_aTokenCanBePushedToTheTarget() public {
        Intent memory i = _intent(DAI, 1_000e18);
        Call memory k = _call(address(dex), 0, abi.encodeCall(CallsDex.sellPushed, (dai, out)));
        k.token = address(dai);
        k.amount = 400e18;
        k.push = true;
        i.calls = _calls(k);
        (i.outTokens, i.minOuts) = _outs(address(out), 800e18);
        _push(i);
        vm.prank(keeper);
        router.execute(i);
        assertEq(core.pulls(), 0, "funded by the payout: nothing to pull");
        assertEq(out.balanceOf(user), 800e18);
        assertEq(dai.balanceOf(user), 600e18, "the rest of the exit");
        assertEq(dai.balanceOf(address(dex)), 400e18);
    }

    /// A push payout funds the escrow inside the landing: `execute` then pulls nothing.
    function test_aPushFundedEscrowPullsNothing() public {
        Intent memory i = _intent(ETH, 2 ether);
        i.calls = _calls(_call(address(dex), 1 ether, abi.encodeCall(CallsDex.pay, ())));
        _push(i);
        vm.prank(keeper);
        router.execute(i);
        assertEq(core.pulls(), 0);
        assertEq(address(dex).balance, 1_001 ether);
        assertEq(user.balance, 1 ether);
    }

    /// Dust at the address does not start a run (`amount` must be there), and a credit that covers the shortfall is pulled.
    function test_dustDoesNotStartARunAndACreditCoversTheShortfall() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(dex), 0.4 ether, abi.encodeCall(CallsDex.pay, ())));
        address box = router.escrowOf(i);
        vm.deal(box, 0.9 ether);
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(i);
        assertEq(box.balance, 0.9 ether, "nothing moved");
        assertEq(box.code.length, 0, "and no box was made");
        // 0.9 ether here and a credit of 0.1 ether: pulled, and it runs
        core.credit(ETH, box, 0.1 ether);
        router.execute(i);
        assertEq(core.pulls(), 1);
        assertEq(user.balance, 0.6 ether);
    }

    function test_aCreditThatDoesNotCoverTheAmountStillFails() public {
        Intent memory i = _intent(ETH, 1 ether);
        address box = router.escrowOf(i);
        core.credit(ETH, box, 0.5 ether);
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(i);
        assertEq(core.owed(ETH, box), 0.5 ether, "the pull reverted with the rest");
        assertEq(box.balance, 0);
    }

    /// No calls at all: the exit goes to the refund address less the bounty (a payment forwarder).
    function test_anIntentWithNoCallsForwardsTheExit() public {
        Intent memory i = _intent(WST, 4e18);
        i.bounty = 1e17;
        i.refund = other;
        _credit(i);
        wst.mint(address(core), 4e18);
        vm.prank(keeper);
        router.execute(i);
        assertEq(wst.balanceOf(keeper), 1e17);
        assertEq(wst.balanceOf(other), 4e18 - 1e17);
    }

    function test_theWholeAmountMayBeTheBounty() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 1 ether;
        _push(i);
        vm.prank(keeper);
        router.execute(i);
        assertEq(keeper.balance, 1 ether);
        assertEq(user.balance, 0);
    }

    /// A zero `to` is fine with no outputs. An intent runs once: a second payment to its escrow is refunded, before the deadline too,
    /// by anyone.
    function test_anIntentRunsOnce() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.to = address(0);
        i.calls = _calls(_call(address(dex), 0.25 ether, abi.encodeCall(CallsDex.pay, ())));
        address box = router.escrowOf(i);
        _push(i);
        router.execute(i);
        assertEq(user.balance, 0.75 ether);
        assertTrue(router.ran(box));
        vm.expectRevert(TacitV2Calls.AlreadyRan.selector);
        router.execute(i);
        _push(i); // paid again
        vm.expectRevert(TacitV2Calls.AlreadyRan.selector);
        router.execute(i);
        assertEq(box.balance, 1 ether, "nothing moved");
        assertLt(block.timestamp, i.deadline);
        vm.prank(keeper);
        router.refund(i, address(0));
        assertEq(user.balance, 1.75 ether);
        // and a later credit goes the same way
        _credit(i);
        router.refund(i, address(0));
        assertEq(user.balance, 2.75 ether);
    }

    /// A run that reverts is no run: the intent stays runnable.
    function test_aFailedRunDoesNotUseTheIntent() public {
        Intent memory i = _intent(ETH, 1 ether);
        (i.outTokens, i.minOuts) = _outs(address(out), 1);
        _push(i);
        address box = router.escrowOf(i);
        vm.expectRevert(TacitV2CallBox.ShortOutput.selector);
        router.execute(i);
        assertFalse(router.ran(box));
        out.mint(box, 1);
        router.execute(i);
        assertTrue(router.ran(box));
    }

    // ──────────────────── outputs and floors ────────────────────

    /// The exit's own asset is no output, ETH and a token alike, wherever it stands in the list.
    function test_theExitsAssetIsNoOutput() public {
        Intent memory i = _intent(ETH, 1 ether);
        (i.outTokens, i.minOuts) = _outs(address(0), 1);
        _push(i);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        Intent memory j = _intent(DAI, 100e18);
        j.outTokens = new address[](2);
        j.minOuts = new uint256[](2);
        j.outTokens[0] = address(out);
        j.outTokens[1] = address(dai);
        _push(j);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(j);
    }

    /// A target that handles an inner failure and returns normally: the floor is what refuses the run.
    function test_aFloorCatchesATargetThatSwallowsAFailure() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(dex), 0.5 ether, abi.encodeCall(CallsDex.tryBuy, (out, false))));
        (i.outTokens, i.minOuts) = _outs(address(out), 1 ether);
        _push(i);
        vm.expectRevert(TacitV2CallBox.ShortOutput.selector);
        router.execute(i);
        assertEq(router.escrowOf(i).balance, 1 ether);
        i.calls = _calls(_call(address(dex), 0.5 ether, abi.encodeCall(CallsDex.tryBuy, (out, true))));
        _push(i);
        router.execute(i);
        assertEq(out.balanceOf(user), 1 ether);
    }

    // ──────────────────── what an intent must be ────────────────────

    function test_anIntentMustBeWellFormed() public {
        Intent memory good = _intent(ETH, 1 ether);
        _push(good);
        Intent memory i = _intent(ETH, 1 ether);
        i.asset = bytes32(0);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i.asset = bytes32(uint256(5));
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i = _intent(ETH, 0);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i = _intent(ETH, 1 ether);
        i.bounty = 1 ether + 1;
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i = _intent(ETH, 1 ether);
        i.outTokens = new address[](1);
        vm.expectRevert(TacitV2Calls.BadIntent.selector); // outputs without floors
        router.execute(i);
        i = _intent(ETH, 1 ether);
        i.refund = address(0);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i.refund = address(router);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i.refund = address(core);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i = _intent(ETH, 1 ether);
        (i.outTokens, i.minOuts) = _outs(address(out), 0);
        i.to = address(0);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i.to = address(router);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        i.to = address(core);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.execute(i);
        // the good one runs
        router.execute(good);
    }

    function test_theDeadlineIsInclusiveAndEndsExecution() public {
        Intent memory i = _intent(ETH, 1 ether);
        _push(i);
        vm.warp(i.deadline);
        router.execute(i); // at the deadline
        _push(i);
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2Calls.Expired.selector);
        router.execute(i); // after it: expired, whether or not it ran
    }

    function test_theConstructorTakesACoreWithCode() public {
        vm.expectRevert(TacitV2Calls.BadCore.selector);
        new TacitV2Calls(ICallsCore(address(0xdead)), address(0), address(0));
        assertEq(address(router.CORE()), address(core));
    }

    // ──────────────────── calls that fail, targets that are refused ────────────────────

    function test_theCoreTheRouterAndTheEscrowAreNotTargets() public {
        Intent memory i = _intent(ETH, 1 ether);
        _push(i);
        address[2] memory refused = [address(core), address(router)];
        for (uint256 n; n < 2; ++n) {
            i.calls = _calls(_call(refused[n], 0, ""));
            _push(i);
            vm.expectRevert(TacitV2CallBox.BadTarget.selector);
            router.execute(i);
        }
        // the escrow itself cannot be named in its own intent (its address is the hash of the intent), but the box refuses it all the
        // same: a clone made for a first intent, named by a second whose escrow it is not, is just another address
        Intent memory first = _intent(ETH, 1 ether);
        first.nonce = 77;
        address firstBox = router.escrowOf(first);
        i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(firstBox, 0, ""));
        _push(i);
        router.execute(i); // an empty call to another escrow is just a call to an address
    }

    /// A call to the zero address with value would burn the ETH (and one with a token pushed, send it nowhere): it is no target, with or
    /// without value, and the funds stay.
    function test_theZeroAddressIsNotATarget() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(0), 0.5 ether, ""));
        _push(i);
        address box = router.escrowOf(i);
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(i);
        assertEq(box.balance, 1 ether, "nothing burnt");
        assertEq(address(0).balance, 0);
        i.calls = _calls(_call(address(0), 0, "")); // another escrow: fund it
        _push(i);
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(i);
        Call memory k = _call(address(0), 0, "");
        k.token = address(dai);
        k.amount = 1e18;
        k.push = true;
        Intent memory j = _intent(DAI, 10e18);
        j.calls = _calls(k);
        _push(j);
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(j);
        assertEq(dai.balanceOf(address(0)), 0, "no token pushed to the zero address");
    }

    /// A call with data to an address with no code succeeds and does nothing, so a mistyped target would look like a run that worked
    /// and the intent's outputs would be paid out of a swap that never happened: it is refused. An empty call with value to a plain
    /// address is still a payment.
    function test_aCallWithDataToAnAddressWithNoCodeIsRefused() public {
        address nobody = address(0xDEADBEEF);
        assertEq(nobody.code.length, 0);
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(nobody, 0, hex"12345678"));
        _push(i);
        address box = router.escrowOf(i);
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(i);
        assertEq(box.balance, 1 ether, "the funds stay");
        // the same with value: still refused
        i.nonce = 2;
        i.calls = _calls(_call(nobody, 0.5 ether, hex"12345678"));
        _push(i);
        vm.expectRevert(TacitV2CallBox.BadTarget.selector);
        router.execute(i);
        assertEq(nobody.balance, 0);
        // an empty call with value is a payment to a plain address, and still works
        i.nonce = 3;
        i.calls = _calls(_call(nobody, 0.5 ether, ""));
        _push(i);
        router.execute(i);
        assertEq(nobody.balance, 0.5 ether);
        // a target with code still takes data
        i.nonce = 4;
        i.calls = _calls(_call(address(dex), 0.2 ether, abi.encodeCall(CallsDex.pay, ())));
        _push(i);
        router.execute(i);
    }

    /// An address that holds what it is sent for good is no `refund` or `to`: any of the core's tokens, the escrow's code, the boxes and
    /// the zap. The checks hold in every order the intent names them.
    function test_theTokensTheEscrowCodeTheBoxesAndTheZapAreNoRefundOrOutputAddress() public {
        address boxes = address(0xB0B5);
        address zap = address(0x2A9);
        TacitV2Calls r = new TacitV2Calls(ICallsCore(address(core)), boxes, zap);
        address[7] memory refused =
            [address(tac), address(dai), address(wst), r.BOX_IMPL(), boxes, zap, address(r)];
        for (uint256 n; n < refused.length; ++n) {
            Intent memory i = _intent(ETH, 1 ether);
            i.refund = refused[n];
            vm.expectRevert(TacitV2Calls.BadIntent.selector);
            r.execute(i);
            vm.expectRevert(TacitV2Calls.BadIntent.selector);
            r.refund(i, address(0));
            i = _intent(ETH, 1 ether);
            (i.outTokens, i.minOuts) = _outs(address(out), 0);
            i.to = refused[n];
            vm.expectRevert(TacitV2Calls.BadIntent.selector);
            r.execute(i);
        }
        // a token the core is switched to later is refused too (the router asks the core each time)
        CallsToken switched = new CallsToken();
        core.setToken(bytes32(uint256(2)), address(switched));
        Intent memory j = _intent(ETH, 1 ether);
        j.refund = address(switched);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        r.execute(j);
        // the token TAC was when the router was made stays refused after the switch
        j.refund = address(tac);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        r.execute(j);
        // an ordinary address is fine
        j.refund = user;
        vm.deal(r.escrowOf(j), 1 ether);
        r.execute(j);
    }

    function test_aFailingCallRevertsWholeWithItsOwnReasonAndTheFundsStay() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 0.1 ether;
        Call[] memory cs = new Call[](2);
        cs[0] = _call(address(dex), 0.2 ether, abi.encodeCall(CallsDex.pay, ()));
        cs[1] = _call(address(dex), 0, abi.encodeCall(CallsDex.boom, ()));
        i.calls = cs;
        _push(i);
        address box = router.escrowOf(i);
        vm.prank(keeper);
        vm.expectRevert(bytes("boom"));
        router.execute(i);
        assertEq(box.balance, 1 ether, "nothing moved");
        assertEq(keeper.balance, 0, "no bounty for a run that failed");
        assertEq(address(dex).balance, 1_000 ether);
        assertEq(box.code.length, 0, "and the box was not made");
    }

    function test_anOutputBelowItsFloorRevertsWhole() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(dex), 0.5 ether, abi.encodeCall(CallsDex.buyWithEth, (out))));
        (i.outTokens, i.minOuts) = _outs(address(out), 1 ether + 1); // the swap gives 1 ether
        _push(i);
        vm.expectRevert(TacitV2CallBox.ShortOutput.selector);
        router.execute(i);
        assertEq(out.balanceOf(user), 0);
        assertEq(router.escrowOf(i).balance, 1 ether);
    }

    /// A call to a contract that fails with no data, and one that sends value to an address with no code, behave as a call does.
    function test_aCallToNothingIsACallToNothing() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(other, 0.3 ether, ""));
        _push(i);
        router.execute(i);
        assertEq(other.balance, 0.3 ether);
        assertEq(user.balance, 0.7 ether);
        Intent memory j = _intent(ETH, 1 ether);
        j.nonce = 2;
        j.calls = _calls(_call(address(dex), 0, hex"deadbeef")); // no such function, no fallback, no data back
        _push(j);
        vm.expectRevert();
        router.execute(j);
    }

    /// An approval is set back to zero after the call, so a token that wants it zero before it is set can be approved again by the next
    /// call, and a target cannot spend what was approved after the call returns.
    function test_anApprovalIsResetEvenForATokenThatWantsZeroFirst() public {
        dai.setZeroFirst(true);
        Intent memory i = _intent(DAI, 1_000e18);
        Call[] memory cs = new Call[](2);
        for (uint256 n; n < 2; ++n) {
            cs[n] = _call(address(dex), 0, abi.encodeCall(CallsDex.sellForEth, (dai, 100e18)));
            cs[n].token = address(dai);
            cs[n].amount = 100e18;
        }
        i.calls = cs;
        _push(i);
        router.execute(i);
        assertEq(dai.allowance(router.escrowOf(i), address(dex)), 0);
        assertEq(dai.balanceOf(address(dex)), 200e18);
        assertEq(dai.balanceOf(user), 800e18);
    }

    // ──────────────────── refund ────────────────────

    function test_refundWaitsForTheDeadlineThenSendsWhatIsThere() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.refund = other;
        i.calls = _calls(_call(address(dex), 0, abi.encodeCall(CallsDex.boom, ())));
        _push(i);
        address box = router.escrowOf(i);
        vm.expectRevert(bytes("boom"));
        router.execute(i); // keeps failing
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        vm.warp(i.deadline); // at the deadline: still not
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2Calls.Expired.selector);
        router.execute(i);
        vm.expectEmit(true, true, true, true, address(router));
        emit TacitV2Calls.Refunded(box, address(0), other, 1 ether);
        vm.prank(keeper); // anyone sends it
        router.refund(i, address(0));
        assertEq(other.balance, 1 ether);
        assertEq(box.balance, 0);
        assertEq(box.code.length, 45);
        vm.expectRevert(TacitV2Calls.NothingToRefund.selector);
        router.refund(i, address(0));
    }

    /// A payout that comes late (after the first refund) is never stranded: the escrow is persistent and refund works again, for any
    /// token the escrow came to hold, the exit's asset included, whether it was pushed or credited.
    function test_aLatePaymentIsRefundedAgainAndAnyTokenIs() public {
        Intent memory i = _intent(DAI, 100e18);
        i.refund = other;
        address box = router.escrowOf(i);
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2Calls.NothingToRefund.selector);
        router.refund(i, address(dai));
        assertEq(box.code.length, 0, "an empty refund makes no box");
        dai.mint(box, 5e18); // a late push
        router.refund(i, address(dai));
        assertEq(dai.balanceOf(other), 5e18);
        core.credit(DAI, box, 100e18); // a late credit, pulled by the refund of the exit's asset
        router.refund(i, address(dai));
        assertEq(dai.balanceOf(other), 105e18);
        assertEq(core.pulls(), 1);
        out.mint(box, 7); // a token nobody asked for
        router.refund(i, address(out));
        assertEq(out.balanceOf(other), 7);
        vm.deal(box, 3 wei);
        router.refund(i, address(0));
        assertEq(other.balance, 3);
    }

    /// An intent whose `asset` is none of the core's (a wallet's mistake: no exit pays one) cannot run, and what its escrow holds (a
    /// payment sent to the address, what an exit of a real asset paid it) is still refunded: the refund never asks the core for the token
    /// of an asset it has not (the core's `tokenOf` reverts for it).
    function test_anIntentWithABadAssetIsStillRefunded() public {
        bytes32[3] memory bad = [bytes32(0), bytes32(uint256(5)), bytes32(type(uint256).max)];
        for (uint256 n; n < 3; ++n) {
            Intent memory i = _intent(bad[n], 1 ether);
            i.deadline = uint64(vm.getBlockTimestamp() + 1 hours); // (the via-IR build may hold block.timestamp from before the warp)
            i.refund = other;
            address box = router.escrowOf(i);
            vm.deal(box, 1 ether);
            dai.mint(box, 7e18);
            vm.expectRevert(TacitV2Calls.BadIntent.selector);
            router.execute(i);
            vm.expectRevert(TacitV2Calls.NotExpired.selector);
            router.refund(i, address(0)); // no asset, no exit token: the deadline is the only way
            vm.warp(i.deadline + 1);
            uint256 ethBefore = other.balance;
            uint256 daiBefore = dai.balanceOf(other);
            router.refund(i, address(0));
            router.refund(i, address(dai));
            assertEq(other.balance - ethBefore, 1 ether);
            assertEq(dai.balanceOf(other) - daiBefore, 7e18);
        }
    }

    /// An exit that paid a unit short of the intent's amount (the pool moved between the wallet's quote and the block) leaves the intent
    /// unrunnable: the refund of the exit's token does not wait for the deadline then, pushed or credited. An escrow that holds the amount
    /// still waits, and so does any other token.
    function test_aShortExitIsRefundedAtOnceAndAFundedEscrowWaits() public {
        Intent memory i = _intent(DAI, 100e18);
        i.refund = other;
        address box = router.escrowOf(i);
        // nothing paid yet: nothing to send
        vm.prank(other);
        vm.expectRevert(TacitV2Calls.NothingToRefund.selector);
        router.refund(i, address(dai));
        // an exit that paid 1 short, pushed
        dai.mint(box, 100e18 - 1);
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(i);
        out.mint(box, 5);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(out)); // another token waits for the deadline
        assertLt(block.timestamp, i.deadline);
        vm.prank(other);
        router.refund(i, address(dai));
        assertEq(dai.balanceOf(other), 100e18 - 1);
        assertEq(dai.balanceOf(box), 0);
        // the same, credited and not pushed: the refund pulls it first
        Intent memory j = _intent(DAI, 100e18);
        j.refund = other;
        j.nonce = 2;
        core.credit(DAI, router.escrowOf(j), 100e18 - 1);
        vm.prank(other);
        router.refund(j, address(dai));
        assertEq(dai.balanceOf(other), 2 * (100e18 - 1));
        // an escrow that holds the amount is the run's until the deadline, whoever asks, pushed or credited
        Intent memory k = _intent(DAI, 100e18);
        k.nonce = 3;
        _push(k);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(k, address(dai));
        Intent memory m = _intent(DAI, 100e18);
        m.nonce = 4;
        core.credit(DAI, router.escrowOf(m), 100e18);
        vm.prank(user); // its refund address
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(m, address(dai)); // the credit is pulled, found whole, and the refund reverts with the pull
        assertEq(core.owed(DAI, router.escrowOf(m)), 100e18, "still owed: the revert undid the pull");
        router.execute(m); // and the run takes it
        assertEq(dai.balanceOf(user), 100e18);
    }

    /// A refund of a short escrow takes nothing the run could have used: the exit lands in full afterwards, and the intent runs.
    function test_afterAnEarlyRefundTheFullExitStillRuns() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.refund = other;
        address box = router.escrowOf(i);
        vm.deal(box, 1 wei);
        vm.prank(other);
        router.refund(i, address(0));
        assertEq(other.balance, 1);
        _push(i);
        router.execute(i);
        assertEq(other.balance, 1 ether + 1, "the run's rest goes to the refund address");
    }

    /// An intent paid in two parts: between the parts, only its refund or output address can send the first back.
    function test_anEarlyRefundIsForThePartiesOfTheIntent() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.refund = other;
        i.to = user;
        address box = router.escrowOf(i);
        vm.deal(box, 0.4 ether);
        vm.prank(keeper);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        uint256 snap = vm.snapshotState();
        vm.prank(user); // the output address
        router.refund(i, address(0));
        assertEq(other.balance, 0.4 ether);
        vm.revertToState(snap);
        vm.prank(other); // the refund address
        router.refund(i, address(0));
        assertEq(other.balance, 0.4 ether);
        vm.deal(box, 1 ether);
        vm.prank(other);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0)); // whole: the run's until the deadline, for the parties too
    }

    /// An intent that pays deposit boxes has no party that can call: the canceller it names can send the early refund, no one else.
    function test_theCancellerMaySendTheEarlyRefund() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.refund = address(new CallsDex());
        i.to = address(new CallsDex());
        i.canceller = keeper;
        address box = router.escrowOf(i);
        vm.deal(box, 1 ether - 1);
        vm.prank(user);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0));
        vm.prank(keeper);
        router.refund(i, address(0));
        assertEq(i.refund.balance, 1 ether - 1);
        assertEq(box.balance, 0);
        vm.deal(box, 1 ether);
        vm.prank(keeper);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(0)); // whole: the run's until the deadline
    }

    /// TAC paid to an escrow before the core switched TAC is no run's any more: a party takes it back without the deadline.
    function test_oldTacIsRefundableByAPartyOnceTacIsSwitched() public {
        Intent memory i = _intent(bytes32(uint256(2)), 100e18);
        i.deadline = type(uint64).max;
        i.refund = other;
        address box = router.escrowOf(i);
        tac.mint(box, 100e18);
        vm.prank(other);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(tac)); // no switch yet: it is the run's
        core.setToken(bytes32(uint256(2)), address(new CallsToken()));
        vm.prank(keeper);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(tac)); // and a party's only
        Intent memory j = _intent(DAI, 100e18);
        j.deadline = type(uint64).max;
        j.refund = other;
        tac.mint(router.escrowOf(j), 1e18);
        vm.prank(other);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(j, address(tac)); // only for a TAC intent
        vm.prank(other);
        router.refund(i, address(tac));
        assertEq(tac.balanceOf(other), 100e18);
    }

    /// A core that does not pay a credit now does not hold up the refund of what the escrow already holds, after the deadline. Before
    /// it, an unpaid credit allows no early refund.
    function test_aCoreThatCannotPayDoesNotBlockTheRefundOfWhatIsHeld() public {
        Intent memory i = _intent(DAI, 100e18);
        i.refund = other;
        address box = router.escrowOf(i);
        dai.mint(box, 40e18);
        core.credit(DAI, box, 60e18);
        core.setDown(true);
        vm.prank(other);
        vm.expectRevert(TacitV2Calls.NotExpired.selector);
        router.refund(i, address(dai));
        vm.warp(i.deadline + 1);
        router.refund(i, address(dai));
        assertEq(dai.balanceOf(other), 40e18);
        assertEq(core.owed(DAI, box), 60e18, "still owed");
        core.setDown(false);
        router.refund(i, address(dai));
        assertEq(dai.balanceOf(other), 100e18);
    }

    /// A refund of another token does not pull the exit's credit.
    function test_refundOfAnotherTokenLeavesTheCreditAlone() public {
        Intent memory i = _intent(DAI, 100e18);
        address box = router.escrowOf(i);
        core.credit(DAI, box, 100e18);
        out.mint(box, 1);
        vm.warp(i.deadline + 1);
        router.refund(i, address(out));
        assertEq(core.pulls(), 0);
        assertEq(core.owed(DAI, box), 100e18);
    }

    function test_refundGoesToAValidRefundAddressOnly() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.refund = address(router);
        vm.warp(i.deadline + 1);
        vm.expectRevert(TacitV2Calls.BadIntent.selector);
        router.refund(i, address(0));
    }

    /// An exit that landed after the deadline is still the user's: nothing runs, the refund sends it.
    function test_anExitThatLandedTooLateIsRefunded() public {
        Intent memory i = _intent(ETH, 1 ether);
        vm.warp(i.deadline + 10);
        _push(i);
        vm.expectRevert(TacitV2Calls.Expired.selector);
        router.execute(i);
        router.refund(i, address(0));
        assertEq(user.balance, 1 ether);
    }

    /// The core's TAC changed between the exit and the run (governance switched it): the run finds none of the new token and waits, and the
    /// refund still returns the old one.
    function test_aTokenSwitchedBeforeTheRunIsRefundedInTheOldOne() public {
        Intent memory i = _intent(TAC, 10e18);
        _push(i);
        CallsToken fresh = new CallsToken();
        core.setToken(TAC, address(fresh));
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(i);
        vm.warp(i.deadline + 1);
        router.refund(i, address(tac)); // the old one the escrow holds
        assertEq(tac.balanceOf(user), 10e18);
    }

    // ──────────────────── who can do what ────────────────────

    function test_aRelayerCannotChangeWhatTheExitPaysFor() public {
        Intent memory honest = _intent(ETH, 1 ether);
        honest.bounty = 0.01 ether;
        _push(honest);
        Intent memory swapped = _intent(ETH, 1 ether);
        swapped.bounty = 0.01 ether;
        swapped.to = address(0xE711);
        swapped.refund = address(0xE711);
        vm.expectRevert(TacitV2Calls.NotFunded.selector);
        router.execute(swapped); // another escrow: nothing there
        assertEq(router.escrowOf(honest).balance, 1 ether);
        vm.prank(keeper);
        router.execute(honest);
        assertEq(user.balance, 1 ether - 0.01 ether);
        assertEq(address(0xE711).balance, 0);
    }

    function test_onlyTheRouterMovesAnEscrow() public {
        Intent memory i = _intent(ETH, 1 ether);
        _push(i);
        router.execute(i);
        address box = router.escrowOf(i);
        vm.deal(box, 1 ether);
        vm.expectRevert(TacitV2CallBox.NotRouter.selector);
        TacitV2CallBox(payable(box)).release(address(0), address(this), 1 ether);
        vm.expectRevert(TacitV2CallBox.NotRouter.selector);
        TacitV2CallBox(payable(box)).run(i, address(0), address(this));
        // nor the code the clones delegate to
        address impl = router.BOX_IMPL();
        vm.expectRevert(TacitV2CallBox.NotRouter.selector);
        TacitV2CallBox(payable(impl)).release(address(0), address(this), 1);
        assertEq(box.balance, 1 ether);
    }

    function test_theRouterTakesNoPaymentAndHoldsNothing() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(router).call{value: 1 wei}("");
        assertFalse(ok, "no receive");
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 1;
        i.calls = _calls(_call(address(dex), 0.1 ether, abi.encodeCall(CallsDex.buyWithEth, (out))));
        (i.outTokens, i.minOuts) = _outs(address(out), 1);
        _push(i);
        router.execute(i);
        assertEq(address(router).balance, 0);
        assertEq(out.balanceOf(address(router)), 0);
        assertEq(router.CORE().ASSETS(), 4);
    }

    function test_announcePublishesTheIntentAndMovesNothing() public {
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(dex), 0, abi.encodeCall(CallsDex.pay, ())));
        address box = router.escrowOf(i);
        vm.expectEmit(true, false, false, true, address(router));
        emit TacitV2Calls.Announced(box, i);
        vm.prank(other); // anyone
        router.announce(i);
        assertEq(box.code.length, 0);
        assertEq(address(router).balance, 0);
    }

    // ──────────────────── reentrancy ────────────────────

    function test_aCallCannotReenterTheRouter() public {
        Intent memory second = _intent(ETH, 1 ether);
        second.nonce = 9;
        _push(second);
        Intent memory i = _intent(ETH, 1 ether);
        i.calls = _calls(_call(address(dex), 0, abi.encodeCall(CallsDex.reenter, (router, second))));
        _push(i);
        vm.expectRevert(TacitV2Calls.Reentered.selector);
        router.execute(i);
        // nor the refund
        i.calls = _calls(_call(address(dex), 0, abi.encodeCall(CallsDex.reenterRefund, (router, second, address(0)))));
        vm.warp(i.deadline + 1);
        vm.warp(i.deadline); // inside the window: execute runs, and its call tries refund
        _push(i);
        vm.expectRevert(TacitV2Calls.Reentered.selector);
        router.execute(i);
    }

    function test_aKeeperPaidItsBountyCannotReenterEither() public {
        CallsKeeper k = new CallsKeeper();
        Intent memory second = _intent(ETH, 1 ether);
        second.nonce = 9;
        _push(second);
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 0.1 ether;
        _push(i);
        k.arm(router, second);
        k.go(i);
        assertEq(k.attempts(), 1, "it was paid");
        assertEq(address(k).balance, 0.1 ether);
        assertEq(bytes4(k.lastError()), TacitV2Calls.Reentered.selector, "and could not re-enter");
        assertEq(router.escrowOf(second).balance, 1 ether, "the other escrow is untouched");
    }

    // ──────────────────── conservation ────────────────────

    /// Whatever the amounts, an ETH exit is split between the keeper, the target and the refund address exactly, and nothing stays.
    function testFuzz_anExitIsSplitExactly(uint96 amount, uint96 bounty, uint96 value) public {
        amount = uint96(bound(amount, 1, 1_000 ether));
        bounty = uint96(bound(bounty, 0, amount));
        value = uint96(bound(value, 0, amount - bounty));
        Intent memory i = _intent(ETH, amount);
        i.bounty = bounty;
        i.calls = _calls(_call(address(dex), value, abi.encodeCall(CallsDex.pay, ())));
        _push(i);
        address box = router.escrowOf(i);
        uint256 dexBefore = address(dex).balance;
        vm.prank(keeper);
        router.execute(i);
        assertEq(keeper.balance, bounty);
        assertEq(address(dex).balance - dexBefore, value);
        assertEq(user.balance, amount - bounty - value);
        assertEq(box.balance, 0);
        assertEq(address(router).balance, 0);
    }

    /// Whatever a run does, only the intent's receivers and its targets gain: the escrow ends empty of the exit's asset.
    function testFuzz_aTokenExitIsSplitExactly(uint96 amount, uint96 bounty, uint96 pushed) public {
        amount = uint96(bound(amount, 1, 1_000_000e18));
        bounty = uint96(bound(bounty, 0, amount));
        pushed = uint96(bound(pushed, 0, amount - bounty));
        Intent memory i = _intent(DAI, amount);
        i.bounty = bounty;
        Call memory k = _call(address(dex), 0, abi.encodeCall(CallsDex.sellPushed, (dai, out)));
        k.token = address(dai);
        k.amount = pushed;
        k.push = true;
        i.calls = _calls(k);
        (i.outTokens, i.minOuts) = _outs(address(out), 0);
        _push(i);
        vm.prank(keeper);
        router.execute(i);
        assertEq(dai.balanceOf(keeper), bounty);
        assertEq(dai.balanceOf(address(dex)), pushed);
        assertEq(dai.balanceOf(user), amount - bounty - pushed);
        assertEq(dai.balanceOf(router.escrowOf(i)), 0);
        assertEq(out.balanceOf(user), uint256(pushed) * 2);
    }

    // ──────────────────── gas ────────────────────

    function test_gas_executeAndRefund() public {
        // an ETH exit with one swap call, a token output, a bounty, the box made by this run
        Intent memory i = _intent(ETH, 1 ether);
        i.bounty = 0.01 ether;
        i.calls = _calls(_call(address(dex), 0.5 ether, abi.encodeCall(CallsDex.buyWithEth, (out))));
        (i.outTokens, i.minOuts) = _outs(address(out), 1 ether);
        _push(i);
        uint256 g = gasleft();
        vm.prank(keeper);
        router.execute(i);
        emit log_named_uint("execute: ETH exit pushed, 1 swap call, 1 output, bounty, box created", g - gasleft());
        // the same with the box there (made by an early refund of dust)
        Intent memory j = _intent(ETH, 1 ether);
        j.nonce = 11;
        j.bounty = 0.01 ether;
        j.calls = i.calls;
        j.outTokens = i.outTokens;
        j.minOuts = i.minOuts;
        vm.deal(router.escrowOf(j), 1);
        vm.prank(user);
        router.refund(j, address(0));
        _push(j);
        g = gasleft();
        vm.prank(keeper);
        router.execute(j);
        emit log_named_uint("execute: the same, box already there", g - gasleft());
        // a token exit credited by the core: the pull, an approval, a swap to ETH
        Intent memory t = _intent(DAI, 1_000e18);
        t.bounty = 10e18;
        Call memory k = _call(address(dex), 0, abi.encodeCall(CallsDex.sellForEth, (dai, 600e18)));
        k.token = address(dai);
        k.amount = 600e18;
        t.calls = _calls(k);
        (t.outTokens, t.minOuts) = _outs(address(0), 1);
        _credit(t);
        g = gasleft();
        vm.prank(keeper);
        router.execute(t);
        emit log_named_uint("execute: DAI exit credited (core withdraw), approve, swap to ETH, bounty, box created", g - gasleft());
        // no calls, no outputs: the cheapest run
        Intent memory n = _intent(ETH, 1 ether);
        n.nonce = 5;
        _push(n);
        g = gasleft();
        router.execute(n);
        emit log_named_uint("execute: ETH exit pushed, no calls, no bounty, box created", g - gasleft());
        // a refund that makes the box
        Intent memory r = _intent(ETH, 1 ether);
        r.nonce = 6;
        _push(r);
        vm.warp(r.deadline + 1);
        g = gasleft();
        router.refund(r, address(0));
        emit log_named_uint("refund: ETH, box created", g - gasleft());
        vm.deal(router.escrowOf(r), 1 ether);
        g = gasleft();
        router.refund(r, address(0));
        emit log_named_uint("refund: ETH, box there", g - gasleft());
        g = gasleft();
        router.announce(i);
        emit log_named_uint("announce: the swap intent", g - gasleft());
        g = gasleft();
        router.escrowOf(i);
        emit log_named_uint("escrowOf: the swap intent (a view)", g - gasleft());
    }
}
