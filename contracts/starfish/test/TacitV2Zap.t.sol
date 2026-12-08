// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Zap} from "../src/TacitV2Zap.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockPermit2, Signatures, IBalance} from "./TacitV2PeripheryMocks.sol";

contract TacitV2ZapTest is Signatures {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    uint256 constant ALICE_PK = 0xA11CE;

    address alice;
    address refund = address(0x8EF0);
    address mallory = address(0xBAD);

    PermitToken tac;
    MockDai dai;
    MockWstEth wst;
    TacitBlocksV2 chain;
    TacitV2Zap zap;
    uint256 bodies;

    function setUp() public {
        vm.warp(1_800_000_000);
        // Permit2 at its own address, so the Solady tokens' standing Permit2 allowance (TAC's) applies as on mainnet
        vm.etch(PERMIT2, address(new MockPermit2()).code);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, address(0x60F), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0
        );
        zap = new TacitV2Zap(chain, PERMIT2);
        alice = vm.addr(ALICE_PK);
        tac.mint(alice, 1e30);
        dai.mint(alice, 1e30);
        wst.mint(alice, 1e30);
        vm.deal(alice, 1e9 ether);
    }

    /// A deposit as the wallet prepares it, buying as many shares as units (the rate of an empty pool), each with its own body.
    function _d(bytes32 asset, uint256 amount) internal returns (TacitV2Zap.Deposit memory) {
        return TacitV2Zap.Deposit(asset, amount, amount, bytes32(++bodies), refund);
    }

    function _pending(TacitV2Zap.Deposit memory d) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(d.asset, d.shares, d.amount, d.body, d.refund));
    }

    /// What every zap leaves: nothing held and nothing allowed to the chain.
    function _clean(address token) internal view {
        assertEq(IBalance(token).balanceOf(address(zap)), 0, "the zap holds nothing");
        assertEq(IBalance(token).allowance(address(zap), address(chain)), 0, "and allows the chain nothing");
        assertEq(address(zap).balance, 0);
    }

    function test_eip2612PermitsForTacAndWsteth() public {
        address[2] memory tokens = [address(tac), address(wst)];
        bytes32[2] memory assets = [TAC, WST];
        for (uint256 k; k < 2; ++k) {
            TacitV2Zap.Deposit memory d = _d(assets[k], 5e9);
            uint256 base = 5e9 * UNIT;
            uint256 dl = block.timestamp + 1 hours;
            (uint8 v, bytes32 r, bytes32 s) = _permit2612(tokens[k], ALICE_PK, address(zap), base, dl);
            uint256 before = IBalance(tokens[k]).balanceOf(alice);
            vm.prank(alice);
            zap.depositWithPermit(d, dl, v, r, s);
            assertEq(_pending(d), refund, "the wallet's deposit, reclaimable by its refund address");
            assertEq(IBalance(tokens[k]).balanceOf(address(chain)), base);
            assertEq(before - IBalance(tokens[k]).balanceOf(alice), base, "exactly what it costs");
            assertEq(IBalance(tokens[k]).allowance(alice, address(zap)), 0, "the permit allowed exactly that");
            _clean(tokens[k]);
        }
    }

    function test_aPermitSubmittedFirstStillDeposits() public {
        TacitV2Zap.Deposit memory d = _d(TAC, 1e8);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(tac), ALICE_PK, address(zap), 1e8 * UNIT, dl);
        // someone takes the permit out of the pending transaction and submits it first
        vm.prank(mallory);
        tac.permit(alice, address(zap), 1e8 * UNIT, dl, v, r, s);
        // the allowance is of no use to it: the zap pulls only from its caller
        vm.prank(mallory);
        vm.expectRevert(TacitV2Zap.NotAllowed.selector);
        zap.depositWithPermit(d, dl, v, r, s);
        vm.prank(alice);
        zap.depositWithPermit(d, dl, v, r, s);
        assertEq(_pending(d), refund);
        _clean(address(tac));
    }

    function test_withoutAPermitOrAllowanceNothingMoves() public {
        TacitV2Zap.Deposit memory d = _d(TAC, 1e8);
        uint256 dl = block.timestamp + 1 hours;
        // a permit for a unit less than the deposit, and one signed by someone else: both pass over and stop at the allowance
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(tac), ALICE_PK, address(zap), 1e8 * UNIT - 1, dl);
        vm.prank(alice);
        vm.expectRevert(TacitV2Zap.NotAllowed.selector);
        zap.depositWithPermit(d, dl, v, r, s);
        (v, r, s) = _permit2612(address(tac), 0xB0B, address(zap), 1e8 * UNIT, dl);
        vm.prank(alice);
        vm.expectRevert(TacitV2Zap.NotAllowed.selector);
        zap.depositWithPermit(d, dl, v, r, s);
        // an allowance given beforehand is enough, with no permit at all
        vm.prank(alice);
        tac.approve(address(zap), 1e8 * UNIT);
        vm.prank(alice);
        zap.depositWithPermit(d, dl, 0, bytes32(0), bytes32(0));
        assertEq(_pending(d), refund);
        _clean(address(tac));
    }

    function test_daiWithItsOwnPermit() public {
        TacitV2Zap.Deposit memory d = _d(DAI, 2e11);
        uint256 expiry = block.timestamp + 1 hours;
        (uint256 n, uint8 v, bytes32 r, bytes32 s) = _daiPermit(address(dai), ALICE_PK, address(zap), expiry);
        vm.prank(alice);
        zap.depositWithDaiPermit(d, n, expiry, v, r, s);
        assertEq(_pending(d), refund);
        assertEq(dai.balanceOf(address(chain)), 2e11 * UNIT);
        _clean(address(dai));
        // DAI's permit allows everything, and only its holder can spend that here: the used permit passes over on the next
        // deposit, which still goes through, and no one else can draw on it
        TacitV2Zap.Deposit memory e = _d(DAI, 1e8);
        vm.prank(mallory);
        vm.expectRevert(TacitV2Zap.NotAllowed.selector);
        zap.depositWithDaiPermit(e, n, expiry, v, r, s);
        vm.prank(alice);
        zap.depositWithDaiPermit(e, n, expiry, v, r, s);
        assertEq(_pending(e), refund);
        _clean(address(dai));
        // DAI's permit is for DAI deposits only
        TacitV2Zap.Deposit memory t = _d(TAC, 1e8);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2Zap.BadAsset.selector, TAC));
        zap.depositWithDaiPermit(t, n, expiry, v, r, s);
    }

    function test_permit2ForEveryToken() public {
        // DAI approves Permit2 once; TAC and wstETH here are Solady tokens, which give Permit2 a standing allowance (TAC does)
        vm.prank(alice);
        dai.approve(PERMIT2, type(uint256).max);
        address[3] memory tokens = [address(tac), address(dai), address(wst)];
        bytes32[3] memory assets = [TAC, DAI, WST];
        for (uint256 k; k < 3; ++k) {
            TacitV2Zap.Deposit memory d = _d(assets[k], 3e9);
            uint256 dl = block.timestamp + 1 hours;
            bytes memory sig = _permit2Sig(PERMIT2, ALICE_PK, tokens[k], 3e9 * UNIT, address(zap), k, dl);
            // Permit2 checks it against the zap's caller as its owner, so no one else can spend it
            vm.prank(mallory);
            vm.expectRevert(MockPermit2.InvalidSigner.selector);
            zap.depositWithPermit2(d, k, dl, sig);
            vm.prank(alice);
            zap.depositWithPermit2(d, k, dl, sig);
            assertEq(_pending(d), refund);
            assertEq(IBalance(tokens[k]).balanceOf(address(chain)), 3e9 * UNIT);
            _clean(tokens[k]);
            // and it is spent
            TacitV2Zap.Deposit memory e = _d(assets[k], 3e9);
            vm.prank(alice);
            vm.expectRevert(MockPermit2.InvalidNonce.selector);
            zap.depositWithPermit2(e, k, dl, sig);
        }
    }

    function test_ethIsStakedIntoExactlyTheDeposit() public {
        wst.setRate(1_234_567_890_123_456_789); // an uneven rate, so minting rounds
        uint256 amount = 123_456_789; // 1.23456789 wstETH
        uint256 base = amount * UNIT;
        uint256 cost = zap.wstethCost(amount);
        TacitV2Zap.Deposit memory d = _d(WST, amount);
        // a wei below the cost mints less than the deposit
        vm.prank(alice);
        vm.expectRevert(TacitV2Zap.ShortWsteth.selector);
        zap.depositEthAsWsteth{value: cost - 1}(d);
        vm.prank(alice);
        zap.depositEthAsWsteth{value: cost}(d);
        assertEq(_pending(d), refund);
        assertEq(wst.balanceOf(address(chain)), base, "exactly the deposit");
        _clean(address(wst));
        // more ETH than it costs: what is minted above the deposit goes to the refund address
        TacitV2Zap.Deposit memory e = _d(WST, amount);
        uint256 before = wst.balanceOf(refund);
        vm.prank(alice);
        zap.depositEthAsWsteth{value: cost + 1 ether}(e);
        assertEq(wst.balanceOf(address(chain)), 2 * base);
        assertEq(wst.balanceOf(refund) - before, (cost + 1 ether) * 1e18 / wst.rate() - base);
        _clean(address(wst));
        // only a wstETH deposit is made from ETH
        TacitV2Zap.Deposit memory t = _d(TAC, 1e8);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(TacitV2Zap.BadAsset.selector, TAC));
        zap.depositEthAsWsteth{value: 1 ether}(t);
    }

    function test_etherAndUnknownAssetsHaveNoToken() public {
        TacitV2Zap.Deposit memory d = _d(ETH, 1e8);
        vm.startPrank(alice);
        vm.expectRevert(TacitV2Zap.NotAToken.selector);
        zap.depositWithPermit(d, 0, 0, bytes32(0), bytes32(0));
        vm.expectRevert(TacitV2Zap.NotAToken.selector);
        zap.depositWithPermit2(d, 0, 0, "");
        TacitV2Zap.Deposit memory x = _d(bytes32(uint256(5)), 1e8);
        vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, bytes32(uint256(5))));
        zap.depositWithPermit(x, 0, 0, bytes32(0), bytes32(0));
        vm.stopPrank();
    }

    function test_noReclaimToTheZap() public {
        TacitV2Zap.Deposit memory d = TacitV2Zap.Deposit(TAC, 1e8, 1e8, bytes32(uint256(0x78)), address(zap));
        vm.prank(alice);
        tac.approve(address(zap), 1e8 * UNIT);
        vm.prank(alice);
        vm.expectRevert(TacitV2Zap.BadRefund.selector);
        zap.depositWithPermit(d, 0, 0, bytes32(0), bytes32(0));
    }

    function test_aDepositTheChainRefusesMovesNothing() public {
        // more shares than the amount buys at the rate: the chain refuses it, and the whole transaction with it
        TacitV2Zap.Deposit memory d = TacitV2Zap.Deposit(TAC, 1e8 + 1, 1e8, bytes32(uint256(0x77)), refund);
        uint256 dl = block.timestamp + 1 hours;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(tac), ALICE_PK, address(zap), 1e8 * UNIT, dl);
        uint256 before = tac.balanceOf(alice);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        zap.depositWithPermit(d, dl, v, r, s);
        assertEq(tac.balanceOf(alice), before);
        assertEq(tac.allowance(alice, address(zap)), 0, "the permit went with it");
    }

    function testFuzz_everyZapMovesExactlyTheDeposit(uint64 amount, uint96 extra) public {
        amount = uint64(bound(amount, 1, 1e14));
        uint256 base = uint256(amount) * UNIT;
        TacitV2Zap.Deposit memory d = _d(TAC, amount);
        uint256 dl = block.timestamp;
        (uint8 v, bytes32 r, bytes32 s) = _permit2612(address(tac), ALICE_PK, address(zap), base, dl);
        vm.prank(alice);
        zap.depositWithPermit(d, dl, v, r, s);
        assertEq(tac.balanceOf(address(chain)), base);
        _clean(address(tac));
        TacitV2Zap.Deposit memory w = _d(WST, amount);
        uint256 value = zap.wstethCost(amount) + bound(extra, 0, 100 ether);
        vm.prank(alice);
        zap.depositEthAsWsteth{value: value}(w);
        assertEq(wst.balanceOf(address(chain)), base);
        assertEq(wst.balanceOf(refund), value * 1e18 / wst.rate() - base);
        _clean(address(wst));
    }
}
