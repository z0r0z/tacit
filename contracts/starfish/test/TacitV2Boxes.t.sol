// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Boxes, TacitV2Box, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {AcceptingVerifier, NoTurns, PermitToken, MockWstEth, MockDai, MockLiveChain, EthPayout} from "./TacitV2PeripheryMocks.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// What a box's owner signs, as the wallet signs it (`contracts/starfish/wallet/src/boxes.rs`), written out apart from the contract:
/// EIP-712 under the domain (name "TacitV2Boxes", version "1", the chain id, the boxes contract), r ‖ s ‖ v.
abstract contract BoxSigning is Test {
    bytes32 internal constant DOMAIN_TYPEHASH = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 internal constant COMPLETE_TYPEHASH = keccak256(
        "Complete(bytes32 asset,uint256 shares,uint256 amount,bytes32 body,address refund,uint256 tip,address tipTo,uint64 validUntil,uint256 epoch)"
    );
    bytes32 internal constant RECLAIM_TYPEHASH = keccak256("Reclaim(bytes32 asset,address token,address to,uint64 validUntil,uint256 epoch)");

    /// A completion, and the owner whose box it is for (the signer, not part of the message).
    struct Completion {
        bytes32 asset;
        address owner;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint256 tip;
        address tipTo;
        uint64 validUntil;
    }

    /// A reclaim, and the owner whose box it is for.
    struct Reclaim {
        bytes32 asset;
        address owner;
        address token;
        address to;
        uint64 validUntil;
    }

    function _domain(address boxes, uint256 chainId) internal pure returns (bytes32) {
        return keccak256(abi.encode(DOMAIN_TYPEHASH, keccak256("TacitV2Boxes"), keccak256("1"), chainId, boxes));
    }

    function _completeHash(Completion memory c, uint256 epoch) internal pure returns (bytes32) {
        return keccak256(abi.encode(COMPLETE_TYPEHASH, c.asset, c.shares, c.amount, c.body, c.refund, c.tip, c.tipTo, c.validUntil, epoch));
    }

    function _reclaimHash(Reclaim memory r, uint256 epoch) internal pure returns (bytes32) {
        return keccak256(abi.encode(RECLAIM_TYPEHASH, r.asset, r.token, r.to, r.validUntil, epoch));
    }

    function _typed(bytes32 domain, bytes32 structHash) internal pure returns (bytes32) {
        return keccak256(abi.encodePacked("\x19\x01", domain, structHash));
    }

    function _completeDigest(address boxes, Completion memory c) internal view returns (bytes32) {
        return _typed(_domain(boxes, block.chainid), _completeHash(c, TacitV2Boxes(payable(boxes)).epoch(c.owner, c.asset)));
    }

    function _reclaimDigest(address boxes, Reclaim memory r) internal view returns (bytes32) {
        return _typed(_domain(boxes, block.chainid), _reclaimHash(r, TacitV2Boxes(payable(boxes)).epoch(r.owner, r.asset)));
    }

    function _sig(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signed(TacitV2Boxes boxes, uint256 pk, Completion memory c) internal view returns (bytes memory) {
        return _sig(pk, _completeDigest(address(boxes), c));
    }

    function _signed(TacitV2Boxes boxes, uint256 pk, Reclaim memory r) internal view returns (bytes memory) {
        return _sig(pk, _reclaimDigest(address(boxes), r));
    }

    function _send(TacitV2Boxes boxes, Completion memory c, bytes memory signature) internal {
        boxes.complete(c.asset, c.owner, c.shares, c.amount, c.body, c.refund, c.tip, c.tipTo, c.validUntil, signature);
    }

    function _send(TacitV2Boxes boxes, Reclaim memory r, bytes memory signature) internal {
        boxes.reclaim(r.asset, r.owner, r.token, r.to, r.validUntil, signature);
    }
}

/// A token that, as it moves, makes a call into the boxes contract it is armed with, once, and keeps what that call reverted with.
contract ReenteringToken {
    mapping(address => uint256) public balanceOf;
    address internal target;
    bytes internal pending;
    bytes public reverted;

    function arm(address target_, bytes calldata call) external {
        (target, pending) = (target_, call);
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        if (pending.length != 0) {
            bytes memory call = pending;
            delete pending;
            (bool ok, bytes memory ret) = target.call(call);
            require(!ok, "the call went through");
            reverted = ret;
        }
        return true;
    }
}

/// The boxes against a chain whose verifier accepts anything, with the periphery mocks: a v1 payout (ETH sent as the v1 pools send
/// it), the live chain's credits, DAI's and wstETH's tokens.
contract TacitV2BoxesTest is BoxSigning {
    uint256 constant UNIT = 1e10;
    uint256 constant NONE = type(uint256).max;
    /// setUp's time, as a literal: under via_ir a read of block.timestamp may be made again after a vm.warp.
    uint256 constant T0 = 1_800_000_000;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC = bytes32(uint256(2));
    bytes32 constant DAI = bytes32(uint256(3));
    bytes32 constant WST = bytes32(uint256(4));
    /// The two top bits of each 4-byte word, which a body hash never sets.
    bytes32 constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    /// The secp256k1 group order, and half of it rounded down.
    uint256 constant N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
    uint256 constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    address gov = address(0x60F);
    address refund = address(0xA11CE);
    address keeper = address(0x4EE9);
    address carol = address(0xCA401);
    uint256 ownerPk = uint256(keccak256("tacit-v2-box-owner"));
    uint256 otherPk = uint256(keccak256("tacit-v2-box-someone-else"));
    address owner;

    PermitToken tac;
    MockDai dai;
    MockWstEth wst;
    TacitBlocksV2 chain;
    MockLiveChain live;
    TacitV2Boxes boxes;
    EthPayout v1;

    function setUp() public {
        vm.warp(T0);
        tac = new PermitToken("Tacit Token", "TAC");
        dai = new MockDai();
        wst = new MockWstEth();
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        chain = new TacitBlocksV2(
            set, gov, bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(tac), address(dai), address(wst),
            bytes32(uint256(0xe0)), [NONE, NONE, NONE, NONE], bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        live = new MockLiveChain(address(tac));
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(live)));
        v1 = new EthPayout();
        owner = vm.addr(ownerPk);
        vm.deal(address(this), 1_000_000 ether);
    }

    /// A completion of the owner's box of `asset` into a deposit of `amount` units for as many shares (the rate at genesis),
    /// refundable to `refund`, with `tip` to `tipTo`, good for a day; its body follows from its terms.
    function _c(bytes32 asset, uint256 amount, uint256 tip, address tipTo) internal view returns (Completion memory) {
        bytes32 body = keccak256(abi.encode("box", asset, amount, tip, tipTo)) & ~BODY_TOP_BITS;
        return Completion(asset, owner, amount, amount, body, refund, tip, tipTo, uint64(T0 + 1 days));
    }

    /// A reclaim of the owner's box of `asset`: all of `token` to `to`, good for a day.
    function _r(bytes32 asset, address token, address to) internal view returns (Reclaim memory) {
        return Reclaim(asset, owner, token, to, uint64(T0 + 1 days));
    }

    function _pendingRefund(Completion memory c) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(c.asset, c.shares, c.amount, c.body, c.refund));
    }

    // ── the address ──

    /// A box's address is its asset's and its owner's: CREATE2 by the boxes contract with the salt keccak256(abi.encode(asset,
    /// owner)) and BOX_CODE_HASH, the hash of the box's code, payable before the box exists. Another asset or owner is another box,
    /// and the zero address owns none. A box is created on first use, so one used and emptied still has code.
    function test_aBoxIsItsAssetAndItsOwner() public {
        address box = boxes.boxOf(ETH, owner);
        assertEq(box, vm.computeCreate2Address(keccak256(abi.encode(ETH, owner)), boxes.BOX_CODE_HASH(), address(boxes)));
        assertEq(boxes.BOX_CODE_HASH(), keccak256(type(TacitV2Box).creationCode));
        assertEq(box.code.length, 0, "payable before it exists");
        assertTrue(boxes.boxOf(DAI, owner) != box, "another asset");
        assertTrue(boxes.boxOf(ETH, vm.addr(otherPk)) != box, "another owner");
        vm.expectRevert(TacitV2Boxes.NoOwner.selector);
        boxes.boxOf(ETH, address(0));
        v1.pay{value: 0.3 ether}(box);
        Reclaim memory r = _r(ETH, address(0), carol);
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertGt(box.code.length, 0, "created on first use");
        assertEq(box.balance, 0);
        assertEq(carol.balance, 0.3 ether);
    }

    /// The contract's digests are EIP-712's as the wallet makes them: the domain (name "TacitV2Boxes", version "1", the chain id,
    /// the contract), which EIP-5267's `eip712Domain` reports too, and the two message types.
    function test_theDigestsAreEip712s() public view {
        Completion memory c = _c(DAI, 4e9, 1e18, carol);
        assertEq(
            boxes.completeDigest(c.owner, c.asset, c.shares, c.amount, c.body, c.refund, c.tip, c.tipTo, c.validUntil),
            _completeDigest(address(boxes), c)
        );
        Reclaim memory r = _r(ETH, address(dai), carol);
        assertEq(boxes.reclaimDigest(r.owner, r.asset, r.token, r.to, r.validUntil), _reclaimDigest(address(boxes), r));
        assertEq(boxes.DOMAIN_SEPARATOR(), _domain(address(boxes), block.chainid));
        assertEq(boxes.COMPLETE_TYPEHASH(), COMPLETE_TYPEHASH);
        assertEq(boxes.RECLAIM_TYPEHASH(), RECLAIM_TYPEHASH);
        (bytes1 fields, string memory name, string memory version, uint256 chainId, address verifying,,) = boxes.eip712Domain();
        assertEq(fields, hex"0f");
        assertEq(name, "TacitV2Boxes");
        assertEq(version, "1");
        assertEq(chainId, block.chainid);
        assertEq(verifying, address(boxes));
    }

    function test_theConstructorTakesContractsOnly() public {
        vm.expectRevert(TacitV2Boxes.BadTarget.selector);
        new TacitV2Boxes(TacitBlocksV2(address(0xC4A1)), ILiveTacitChain(address(0)));
        vm.expectRevert(TacitV2Boxes.BadTarget.selector);
        new TacitV2Boxes(chain, ILiveTacitChain(address(0x11FE)));
        TacitV2Boxes none = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        assertEq(address(none.LIVE()), address(0));
        assertEq(none.LIVE_TAC(), address(0));
        assertEq(boxes.LIVE_TAC(), address(tac), "the live chain's TAC");
        assertEq(address(boxes.CHAIN()), address(chain));
    }

    // ── completing ──

    /// A v1 payout pays the owner's box (a tETH withdrawal from the confidential pool or a withdrawal from the v1 EVM pool: ETH sent
    /// as those pools send it), and anyone completes it with the owner's signature: exactly the deposit signed, refundable to the
    /// refund address signed, and the tip to whoever sent the call. The boxes contract keeps nothing.
    function test_aV1PayoutPaysTheBoxAndAnyoneCompletesIt() public {
        Completion memory c = _c(ETH, 3e7, 0.001 ether, address(0));
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: 0.301 ether}(box);
        bytes memory sig = _signed(boxes, ownerPk, c);
        bytes32 digest = _completeDigest(address(boxes), c);
        vm.expectEmit(address(boxes));
        emit TacitV2Boxes.BoxCompleted(box, digest, keeper, 0.001 ether);
        vm.prank(keeper);
        _send(boxes, c, sig);
        assertEq(_pendingRefund(c), refund, "the deposit signed, refundable to the address signed");
        assertEq(address(chain).balance, 0.3 ether);
        assertEq(keeper.balance, 0.001 ether, "the tip, to whoever completed it");
        assertEq(box.balance, 0);
        assertEq(address(boxes).balance, 0, "the boxes contract keeps nothing");
        assertTrue(boxes.used(owner, digest));
    }

    function test_theTipGoesWhereTheOwnerNamesIt() public {
        Completion memory c = _c(ETH, 3e7, 0.001 ether, carol);
        v1.pay{value: 0.301 ether}(boxes.boxOf(ETH, owner));
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(keeper);
        _send(boxes, c, sig);
        assertEq(carol.balance, 0.001 ether);
        assertEq(keeper.balance, 0);
    }

    /// DAI, wstETH and TAC boxes complete in their own token, the tip in the same token; what was paid in another token stays, and
    /// the boxes contract neither keeps any token nor leaves the chain an allowance.
    function test_daiWstethAndTacBoxesCompleteInTheirOwnToken() public {
        dai.mint(boxes.boxOf(DAI, owner), 4e9 * UNIT + 1e18);
        wst.mint(boxes.boxOf(WST, owner), 4e9 * UNIT + 1e15);
        tac.mint(boxes.boxOf(TAC, owner), 4e9 * UNIT + 2e18);
        dai.mint(boxes.boxOf(WST, owner), 7e18); // paid in the wrong token: it stays in the box
        Completion[3] memory cs = [_c(DAI, 4e9, 1e18, address(0)), _c(WST, 4e9, 1e15, address(0)), _c(TAC, 4e9, 2e18, address(0))];
        for (uint256 k; k < 3; ++k) {
            bytes memory sig = _signed(boxes, ownerPk, cs[k]);
            vm.prank(keeper);
            _send(boxes, cs[k], sig);
            assertEq(_pendingRefund(cs[k]), refund);
        }
        assertEq(dai.balanceOf(address(chain)), 4e9 * UNIT);
        assertEq(wst.balanceOf(address(chain)), 4e9 * UNIT);
        assertEq(tac.balanceOf(address(chain)), 4e9 * UNIT);
        assertEq(dai.balanceOf(keeper), 1e18);
        assertEq(wst.balanceOf(keeper), 1e15);
        assertEq(tac.balanceOf(keeper), 2e18);
        assertEq(dai.balanceOf(boxes.boxOf(WST, owner)), 7e18, "another token stays");
        assertEq(dai.balanceOf(address(boxes)) + wst.balanceOf(address(boxes)) + tac.balanceOf(address(boxes)), 0);
        assertEq(dai.allowance(address(boxes), address(chain)) + wst.allowance(address(boxes), address(chain)), 0);
        assertEq(tac.allowance(address(boxes), address(chain)), 0);
    }

    /// An exit from the live chain credits the box there; the completion collects the credit and makes the deposit in one call, and
    /// what the credit held above the deposit and the tip stays in the box.
    function test_aLiveChainExitPaysATacBoxCompletedInOneCall() public {
        Completion memory c = _c(TAC, 5e9, 2e18, address(0));
        address box = boxes.boxOf(TAC, owner);
        live.credit(box, 5e9 * UNIT + 2e18 + 3e18); // an exit to the box, landed: credited, not yet sent
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(keeper);
        _send(boxes, c, sig);
        assertEq(live.owed(box), 0, "the credit was sent on");
        assertEq(_pendingRefund(c), refund);
        assertEq(tac.balanceOf(address(chain)), 5e9 * UNIT);
        assertEq(tac.balanceOf(keeper), 2e18);
        assertEq(tac.balanceOf(box), 3e18, "the rest stays for a reclaim");
    }

    /// A live chain that cannot pay what it owes a TAC box holds up neither its completion nor its reclaim: what the box holds
    /// moves, and the credit stays owed to the box until the live chain pays it, when a later reclaim collects it.
    function test_aLiveChainThatCannotPayHoldsUpNoBox() public {
        Completion memory c = _c(TAC, 5e9, 2e18, address(0));
        address box = boxes.boxOf(TAC, owner);
        live.credit(box, 7e18);
        tac.mint(box, 5e9 * UNIT + 2e18);
        live.setBroke(true);
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(keeper);
        _send(boxes, c, sig);
        assertEq(_pendingRefund(c), refund, "completed from what the box held");
        assertEq(tac.balanceOf(keeper), 2e18);
        assertEq(live.owed(box), 7e18, "the credit stays owed to the box");
        // a reclaim while the live chain still cannot pay finds nothing in the box: it is refused, and the credit stays owed
        address to = makeAddr("reclaimed to");
        uint64 until = uint64(block.timestamp + 1 days);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, boxes.reclaimDigest(owner, TAC, address(tac), to, until));
        vm.expectRevert(TacitV2Boxes.Empty.selector);
        boxes.reclaim(TAC, owner, address(tac), to, until, abi.encodePacked(r, s, v));
        assertEq(live.owed(box), 7e18);
        // once it pays, the next reclaim collects the credit
        live.setBroke(false);
        (v, r, s) = vm.sign(ownerPk, boxes.reclaimDigest(owner, TAC, address(tac), to, until + 1));
        boxes.reclaim(TAC, owner, address(tac), to, until + 1, abi.encodePacked(r, s, v));
        assertEq(live.owed(box), 0);
        assertEq(tac.balanceOf(to), 7e18);
    }

    /// A box that holds less than the deposit and the tip does not complete and is left as it was (a refused call takes no
    /// signature); paid the rest, the same signature completes it.
    function test_anUnderpaidBoxDoesNotComplete() public {
        address box = boxes.boxOf(ETH, owner);
        Completion memory c = _c(ETH, 3e7, 0.001 ether, address(0));
        bytes memory sig = _signed(boxes, ownerPk, c);
        v1.pay{value: 0.301 ether - 1}(box);
        vm.expectRevert(); // the box cannot release the deposit and the tip
        _send(boxes, c, sig);
        assertEq(box.balance, 0.301 ether - 1);
        assertEq(box.code.length, 0);
        assertFalse(boxes.used(owner, _completeDigest(address(boxes), c)));
        v1.pay{value: 1}(box);
        _send(boxes, c, sig);
        assertEq(box.balance, 0);
        assertEq(_pendingRefund(c), refund);
    }

    /// A deposit the chain refuses (here more shares than the amount buys at the rate) leaves the box as it was.
    function test_aDepositTheChainRefusesLeavesTheBoxAsItWas() public {
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        c.shares = 3e7 + 1;
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: 0.3 ether}(box);
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        _send(boxes, c, sig);
        assertEq(box.balance, 0.3 ether);
        assertEq(box.code.length, 0);
    }

    /// What a completion leaves (above the deposit and the tip) stays in the box, and so does what is paid to it afterwards; the
    /// owner signs a reclaim for it, or another completion.
    function test_whatACompletionLeavesStaysForTheOwner() public {
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: 0.5 ether}(box);
        Completion memory c = _c(ETH, 3e7, 0.001 ether, address(0));
        _send(boxes, c, _signed(boxes, ownerPk, c));
        assertEq(box.balance, 0.199 ether);
        v1.pay{value: 0.2 ether}(box); // a payment after the box exists arrives as well
        Completion memory again = _c(ETH, 3e7, 0, address(0));
        _send(boxes, again, _signed(boxes, ownerPk, again));
        assertEq(box.balance, 0.099 ether);
        Reclaim memory r = _r(ETH, address(0), carol);
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(carol.balance, 0.099 ether);
        assertEq(address(chain).balance, 0.6 ether);
    }

    /// The deposit moves exactly the amount, the tip goes to the address named or the caller, and the rest stays in the box.
    function testFuzz_completeMovesExactlyTheDepositAndTheTip(uint64 amount, uint96 tip, uint96 extra, bool named) public {
        amount = uint64(bound(amount, 1, 1e12));
        tip = uint96(bound(tip, 0, 10 ether));
        extra = uint96(bound(extra, 0, 10 ether));
        Completion memory c = _c(ETH, amount, tip, named ? carol : address(0));
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: uint256(amount) * UNIT + tip + extra}(box);
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(keeper);
        _send(boxes, c, sig);
        assertEq(address(chain).balance, uint256(amount) * UNIT);
        assertEq((named ? carol : keeper).balance, tip);
        assertEq(box.balance, extra);
        assertEq(address(boxes).balance, 0);
    }

    // ── reclaiming ──

    /// The owner's signature sends the box's whole balance of any token where it names, at any time, by anyone's call: ETH, a token
    /// paid by mistake, and for the live chain's TAC what the live chain owes the box, collected first.
    function test_theOwnerReclaimsAnyTokenToWhereItSays() public {
        address ethBox = boxes.boxOf(ETH, owner);
        v1.pay{value: 0.5 ether}(ethBox);
        dai.mint(ethBox, 5e18); // paid by mistake
        Reclaim memory r = _r(ETH, address(0), carol);
        bytes memory sig = _signed(boxes, ownerPk, r);
        vm.expectEmit(address(boxes));
        emit TacitV2Boxes.BoxReclaimed(ethBox, _reclaimDigest(address(boxes), r), address(0), carol, 0.5 ether);
        vm.prank(keeper);
        _send(boxes, r, sig);
        assertEq(carol.balance, 0.5 ether);
        r = _r(ETH, address(dai), carol);
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(dai.balanceOf(carol), 5e18);
        assertEq(dai.balanceOf(ethBox), 0);
        // a TAC box's credit on the live chain, sent on and passed to the reclaim's address in one call
        address tacBox = boxes.boxOf(TAC, owner);
        live.credit(tacBox, 7e18);
        tac.mint(tacBox, 1e18);
        r = _r(TAC, address(tac), carol);
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(tac.balanceOf(carol), 8e18);
        assertEq(live.owed(tacBox), 0);
        assertEq(tac.balanceOf(tacBox), 0);
    }

    // ── what is refused ──

    /// Only the owner's signature of exactly the call moves its box: another key's is refused, and so is the owner's of other terms
    /// (any field changed by whoever sends it, the owner named included), for another chain or for another boxes contract.
    function test_onlyTheOwnersSignatureOfTheCallMovesTheBox() public {
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: 0.301 ether}(box);
        Completion memory c = _c(ETH, 3e7, 0.001 ether, address(0));
        bytes memory other = _signed(boxes, otherPk, c);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, other);
        bytes memory sig = _signed(boxes, ownerPk, c);
        for (uint256 k; k < 8; ++k) {
            Completion memory f = _c(ETH, 3e7, 0.001 ether, address(0));
            if (k == 0) f.refund = carol;
            else if (k == 1) f.tip = 0.002 ether;
            else if (k == 2) f.tipTo = carol;
            else if (k == 3) f.shares -= 1;
            else if (k == 4) f.amount += 1;
            else if (k == 5) f.body = bytes32(uint256(1));
            else if (k == 6) f.validUntil += 1;
            else f.owner = vm.addr(otherPk);
            vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
            _send(boxes, f, sig);
        }
        bytes memory otherChain = _sig(ownerPk, _typed(_domain(address(boxes), 1), _completeHash(c, boxes.epoch(c.owner, c.asset))));
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, otherChain);
        TacitV2Boxes elsewhere = new TacitV2Boxes(chain, ILiveTacitChain(address(live)));
        bytes memory otherBoxes = _signed(elsewhere, ownerPk, c);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, otherBoxes);
        // a reclaim likewise
        Reclaim memory r = _r(ETH, address(0), carol);
        bytes memory rOther = _signed(boxes, otherPk, r);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, rOther);
        bytes memory rsig = _signed(boxes, ownerPk, r);
        r.to = keeper;
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, rsig);
        assertEq(box.balance, 0.301 ether, "nothing moved");
        _send(boxes, c, sig);
        assertEq(_pendingRefund(c), refund);
    }

    /// Each signature is taken once. A completion sent again, once the box is paid again and the chain would take the same deposit
    /// again (the first went back to its refund address), is refused; so is a reclaim sent again. The owner signs anew (another time
    /// it is good until is enough).
    function test_aSignatureIsTakenOnce() public {
        address box = boxes.boxOf(DAI, owner);
        dai.mint(box, 2 * 4e9 * UNIT);
        Completion memory c = _c(DAI, 4e9, 0, address(0));
        c.validUntil = uint64(T0 + 30 days);
        bytes memory sig = _signed(boxes, ownerPk, c);
        bytes32 first = _completeDigest(address(boxes), c);
        _send(boxes, c, sig);
        assertTrue(boxes.used(owner, first));
        vm.warp(T0 + 7 days);
        chain.reclaim(DAI, c.shares, c.amount, c.body, refund);
        assertEq(_pendingRefund(c), address(0), "no longer pending");
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, sig);
        bytes memory again = _signed(boxes, ownerPk, c);
        vm.expectRevert(TacitV2Boxes.Used.selector);
        _send(boxes, c, again);
        Reclaim memory r = Reclaim(DAI, owner, address(dai), carol, uint64(T0 + 8 days));
        bytes memory rsig = _signed(boxes, ownerPk, r);
        first = _reclaimDigest(address(boxes), r);
        _send(boxes, r, rsig);
        assertTrue(boxes.used(owner, first));
        assertEq(dai.balanceOf(carol), 4e9 * UNIT);
        dai.mint(box, 1e18);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, rsig);
        r.validUntil += 1;
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(dai.balanceOf(carol), 4e9 * UNIT + 1e18);
    }

    /// Two signatures for one deposit (another tip, tip address or time) complete it once: after the first, the other is refused,
    /// with the box funded again and the deposit no longer pending, and pays no second tip. Another body is another deposit.
    function test_aSupersededCompletionDoesNotRunAfterItsDeposit() public {
        address box = boxes.boxOf(DAI, owner);
        dai.mint(box, 3 * 4e9 * UNIT);
        Completion memory a = _c(DAI, 4e9, 1e18, address(0));
        a.validUntil = uint64(T0 + 30 days);
        Completion memory b = _c(DAI, 4e9, 1e18, address(0));
        b.validUntil = a.validUntil;
        b.tip = 2e18;
        bytes memory sigA = _signed(boxes, ownerPk, a);
        bytes memory sigB = _signed(boxes, ownerPk, b);
        vm.prank(keeper);
        _send(boxes, b, sigB);
        assertEq(dai.balanceOf(keeper), 2e18);
        assertTrue(boxes.used(owner, boxes.depositId(a.asset, a.body)));
        vm.warp(T0 + 7 days);
        chain.reclaim(DAI, b.shares, b.amount, b.body, refund);
        assertEq(_pendingRefund(a), address(0), "no longer pending");
        uint256 held = dai.balanceOf(box);
        // the signature given before the first completion is of an earlier epoch
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        vm.prank(keeper);
        _send(boxes, a, sigA);
        // and one given now, for the same spend, is refused by the spend's mark
        sigA = _signed(boxes, ownerPk, a);
        vm.expectRevert(TacitV2Boxes.Used.selector);
        vm.prank(keeper);
        _send(boxes, a, sigA);
        a.tipTo = carol;
        a.validUntil += 1;
        bytes memory sigC = _signed(boxes, ownerPk, a);
        vm.expectRevert(TacitV2Boxes.Used.selector);
        _send(boxes, a, sigC);
        assertFalse(boxes.used(owner, _completeDigest(address(boxes), a)), "a refused call takes no signature");
        assertEq(dai.balanceOf(box), held, "nothing moved");
        assertEq(dai.balanceOf(keeper), 2e18, "no second tip");
        a.body = bytes32(uint256(0xf2e5));
        _send(boxes, a, _signed(boxes, ownerPk, a));
        assertEq(_pendingRefund(a), refund);
    }

    /// A reclaim that was sent while the box was empty is public and was not taken. Once anything has left the box it is dead, so it
    /// cannot take the box's next payment.
    function test_aStaleReclaimDoesNotTakeTheNextPayment() public {
        address box = boxes.boxOf(ETH, owner);
        Reclaim memory r1 = _r(ETH, address(0), carol);
        Reclaim memory r2 = _r(ETH, address(0), carol);
        r2.validUntil += 1;
        bytes memory sig1 = _signed(boxes, ownerPk, r1);
        bytes memory sig2 = _signed(boxes, ownerPk, r2);
        v1.pay{value: 0.3 ether}(box);
        _send(boxes, r2, sig2);
        assertEq(boxes.epoch(owner, ETH), 1);
        vm.expectRevert();
        _send(boxes, r1, sig1);
        v1.pay{value: 0.7 ether}(box);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        vm.prank(keeper);
        _send(boxes, r1, sig1);
        assertEq(box.balance, 0.7 ether, "the new payment stays");
        _send(boxes, r1, _signed(boxes, ownerPk, r1));
        assertEq(box.balance, 0, "signed again, it goes");
    }

    /// A completion signed for a spend with one refund address does not run after the same spend completed with another.
    function test_aCompletionWithAnotherRefundIsTheSameSpend() public {
        address box = boxes.boxOf(DAI, owner);
        dai.mint(box, 2 * 4e9 * UNIT + 4e18);
        Completion memory a = _c(DAI, 4e9, 1e18, address(0));
        Completion memory b = _c(DAI, 4e9, 1e18, address(0));
        b.refund = carol;
        _send(boxes, b, _signed(boxes, ownerPk, b));
        uint256 held = dai.balanceOf(box);
        bytes memory sigA = _signed(boxes, ownerPk, a);
        vm.expectRevert(TacitV2Boxes.Used.selector);
        vm.prank(keeper);
        _send(boxes, a, sigA);
        assertEq(dai.balanceOf(box), held, "nothing moved");
    }

    /// The deposit is marked for its owner alone: another owner completes the same terms from its own box.
    function test_aCompletedDepositIsMarkedForItsOwnerAlone() public {
        Completion memory c = _c(DAI, 4e9, 0, address(0));
        dai.mint(boxes.boxOf(DAI, owner), 4e9 * UNIT);
        _send(boxes, c, _signed(boxes, ownerPk, c));
        bytes32 id = boxes.depositId(c.asset, c.body);
        assertTrue(boxes.used(owner, id));
        assertFalse(boxes.used(vm.addr(otherPk), id));
    }

    /// A reclaim that would move nothing is refused and takes no signature: once the box is paid, the same signature sweeps it. ETH
    /// and a token alike, before the box exists and after.
    function test_anEmptyReclaimTakesNoSignature() public {
        address box = boxes.boxOf(ETH, owner);
        Reclaim memory r = _r(ETH, address(0), carol);
        bytes memory sig = _signed(boxes, ownerPk, r);
        vm.expectRevert(TacitV2Boxes.Empty.selector);
        vm.prank(keeper);
        _send(boxes, r, sig);
        assertFalse(boxes.used(owner, _reclaimDigest(address(boxes), r)));
        assertEq(box.code.length, 0);
        v1.pay{value: 0.3 ether}(box);
        _send(boxes, r, sig);
        assertEq(carol.balance, 0.3 ether);
        Reclaim memory t = _r(ETH, address(dai), carol);
        bytes memory tsig = _signed(boxes, ownerPk, t);
        vm.expectRevert(TacitV2Boxes.Empty.selector);
        _send(boxes, t, tsig);
        assertFalse(boxes.used(owner, _reclaimDigest(address(boxes), t)));
        dai.mint(box, 5e18);
        _send(boxes, t, tsig);
        assertEq(dai.balanceOf(carol), 5e18);
    }

    /// An owner withdraws a signature it gave and has not been sent (a reclaim that would sweep the box whenever it is sent): only
    /// its own, and the box keeps what it holds.
    function test_anOwnerRevokesASignature() public {
        address box = boxes.boxOf(DAI, owner);
        dai.mint(box, 1e18);
        Reclaim memory r = Reclaim(DAI, owner, address(dai), carol, type(uint64).max);
        bytes memory rsig = _signed(boxes, ownerPk, r);
        bytes32 digest = _reclaimDigest(address(boxes), r);
        vm.prank(carol); // another's revoke touches nothing of the owner's
        boxes.revoke(digest);
        vm.prank(owner);
        boxes.revoke(digest);
        assertTrue(boxes.used(owner, digest));
        vm.expectRevert(TacitV2Boxes.Used.selector);
        _send(boxes, r, rsig);
        assertEq(dai.balanceOf(box), 1e18);
    }

    /// What is taken is the owner's signature of a message: two owners who sign the same message (the same reclaim to the same
    /// address, good until the same time, one digest) are each taken once.
    function test_twoOwnersMaySignTheSameMessage() public {
        uint256 secondPk = uint256(keccak256("tacit-v2-box-second-owner"));
        address second = vm.addr(secondPk);
        v1.pay{value: 1 ether}(boxes.boxOf(ETH, owner));
        v1.pay{value: 2 ether}(boxes.boxOf(ETH, second));
        Reclaim memory r = _r(ETH, address(0), carol);
        Reclaim memory r2 = Reclaim(ETH, second, address(0), carol, r.validUntil);
        assertEq(_reclaimDigest(address(boxes), r), _reclaimDigest(address(boxes), r2), "one digest");
        _send(boxes, r, _signed(boxes, ownerPk, r));
        _send(boxes, r2, _signed(boxes, secondPk, r2));
        assertEq(carol.balance, 3 ether);
    }

    /// A signature with s above half the group order is refused, though it is the same signer's (the low-s form of it is taken), and
    /// so is a v other than 27 or 28 or a signature that is not 65 bytes (EIP-2098's 64-byte form included). The bound is half the
    /// order rounded down: an s there passes to ecrecover, one above it does not.
    function test_aHighSABadVOrAnotherLengthIsRefused() public {
        v1.pay{value: 0.3 ether}(boxes.boxOf(ETH, owner));
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        bytes32 digest = _completeDigest(address(boxes), c);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerPk, digest);
        assertLe(uint256(s), HALF_N, "signers make low s");
        bytes32 highS = bytes32(N - uint256(s));
        uint8 flipped = v == 27 ? 28 : 27;
        assertEq(ecrecover(digest, flipped, r, highS), owner, "the other form names the same signer");
        vm.expectRevert(TacitV2Boxes.BadSignature.selector);
        _send(boxes, c, abi.encodePacked(r, highS, flipped));
        uint8[4] memory badV = [uint8(0), 1, 29, 255];
        for (uint256 k; k < 4; ++k) {
            vm.expectRevert(TacitV2Boxes.BadSignature.selector);
            _send(boxes, c, abi.encodePacked(r, s, badV[k]));
        }
        vm.expectRevert(TacitV2Boxes.BadSignature.selector);
        _send(boxes, c, abi.encodePacked(r, bytes32(uint256(s) | (uint256(v - 27) << 255)))); // EIP-2098
        vm.expectRevert(TacitV2Boxes.BadSignature.selector);
        _send(boxes, c, abi.encodePacked(r, s, v, uint8(0)));
        vm.expectRevert(TacitV2Boxes.BadSignature.selector);
        _send(boxes, c, "");
        vm.expectRevert(TacitV2Boxes.BadSignature.selector);
        _send(boxes, c, abi.encodePacked(r, bytes32(HALF_N + 1), v));
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, abi.encodePacked(r, bytes32(HALF_N), v));
        _send(boxes, c, abi.encodePacked(r, s, v));
        assertEq(_pendingRefund(c), refund, "the low-s form is taken");
    }

    /// A signature is good until the time it names, that second included, and refused after it, a completion and a reclaim alike.
    function test_aSignatureIsGoodUntilItsTime() public {
        v1.pay{value: 0.6 ether}(boxes.boxOf(ETH, owner));
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        bytes memory sig = _signed(boxes, ownerPk, c);
        Reclaim memory r = _r(ETH, address(0), carol);
        bytes memory rsig = _signed(boxes, ownerPk, r);
        vm.warp(T0 + 1 days + 1);
        vm.expectRevert(TacitV2Boxes.Expired.selector);
        _send(boxes, c, sig);
        vm.expectRevert(TacitV2Boxes.Expired.selector);
        _send(boxes, r, rsig);
        vm.warp(T0 + 1 days);
        _send(boxes, c, sig);
        _send(boxes, r, _signed(boxes, ownerPk, r)); // the completion ended the first signature; the time is the same
        assertEq(carol.balance, 0.3 ether);
        assertEq(_pendingRefund(c), refund);
    }

    /// No signature names no one: one ecrecover finds no signer for (r = 0 here) moves nothing, from the box of the zero address
    /// (which `boxOf` refuses) or anyone's.
    function test_noSignatureNamesNoOne() public {
        address zeroBox = vm.computeCreate2Address(keccak256(abi.encode(ETH, address(0))), boxes.BOX_CODE_HASH(), address(boxes));
        v1.pay{value: 1 ether}(zeroBox);
        v1.pay{value: 1 ether}(boxes.boxOf(ETH, owner));
        bytes memory nobody = abi.encodePacked(bytes32(0), bytes32(uint256(1)), uint8(27));
        Reclaim memory r = Reclaim(ETH, address(0), address(0), carol, uint64(T0 + 1 days));
        assertEq(ecrecover(_reclaimDigest(address(boxes), r), 27, 0, bytes32(uint256(1))), address(0), "no signer");
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, nobody);
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        c.owner = address(0);
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, nobody);
        r.owner = owner;
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, nobody);
        assertEq(zeroBox.balance, 1 ether);
        assertEq(boxes.boxOf(ETH, owner).balance, 1 ether);
    }

    /// A signature names its box by the asset: the owner's completion of its ETH box does not complete its DAI box (nor does its
    /// reclaim of one reclaim the other), and an asset the chain does not hold completes nothing.
    function test_aWrongAssetIsRefused() public {
        dai.mint(boxes.boxOf(DAI, owner), 3e7 * UNIT);
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        bytes memory sig = _signed(boxes, ownerPk, c);
        c.asset = DAI;
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, c, sig);
        Reclaim memory r = _r(ETH, address(dai), carol);
        bytes memory rsig = _signed(boxes, ownerPk, r);
        r.asset = DAI;
        vm.expectRevert(TacitV2Boxes.WrongSigner.selector);
        _send(boxes, r, rsig);
        bytes32[2] memory odd = [bytes32(0), bytes32(uint256(5))];
        for (uint256 k; k < 2; ++k) {
            Completion memory o = _c(odd[k], 3e7, 0, address(0));
            bytes memory osig = _signed(boxes, ownerPk, o);
            vm.expectRevert(abi.encodeWithSelector(TacitBlocksV2.BadAsset.selector, odd[k]));
            _send(boxes, o, osig);
        }
        assertEq(dai.balanceOf(boxes.boxOf(DAI, owner)), 3e7 * UNIT);
    }

    /// No refund, reclaim or named tip goes where it could not be passed on: no one (for a refund or a reclaim), the boxes contract,
    /// the chain, the live chain, or a token either chain holds (TAC before and after a switch, the live chain's TAC, DAI and
    /// wstETH). A tip named to no one goes to whoever sends the call.
    function test_noRefundReclaimOrNamedTipGoesToADeadEnd() public {
        PermitToken liveTac = new PermitToken("Live TAC", "TAC"); // a live chain with a TAC of its own, so both TACs are seen
        MockLiveChain other = new MockLiveChain(address(liveTac));
        TacitV2Boxes b = new TacitV2Boxes(chain, ILiveTacitChain(address(other)));
        vm.prank(gov);
        chain.switchTac();
        address[9] memory dead = [
            address(0), address(b), address(chain), address(other), address(tac), chain.tacToken(), address(liveTac), address(dai),
            address(wst)
        ];
        v1.pay{value: 1 ether}(b.boxOf(ETH, owner));
        for (uint256 k; k < dead.length; ++k) {
            Completion memory c = _c(ETH, 3e7, 0, address(0));
            c.refund = dead[k];
            bytes memory sig = _signed(b, ownerPk, c);
            vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            _send(b, c, sig);
            Reclaim memory r = _r(ETH, address(0), dead[k]);
            sig = _signed(b, ownerPk, r);
            vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            _send(b, r, sig);
            if (dead[k] == address(0)) continue;
            c = _c(ETH, 3e7, 0.001 ether, dead[k]);
            sig = _signed(b, ownerPk, c);
            vm.expectRevert(TacitV2Boxes.DeadEnd.selector);
            _send(b, c, sig);
        }
        assertEq(b.boxOf(ETH, owner).balance, 1 ether, "nothing moved");
        Completion memory ok = _c(ETH, 3e7, 0.001 ether, address(0));
        bytes memory okSig = _signed(b, ownerPk, ok);
        vm.prank(keeper);
        _send(b, ok, okSig);
        assertEq(keeper.balance, 0.001 ether);
    }

    /// The boxes contract takes ETH only from a box releasing it for a deposit: a plain send to it is refused. ETH forced on it (a
    /// self-destruct, or a payer that force-sends when its call fails, as the v1 pools do) cannot be refused, and nothing pays it
    /// out: no box completes or reclaims with it.
    function test_aPlainEthSendIsRefusedAndForcedEthStays() public {
        (bool ok, bytes memory ret) = address(boxes).call{value: 1 ether}("");
        assertFalse(ok, "a plain send is refused");
        assertEq(bytes4(ret), TacitV2Boxes.NotReleasing.selector);
        address box = boxes.boxOf(ETH, owner);
        // (in a snapshot: forge 1.10 counts a pranked call as a transaction of its sender, which would leave the box address uncreatable)
        uint256 snap = vm.snapshotState();
        vm.deal(box, 1 ether);
        vm.prank(box); // a box sending by itself is not a box releasing
        (ok,) = address(boxes).call{value: 1 ether}("");
        assertFalse(ok);
        vm.revertToState(snap);
        // a pranked call moves the pranked address's nonce under --isolate and on newer forge, and a nonzero nonce makes the box's
        // CREATE2 collide below; a real box has no key and so no nonce of its own until it is created
        vm.setNonceUnsafe(box, 0);
        v1.pay{value: 2 ether}(address(boxes)); // the call fails, then a self-destruct sends it
        assertEq(address(boxes).balance, 2 ether, "forced");
        vm.deal(box, 0.3 ether - 1);
        Completion memory c = _c(ETH, 3e7, 0, address(0));
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.expectRevert();
        _send(boxes, c, sig);
        v1.pay{value: 1}(box);
        _send(boxes, c, sig);
        assertEq(address(boxes).balance, 2 ether, "what was forced stays");
        assertEq(box.balance, 0);
    }

    /// Only the boxes contract that created a box releases what it holds.
    function test_onlyTheBoxesContractReleasesABox() public {
        address box = boxes.boxOf(ETH, owner);
        v1.pay{value: 1 ether}(box);
        dai.mint(box, 1);
        Reclaim memory r = _r(ETH, address(dai), carol); // a reclaim of another token creates it
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertGt(box.code.length, 0);
        vm.prank(owner);
        vm.expectRevert();
        TacitV2Box(payable(box)).release(address(0), owner, 1 ether);
        vm.expectRevert();
        TacitV2Box(payable(box)).release(address(0), address(this), 1 ether);
        assertEq(box.balance, 1 ether);
    }

    /// No call into the boxes contract is taken while another is made: a token that, as a reclaim moves it, sends a reclaim it holds
    /// the owner's signature for is refused (`Reentered`), and that reclaim is taken later on its own.
    function test_noCallIsTakenWhileAnotherIsMade() public {
        ReenteringToken bad = new ReenteringToken();
        address box = boxes.boxOf(ETH, owner);
        bad.mint(box, 5e18);
        v1.pay{value: 1 ether}(box);
        Reclaim memory inner = _r(ETH, address(0), keeper);
        bytes memory innerSig = _signed(boxes, ownerPk, inner);
        bad.arm(address(boxes), abi.encodeCall(TacitV2Boxes.reclaim, (ETH, owner, address(0), keeper, inner.validUntil, innerSig)));
        Reclaim memory outer = _r(ETH, address(bad), carol);
        _send(boxes, outer, _signed(boxes, ownerPk, outer));
        assertEq(bytes4(bad.reverted()), TacitV2Boxes.Reentered.selector);
        assertEq(bad.balanceOf(carol), 5e18);
        assertEq(box.balance, 1 ether, "the inner reclaim moved nothing");
        _send(boxes, inner, _signed(boxes, ownerPk, inner));
        assertEq(keeper.balance, 1 ether);
    }
}

/// Boxes on a chain that moves (blocks written by hand, stub verifiers): a rate that moved past a signed completion, a retired chain
/// and a switched TAC strand nothing, because the owner signs a new completion or a reclaim.
contract TacitV2BoxesOnAChainTest is TacitBlocksV2Base, BoxSigning {
    TacitV2Boxes boxes;
    uint256 ownerPk = uint256(keccak256("tacit-v2-box-owner"));

    /// Ordinary exits leave their 10 bps in each pool: every rate rises above one.
    function _raiseRates() internal {
        Blk memory b = _still();
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), 1e8 - 1e5, bob));
            b.pool[a] -= 1e8 - 1e5;
            b.shares[a] -= 1e8;
        }
        _land(b);
    }

    function _completion(bytes32 asset, uint256 shares, uint256 amount) internal view returns (Completion memory) {
        return Completion(asset, vm.addr(ownerPk), shares, amount, bytes32(uint256(0xb0d1)), carol, 0, address(0), uint64(T0 + 1 days));
    }

    function _pendingRefund(Completion memory c) internal view returns (address r) {
        (r,,) = chain.pending(chain.depositKey(c.asset, c.shares, c.amount, c.body, c.refund));
    }

    /// A completion signed at one rate that a block then passes is refused by the chain (no block lowers a rate); the owner signs
    /// one at the rate now, and it completes.
    function test_aMovedRateStrandsNothing() public {
        _seed();
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        dai.mint(boxes.boxOf(DAI, vm.addr(ownerPk)), 1e8 * UNIT);
        Completion memory c = _completion(DAI, 1e8, 1e8);
        bytes memory sig = _signed(boxes, ownerPk, c);
        _raiseRates();
        assertTrue(chain.stale(DAI, 1e8, 1e8));
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        _send(boxes, c, sig);
        c.shares = 0.99e8;
        _send(boxes, c, _signed(boxes, ownerPk, c));
        assertEq(_pendingRefund(c), carol);
        assertEq(dai.balanceOf(boxes.boxOf(DAI, vm.addr(ownerPk))), 0);
    }

    /// A retired chain takes no deposit; the owner takes its box back with a reclaim, at once.
    function test_aRetiredChainStrandsNothing() public {
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        address box = boxes.boxOf(ETH, vm.addr(ownerPk));
        vm.deal(box, 0.3 ether);
        Completion memory c = _completion(ETH, 3e7, 3e7);
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(gov);
        chain.retire(address(v1));
        vm.expectRevert(TacitBlocksV2.Retired_.selector);
        _send(boxes, c, sig);
        Reclaim memory r = Reclaim(ETH, vm.addr(ownerPk), address(0), carol, uint64(T0));
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(carol.balance, 0.3 ether);
    }

    /// After a TAC switch the chain takes only the new TAC: a box paid in the old one cannot complete, and its owner reclaims it.
    function test_aSwitchedTacStrandsNothing() public {
        boxes = new TacitV2Boxes(chain, ILiveTacitChain(address(0)));
        address box = boxes.boxOf(TAC, vm.addr(ownerPk));
        tac.mint(box, 1e9 * UNIT);
        Completion memory c = _completion(TAC, 1e9, 1e9);
        bytes memory sig = _signed(boxes, ownerPk, c);
        vm.prank(gov);
        chain.switchTac();
        vm.expectRevert(); // the box holds none of the new TAC
        _send(boxes, c, sig);
        Reclaim memory r = Reclaim(TAC, vm.addr(ownerPk), address(tac), carol, uint64(T0));
        _send(boxes, r, _signed(boxes, ownerPk, r));
        assertEq(tac.balanceOf(carol), 1e9 * UNIT);
    }
}

/// The wallet's fixed vectors (`box_vectors` in contracts/starfish/wallet/src/tests.rs: seed 07…07, box 0 of ETH, the test lander's
/// boxes contract 0xbb…bb, a stand-in box code hash 0xc0…c0, chain 31337), checked against the contract deployed at that address: the
/// box address by the same CREATE2 rule, the domain separator, both digests, and both signatures, with which the box completes and
/// is reclaimed. So the wallet and the contract agree byte for byte.
contract TacitV2BoxesVectorsTest is Test {
    address constant AT = address(bytes20(hex"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"));
    bytes32 constant STAND_IN_CODE_HASH = 0xc0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0;
    address constant OWNER = address(bytes20(hex"e4a337b2e6ee0cab4f5fe42381ada5780e12b2b0"));
    address constant BOX = address(bytes20(hex"f4012912c8248d80022d4674fa8fd2f85171cd46"));
    bytes32 constant DOMAIN = 0x6b6494d1d6f75e84efb22c2ba4c454b09222b65cca856626f7eb0fcd25fa02ec;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant BODY = 0x2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a2a;
    address constant REFUND = address(bytes20(hex"eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"));
    address constant TIP_TO = address(bytes20(hex"7171717171717171717171717171717171717171"));
    address constant OUT_TO = address(bytes20(hex"b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0"));
    uint256 constant TIP = 100_000_000_000_000;
    uint64 constant VALID_UNTIL = 1_900_000_000;
    bytes32 constant COMPLETE_DIGEST = 0x91cbe9c827480ec45c0a53b5f38dfc4050282e077d4fad761915eb3d813fd8cb;
    bytes constant COMPLETE_SIG =
        hex"c5158b284873a5813ff5456d553f9db49502c7416b5e2cbada42c6466f46e53129bbdf486d74774ffbbee6fad8b6f09e13244f4d6d633df10a6b3e080ee759df1c";
    bytes32 constant RECLAIM_DIGEST = 0x6af98d8699cd2b86ccd0b0d6c685c1b302d3abdbdb90f08b88dd9dea1a64bd6a;
    bytes constant RECLAIM_SIG =
        hex"2fbca84ff5730b14cf2098d08b9c43c5b0a2c2e21761073679445f172aae5f726a6779e22ec5ee7e1660cc6bbeddbfef0890a1661d51badb697288221bef0e1c1c";

    function _signer(bytes32 digest, bytes memory sig) internal pure returns (address) {
        (bytes32 r, bytes32 s) = abi.decode(sig, (bytes32, bytes32));
        return ecrecover(digest, uint8(sig[64]), r, s);
    }

    function test_theWalletsVectors() public {
        vm.chainId(31337);
        vm.warp(1_800_000_000);
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        TacitBlocksV2 chain = new TacitBlocksV2(
            set, address(0x60F), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes, address(new PermitToken("TAC", "TAC")),
            address(new MockDai()), address(new MockWstEth()), bytes32(uint256(0xe0)), [type(uint256).max, type(uint256).max, type(uint256).max, type(uint256).max],
            bytes32(0), ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0);
        deployCodeTo("TacitV2Boxes.sol:TacitV2Boxes", abi.encode(chain, address(0)), AT);
        TacitV2Boxes boxes = TacitV2Boxes(payable(AT));
        assertEq(boxes.DOMAIN_SEPARATOR(), DOMAIN, "the domain");
        // the box: the wallet's address with the stand-in code hash, and the contract's with its own, by one rule
        bytes32 salt = keccak256(abi.encode(ETH, OWNER));
        assertEq(vm.computeCreate2Address(salt, STAND_IN_CODE_HASH, AT), BOX, "the box, by the wallet's rule");
        assertEq(boxes.boxOf(ETH, OWNER), vm.computeCreate2Address(salt, boxes.BOX_CODE_HASH(), AT), "the box, by the contract");
        // the digests, and the signatures name the owner
        assertEq(boxes.completeDigest(OWNER, ETH, 1_000, 1_000, BODY, REFUND, TIP, TIP_TO, VALID_UNTIL), COMPLETE_DIGEST, "the completion");
        assertEq(_signer(COMPLETE_DIGEST, COMPLETE_SIG), OWNER);
        assertEq(_signer(RECLAIM_DIGEST, RECLAIM_SIG), OWNER);
        // and the contract takes them
        address box = boxes.boxOf(ETH, OWNER);
        vm.deal(box, 1_000 * 1e10 + TIP + 5);
        boxes.complete(ETH, OWNER, 1_000, 1_000, BODY, REFUND, TIP, TIP_TO, VALID_UNTIL, COMPLETE_SIG);
        (address r,,) = chain.pending(chain.depositKey(ETH, 1_000, 1_000, BODY, REFUND));
        assertEq(r, REFUND, "the deposit, pending");
        assertEq(TIP_TO.balance, TIP, "the tip");
        assertEq(boxes.reclaimDigest(OWNER, ETH, address(0), OUT_TO, VALID_UNTIL), RECLAIM_DIGEST, "the reclaim, after the completion");
        boxes.reclaim(ETH, OWNER, address(0), OUT_TO, VALID_UNTIL, RECLAIM_SIG);
        assertEq(OUT_TO.balance, 5, "the rest, reclaimed");
        assertEq(box.balance, 0);
    }
}
