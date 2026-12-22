// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, ITurns, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitV2Lens} from "../src/TacitV2Lens.sol";
import {ZirenStreamGate, IZirenStream, IBlocksCheck} from "../src/ZirenStreamGate.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {TacitBlocksV2Base, BlockVerifierStub} from "./TacitBlocksV2.t.sol";
import {console} from "forge-std/Test.sol";

/// A stand-in for the streaming entry: `begin` (which also runs the first segment) and `step` (the first one sent is index 1) record
/// what ran, the last step marks the digest verified. The calls
/// burn `weight` gas, so a test can see what a refused call saved.
contract StreamStub is IZirenStream, IZirenProofVerifier {
    mapping(bytes32 => bool) public done;
    uint256 public calls;
    uint256 public weight;

    function setWeight(uint256 w) external {
        weight = w;
    }

    function _burn() internal {
        uint256 g = gasleft();
        while (g - gasleft() < weight) {}
        ++calls;
    }

    function begin(bytes calldata, bytes32 digest, bytes calldata) external returns (bytes memory) {
        _burn();
        return abi.encodePacked(digest, uint8(1));
    }

    function step(uint256 index, bytes calldata state, bytes calldata) external returns (bytes memory) {
        require(index != 0, "the merged begin did step 0");
        _burn();
        bytes32 digest = bytes32(state[:32]);
        if (index == 1) done[digest] = true;
        return abi.encodePacked(digest, uint8(index + 2));
    }

    function verify(bytes calldata, bytes32 digest) external view virtual override(IZirenStream, IZirenProofVerifier) returns (bool) {
        return done[digest];
    }
}

/// An entry whose `verify` reverts for any packet (the gate must still be able to stream through it).
contract RevertingVerifyStub is StreamStub {
    function verify(bytes calldata, bytes32) external pure override returns (bool) {
        revert("no answer");
    }
}

/// What the beta contract adds around the block: the cheap pre-check (`check`) and the gate that streams through it, the forced
/// entries' escrow, and the payouts a landing makes.
contract TacitBlocksV2KTest is TacitBlocksV2Base {
    StreamStub stub;
    ZirenStreamGate gate;
    uint256 constant FEE = 0.001 ether;

    function setUp() public override {
        super.setUp();
        stub = new StreamStub();
        gate = new ZirenStreamGate(IBlocksCheck(address(lens)), IZirenStream(address(stub)));
    }

    /// EIP-170: the runtime a deployment makes fits 24,576 bytes. `forge test` does not enforce the limit (the chain was over it once the
    /// escrow and the payouts were in, and a deployment of it would have been refused), so this does, for the chain's and the gate's.
    function test_theCodeFitsTheContractSizeLimit() public view {
        assertLe(address(chain).code.length, 24_576, "the chain's runtime code is past EIP-170's limit");
        assertLe(address(gate).code.length, 24_576);
    }

    /// The chain's code does not carry `SwitchedTac`'s creation code (with it the runtime would pass EIP-170's limit): the constructor keeps
    /// it, and `switchTac` makes the token from it. The token is where the chain said at deployment and is the very code
    /// `new SwitchedTac()` makes, with the supply the chain owes.
    function test_switchTacMakesTheTokenFromTheCodeTheChainKept() public {
        _seed();
        uint256 held = tac.balanceOf(address(chain));
        assertEq(vm.computeCreate2Address(chain.TAC_SALT(), keccak256(type(SwitchedTac).creationCode), address(chain)), chain.SWITCHED_TAC());
        vm.prank(gov);
        chain.switchTac();
        address made = chain.tacToken();
        assertEq(made, chain.SWITCHED_TAC());
        assertEq(SwitchedTac(made).totalSupply(), held, "the supply is what the chain owes");
        assertEq(SwitchedTac(made).balanceOf(address(chain)), held);
        SwitchedTac own = new SwitchedTac();
        assertEq(made.codehash, address(own).codehash, "the same code as SwitchedTac's own");
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.Switched.selector);
        chain.switchTac();
        assertEq(chain.switchTac.selector, bytes4(0x3be5e48c), "the lever keeps the live selector");
    }

    /// The token a switch makes is the one fixed at deployment: the stored creation code is trusted only as far as the address it makes
    /// (CREATE2 commits to the init code). A deployment whose stored code was other bytes (storage, so the runtime code hash does not
    /// cover it) makes another token, and the switch is refused. The code is stored in slot 26, a long `bytes` (the slot holds 2 * length + 1,
    /// the data starts at keccak256(26)).
    function test_switchTacRefusesATokenThatIsNotTheOneFixedAtDeployment() public {
        _seed();
        bytes memory real = type(SwitchedTac).creationCode;
        assertEq(uint256(vm.load(address(chain), bytes32(uint256(26)))), real.length * 2 + 1, "slot 26 holds the stored creation code");
        bytes memory other = type(OtherTac).creationCode;
        vm.store(address(chain), bytes32(uint256(26)), bytes32(other.length * 2 + 1));
        uint256 base = uint256(keccak256(abi.encode(uint256(26))));
        for (uint256 i; i < (other.length + 31) / 32; ++i) {
            bytes32 word;
            assembly {
                word := mload(add(add(other, 32), mul(i, 32)))
            }
            vm.store(address(chain), bytes32(base + i), word);
        }
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.BadToken.selector);
        chain.switchTac();
        assertEq(chain.tacToken(), address(tac), "nothing switched");
        assertEq(chain.switchingSupply(), 0);
    }

    /// After the freeze the exodus is paid in the token the chain held when it froze, so the switch is refused then: it would strand the
    /// old token the exodus pays in. Before the freeze it works (above).
    function test_switchTacIsRefusedOnceTheChainHasFrozen() public {
        _seed();
        chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), new bytes(10)));
        vm.warp(chain.queuedAt(0) + chain.FORCE_DELAY() + uint256(30 days));
        bytes memory st = _genesisState();
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", st)));
        chain.freeze(st, 0);
        assertTrue(chain.frozen());
        vm.prank(gov);
        vm.expectRevert(TacitBlocksV2.Frozen.selector);
        chain.switchTac();
        assertEq(chain.tacToken(), address(tac));
    }

    /// FORCE_DELAY lies between MIN_FORCE_DELAY and MAX_FORCE_DELAY, both ends taken. (The contract takes a short delay so that an older
    /// deployment's history can be replayed through it; the deploy script takes only the launch value on mainnet, one hour, so that
    /// FORCE_DELAY + OVERDUE_SLACK is at least TIME_WINDOW.)
    function test_theConstructorTakesAForceDelayWithinItsBounds() public {
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(v0), address(v1));
        uint256 lo = uint256(10 minutes);
        uint256 hi = uint256(1 days);
        uint256[2] memory bad = [lo - 1, hi + 1];
        for (uint256 i; i < 2; ++i) {
            vm.expectRevert(TacitBlocksV2.BadForceDelay.selector);
            new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, bad[i], address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0);
        }
        assertEq(new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, lo, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0).FORCE_DELAY(), lo);
        assertEq(new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, hi, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0).FORCE_DELAY(), hi);
    }

    /// `SwitchedTac`'s constructor reads the supply from the contract that makes it: this test contract makes one, with nothing to mint.
    function switchingSupply() external pure returns (uint256) {
        return 0;
    }

    // ── the pre-check ──

    /// `check` is `land`'s own admission: a fresh block passes it, and a block another landing overtook is refused with the
    /// error `land` gives, for the price of a call.
    function test_checkPassesAFreshBlockAndRefusesAnOvertakenOne() public {
        _seed();
        Blk memory b = _still();
        bytes memory words = _words(b);
        lens.check(alice, words);
        // another block lands on the same parent
        Blk memory other = _still();
        other.feeTo = bob;
        bytes memory otherWords = _words(other);
        chain.land(otherWords, _proofs(), _lists(other));
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        lens.check(alice, words);
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    /// Every refusal `land` makes before it verifies a proof, `check` makes with the same error, and what `check` lets through
    /// `land` takes (given proofs and lists that match).
    function test_checkAgreesWithLandOnEveryWordItReads() public {
        _seed();
        Blk memory b = _still();
        bytes memory good = _words(b);
        lens.check(alice, good);
        uint256[7] memory at = [uint256(0), 2, 9, 10, 11, 12, 17];
        for (uint256 k; k < at.length; ++k) {
            bytes memory bad = bytes.concat(good);
            bad[32 * at[k] + 31] = bytes1(uint8(bad[32 * at[k] + 31]) ^ 0x01);
            bool ok;
            bytes memory fromCheck;
            (ok, fromCheck) = address(lens).staticcall(abi.encodeCall(TacitV2Lens.check, (alice, bad)));
            assertFalse(ok, "check refuses");
            (bool ok2, bytes memory fromLand) = address(chain).call(abi.encodeCall(TacitBlocksV2.land, (bad, _proofs(), _lists(b))));
            assertFalse(ok2, "land refuses");
            assertEq(fromCheck, fromLand, "the same error");
        }
        vm.expectRevert(TacitBlocksV2.BadPublicValues.selector);
        lens.check(alice, hex"00");
        // the block's time runs out
        vm.warp(block.timestamp + chain.TIME_WINDOW() + 1);
        vm.expectRevert(TacitBlocksV2.BadTime.selector);
        lens.check(alice, good);
    }

    /// The turn: inside the window only the turn's leader may land, and `check` says so for the lander it is asked about.
    function test_checkKnowsWhoseTurnItIs() public {
        _seed();
        turns.setLead(bob);
        bytes memory words = _words(_still());
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        lens.check(alice, words);
        lens.check(bob, words);
        vm.warp(block.timestamp + 601);
        lens.check(alice, _words(_still()));
    }

    // ── the gate ──

    /// A leader that lost the race pays a refused call, not the stream: once the block it settles has been overtaken, the gate
    /// stops before the entry runs.
    function test_theGateStopsABlockThatWasOvertakenBeforeTheEntryRuns() public {
        _seed();
        stub.setWeight(2_000_000);
        Blk memory b = _still();
        bytes memory words = _words(b);
        uint256 g = gasleft();
        bytes memory next = gate.begin(address(this), words, hex"aa", hex"a1");
        uint256 streamed = g - gasleft();
        assertGt(streamed, 2_000_000, "the entry's work ran");
        assertEq(stub.calls(), 1);
        assertEq(next, abi.encodePacked(sha256(words), uint8(1)));
        // the other leader lands first
        Blk memory other = _still();
        other.feeTo = bob;
        chain.land(_words(other), _proofs(), _lists(other));
        g = gasleft();
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        gate.step(address(this), words, 1, next, hex"bb");
        uint256 refused = g - gasleft();
        emit log_named_uint("refused step, gas (calldata copies and cheatcode included)", refused);
        // What this protects: a loser pays a reverted call, not the stream. Two bounds, so neither depends on the gas schedule the test runs under:
        // (1) against the streamed work (a stub that weighs 2M here, 20M and more for the real entry): the refusal is a small fraction of it;
        // (2) an absolute one. This figure is a gasleft delta INSIDE one test, so it depends on whether EIP-2929 access costs are charged
        // cold: forge 1.5.1 without `--isolate` keeps everything `setUp` touched warm, while forge 1.10.1 (and 1.5.1 with
        // `--isolate`) charge accounts and slots cold, as a real transaction pays them (61,422 measured that way). The bound is the cold figure plus headroom, the one a leader really pays; the warm run is far below it.
        assertLt(refused * 20, streamed, "a refused step is a small fraction of the stream");
        assertLt(refused, 75_000, "a refused step costs a call");
        vm.expectRevert(TacitBlocksV2.NotOnTop.selector);
        gate.begin(address(this), words, hex"aa", hex"a1");
        assertEq(stub.calls(), 1, "the entry did not run again");
    }

    /// The whole path: the gate's calls record the proof, `land` takes the block with the hash leg being the real leg over the
    /// entry, and the gate refuses what the entry has verified already.
    /// An entry that cannot answer `verify("")` (it reverts) does not stop the gate: the digest counts as not recorded and the stream goes on.
    function test_aVerifyThatRevertsDoesNotStopTheGate() public {
        RevertingVerifyStub rv = new RevertingVerifyStub();
        ZirenStreamGate g = new ZirenStreamGate(IBlocksCheck(address(lens)), IZirenStream(address(rv)));
        Blk memory b = _still();
        bytes memory words = _words(b);
        bytes memory s0 = g.begin(address(this), words, hex"aa", hex"a1");
        assertEq(s0.length, 33);
        assertEq(rv.calls(), 1);
    }

    /// The real generated streaming entry (its runtime code, immutables blank): what `verify` answers for a packet the gate sends, an empty one,
    /// about a digest nothing was streamed for: no `true`. (A revert there would be caught by the gate, the test above.)
    function test_theRealEntryDoesNotSayDoneForAnUnstreamedDigest() public {
        bytes memory code = vm.parseBytes(vm.readFile("test/fixtures/ziren-streaming-entry.hex"));
        address entry = address(0x5157);
        vm.etch(entry, code);
        (bool ok, bytes memory ret) = entry.staticcall(abi.encodeCall(IZirenProofVerifier.verify, ("", bytes32(uint256(1234)))));
        emit log_named_uint("real entry verify(empty): call ok", ok ? 1 : 0);
        emit log_named_uint("real entry verify(empty): return length", ret.length);
        if (ok && ret.length == 32) assertEq(abi.decode(ret, (uint256)), 0, "an unstreamed digest must not read as verified");
    }

    function test_theGatedStreamLandsThroughTheRealLeg() public {
        ZirenBlockVerifier leg = new ZirenBlockVerifier(IZirenProofVerifier(address(stub)));
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(leg), address(v1));
        TacitBlocksV2 c = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0);
        chain = c;
        lens = new TacitV2Lens(chain);
        ZirenStreamGate g2 = new ZirenStreamGate(IBlocksCheck(address(new TacitV2Lens(c))), IZirenStream(address(stub)));
        Blk memory b = _still();
        bytes memory words = _words(b);
        bytes memory s0 = g2.begin(address(this), words, hex"aa", hex"a1");
        bytes memory s1 = g2.step(address(this), words, 1, s0, hex"bb");
        assertEq(s1.length, 33);
        assertTrue(stub.verify("", sha256(words)));
        vm.expectRevert(ZirenStreamGate.AlreadyVerified.selector);
        g2.begin(address(this), words, hex"aa", hex"a1");
        // the hash leg is satisfied by what the entry recorded; the other leg is the stub's
        bytes[] memory proofs = new bytes[](2);
        proofs[0] = "";
        proofs[1] = hex"02";
        c.land(words, proofs, _lists(b));
        assertEq(c.height(), 1);
    }

    /// The gate is no gatekeeper: the entry takes the same calls from anyone, and a gate refuses nothing the chain would take.
    function test_theGateRefusesNothingTheChainWouldTake() public {
        _seed();
        Blk memory b = _still();
        bytes memory words = _words(b);
        bytes memory s0 = gate.begin(address(this), words, hex"aa", hex"a1");
        gate.step(address(this), words, 1, s0, hex"bb");
        assertTrue(stub.done(sha256(words)));
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.height(), 2);
    }

    /// A worker wallet that holds no seat sends the streaming calls for the wallet on turn, inside the window, as it may straight to the
    /// entry: the gate judges the lander it is told of, and the worker is not one (its own landing is refused, as the chain refuses it).
    function test_aWorkerWalletStreamsForTheLeaderInsideTheWindow() public {
        _seed();
        turns.setLead(alice); // alice has the turn: the seat holder
        address worker = address(0x77077); // no seat
        Blk memory b = _still();
        bytes memory words = _words(b);
        vm.startPrank(worker);
        bytes memory s0 = gate.begin(alice, words, hex"aa", hex"a1");
        gate.step(alice, words, 1, s0, hex"bb");
        assertTrue(stub.done(sha256(words)), "the worker's calls recorded the proof");
        // the worker is not the lander: told it is, the gate refuses as `land` would, and so does `land`
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        gate.begin(worker, words, hex"aa", hex"a1");
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        gate.step(worker, words, 1, s0, hex"bb");
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.stopPrank();
        // the leader lands what the worker streamed
        vm.prank(alice);
        chain.land(words, _proofs(), _lists(b));
        assertEq(chain.height(), 2);
    }

    /// The gate judges the lander named, not the sender: the wallet on turn naming another lander is refused, a stranger naming the
    /// wallet on turn is not.
    function test_theGateJudgesTheLanderItIsToldOfNotTheSender() public {
        _seed();
        turns.setLead(alice);
        bytes memory words = _words(_still());
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        vm.prank(alice);
        gate.begin(bob, words, hex"aa", hex"a1");
        assertEq(stub.calls(), 0, "the entry did not run");
        vm.prank(bob);
        gate.begin(alice, words, hex"aa", hex"a1");
        assertEq(stub.calls(), 1);
    }

    /// Past the window anyone may land, so any wallet streams for any wallet and lands what it streamed.
    function test_afterTheWindowAnyWalletStreamsAndLands() public {
        _seed();
        turns.setLead(alice);
        address worker = address(0x77077);
        vm.warp(block.timestamp + 601);
        Blk memory b = _still();
        bytes memory words = _words(b);
        vm.startPrank(worker);
        bytes memory s0 = gate.begin(worker, words, hex"aa", hex"a1");
        gate.step(bob, words, 1, s0, hex"bb"); // naming another wallet changes nothing past the window
        chain.land(words, _proofs(), _lists(b));
        vm.stopPrank();
        assertEq(chain.height(), 2);
    }

    // ── the forced entries' escrow ──

    function _feeChain() internal returns (TacitBlocksV2 c) {
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(v0), address(v1));
        c = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, FEE);
        chain = c;
        lens = new TacitV2Lens(chain);
        vm.deal(alice, 100 ether);
        vm.deal(bob, 10 ether);
    }

    function _entry(uint256 n) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes32(0), ETH, uint8(0), n);
    }

    function test_aForcedEntryEscrowsAtLeastTheFee() public {
        TacitBlocksV2 c = _feeChain();
        assertEq(c.FORCE_FEE(), FEE);
        vm.startPrank(alice);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force(_entry(1));
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: FEE - 1e10}(_entry(1));
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: FEE + 1}(_entry(1)); // not a whole value unit
        c.force{value: FEE}(_entry(1));
        c.force{value: 3 * FEE}(_entry(2)); // a bounty above the fee is kept whole
        vm.stopPrank();
        assertEq(c.queued(), 2);
        assertEq(c.forcedFee(0) * 1e10, FEE);
        assertEq(c.forcedFee(1) * 1e10, 3 * FEE);
        assertEq(c.forcedBy(0), alice);
        assertEq(c.queuedAt(0), block.timestamp, "the timestamp getter reads as it did");
        assertEq(uint256(c.forcedEscrow()) * 1e10, 4 * FEE);
        assertEq(address(c).balance, 4 * FEE);
    }

    function test_theConstructorTakesOnlyWholeValueUnitsOfFee() public {
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(v0), address(v1));
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 1);
    }

    function test_theConstructorRefusesAFloorAboveTheCap() public {
        address[] memory set = new address[](2);
        (set[0], set[1]) = (address(v0), address(v1));
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0.01 ether + 1e10);
        // the cap itself is a fine floor
        new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, 0.01 ether);
    }

    /// What `forceFeeNow` must be for a base fee, worked out in the open: gas times base fee, at least the floor, at most the cap,
    /// rounded up to a value unit.
    function _least(uint256 basefee) internal pure returns (uint256) {
        uint256 raw = basefee > uint256(0.01 ether) / 4_500_000 ? 0.01 ether : basefee * 4_500_000;
        if (raw < FEE) raw = FEE;
        return (raw + 1e10 - 1) / 1e10 * 1e10;
    }

    function test_theLeastEscrowFollowsTheBaseFee() public {
        TacitBlocksV2 c = _feeChain();
        // at low gas it is the floor
        vm.fee(0);
        assertEq(c.forceFeeNow(), FEE);
        vm.fee(0.08 gwei); // 4.5M gas at 0.08 gwei is 0.00036 ether, under the floor
        assertEq(c.forceFeeNow(), FEE);
        vm.fee(0.2 gwei); // exactly the floor: 4.5M x 0.2 gwei = 0.0009 ether, still under
        assertEq(c.forceFeeNow(), FEE);
        // above it, gas times the base fee
        vm.fee(1 gwei);
        assertEq(c.forceFeeNow(), 4_500_000 * 1 gwei);
        assertEq(c.forceFeeNow(), 0.0045 ether);
        vm.fee(2 gwei);
        assertEq(c.forceFeeNow(), 0.009 ether);
        // rounded up to a whole value unit
        vm.fee(1_000_000_007);
        assertEq(4_500_000 * uint256(1_000_000_007), 4_500_000_031_500_000);
        assertEq(c.forceFeeNow(), 4_500_010_000_000_000);
        // at the cap and past it, however absurd
        vm.fee(10 gwei);
        assertEq(c.forceFeeNow(), 0.01 ether);
        vm.fee(2_222_222_222); // the largest base fee whose product is under the cap: it rounds up to the cap exactly
        assertEq(c.forceFeeNow(), 0.01 ether);
        vm.fee(2_222_222_221);
        assertEq(c.forceFeeNow(), _least(2_222_222_221));
        assertLt(c.forceFeeNow(), 0.01 ether + 1);
        vm.fee(type(uint64).max);
        assertEq(c.forceFeeNow(), 0.01 ether);
        vm.fee(type(uint64).max - 1); // the largest the cheat code takes: no overflow
        assertEq(c.forceFeeNow(), 0.01 ether);
    }

    function testFuzz_theLeastEscrowIsAlwaysBetweenTheFloorAndTheCapInWholeUnits(uint64 basefee) public {
        TacitBlocksV2 c = _feeChain();
        vm.fee(basefee);
        uint256 f = c.forceFeeNow();
        assertEq(f, _least(basefee));
        assertGe(f, FEE);
        assertLe(f, 0.01 ether);
        assertEq(f % 1e10, 0);
        assertLe(f / 1e10, type(uint56).max);
    }

    function test_forceNeedsTheLeastEscrowOfTheDay() public {
        TacitBlocksV2 c = _feeChain();
        vm.startPrank(alice);
        vm.fee(1 gwei);
        uint256 least = c.forceFeeNow();
        assertEq(least, 0.0045 ether);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: FEE}(_entry(1)); // the floor no longer covers it
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: least - 1e10}(_entry(1)); // one unit short
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: least + 1}(_entry(1)); // not a whole unit
        c.force{value: least}(_entry(1));
        c.force{value: least + 5e10}(_entry(2)); // more is escrowed whole
        assertEq(c.forcedFee(0) * 1e10, least);
        assertEq(c.forcedFee(1) * 1e10, least + 5e10);
        // when the base fee falls back, the floor is enough again
        vm.fee(0);
        c.force{value: FEE}(_entry(3));
        // at an absurd base fee the cap is all it asks
        vm.fee(type(uint64).max);
        vm.expectRevert(TacitBlocksV2.BadValue.selector);
        c.force{value: 0.01 ether - 1e10}(_entry(4));
        c.force{value: 0.01 ether}(_entry(4));
        vm.stopPrank();
        assertEq(uint256(c.forcedEscrow()) * 1e10, least + least + 5e10 + FEE + 0.01 ether);
        assertEq(address(c).balance, least + least + 5e10 + FEE + 0.01 ether);
    }

    /// Sixteen entries posted as the base fee moves, each at the least of its day: the block that takes them all is paid every escrow,
    /// once, and nothing stays in the chain.
    function test_aLandingOfManyEntriesPaysTheEscrowsTheyWerePostedWith() public {
        TacitBlocksV2 c = _feeChain();
        uint256 total;
        for (uint256 i; i < 16; ++i) {
            vm.fee(i * 0.4 gwei); // 0 up to 6 gwei: floor, then rising, then the cap
            uint256 least = c.forceFeeNow();
            total += least;
            vm.prank(alice);
            c.force{value: least}(_entry(i + 1));
        }
        assertEq(uint256(c.forcedEscrow()) * 1e10, total);
        Blk memory b = _still();
        b.feeTo = carol;
        vm.fee(0);
        c.land(_words(b), _proofs(), _lists(b));
        assertEq(c.queueDone(), 16);
        assertEq(carol.balance, total, "every escrow is paid, once");
        assertEq(c.forcedEscrow(), 0);
        assertEq(address(c).balance, 0);
    }

    /// The block that takes the entries is paid their escrow, to whom its tips go (word 12), and not to whoever sent the landing: a
    /// copy of it takes nothing.
    function test_theLanderOfTheBlockThatTakesTheEntriesIsPaidTheirEscrow() public {
        TacitBlocksV2 c = _feeChain();
        vm.prank(alice);
        c.force{value: FEE}(_entry(1));
        vm.prank(bob);
        c.force{value: 2 * FEE}(_entry(2));
        Blk memory b = _still();
        b.feeTo = carol;
        bytes memory words = _words(b);
        vm.expectEmit(address(c));
        emit TacitBlocksV2.ForcedPaid(1, carol, 3 * FEE);
        vm.prank(alice); // a copy of the landing, sent by someone else
        c.land(words, _proofs(), _lists(b));
        assertEq(carol.balance, 3 * FEE, "paid to the block's named recipient");
        assertEq(alice.balance, 100 ether - FEE, "the sender of the landing gets nothing");
        assertEq(c.forcedEscrow(), 0);
        assertEq(address(c).balance, 0);
        assertEq(c.queueDone(), 2);
    }

    /// A block that names no one pays the lander.
    function test_aBlockThatNamesNoOneEscrowsToItsLander() public {
        TacitBlocksV2 c = _feeChain();
        vm.prank(alice);
        c.force{value: FEE}(_entry(1));
        Blk memory b = _still();
        bytes memory words = _words(b);
        vm.prank(bob);
        c.land(words, _proofs(), _lists(b));
        assertEq(bob.balance, 10 ether + FEE);
    }

    /// A block that takes no entry is paid nothing, and one that takes some of them is paid for those alone.
    function test_onlyTheEntriesABlockTookArePaid() public {
        TacitBlocksV2 c = _feeChain();
        vm.prank(alice);
        c.force{value: FEE}(_entry(1));
        Blk memory b0 = _still();
        // a block that stops before the entry (the entry is not overdue yet)
        bytes32[18] memory w = abi.decode(_words(b0), (bytes32[18]));
        w[10] = bytes32(uint256(0));
        w[11] = c.queueHash(0);
        b0.feeTo = carol;
        w[12] = bytes32((uint256(uint160(carol)) << 64) | block.timestamp);
        c.land(abi.encode(w), _proofs(), _lists(b0));
        assertEq(carol.balance, 0, "nothing taken, nothing paid");
        assertEq(c.forcedEscrow() * 1e10, FEE);
        vm.prank(bob);
        c.force{value: FEE}(_entry(2));
        Blk memory b = _still();
        b.feeTo = carol;
        c.land(_words(b), _proofs(), _lists(b));
        assertEq(carol.balance, 2 * FEE);
        assertEq(c.forcedEscrow(), 0);
    }

    /// A payee that cannot take the escrow in PUSH_GAS is credited it, and the block lands all the same.
    function test_aPayeeThatRefusesIsCreditedTheEscrow() public {
        TacitBlocksV2 c = _feeChain();
        vm.prank(alice);
        c.force{value: FEE}(_entry(1));
        vm.etch(carol, hex"fe");
        Blk memory b = _still();
        b.feeTo = carol;
        c.land(_words(b), _proofs(), _lists(b));
        assertEq(c.owed(ETH, carol), FEE);
        assertEq(c.totalOwed(ETH), FEE);
        c.withdraw(ETH, carol);
        assertEq(carol.balance, FEE);
    }

    /// A forced entry's escrow is no part of what the chain holds for notes, deposits or credits: the freeze sets aside the pools'
    /// worth, and the escrow of the entries no block took goes back to those who posted them.
    function test_theFreezeReturnsTheEscrowOfEntriesNoBlockTook() public {
        TacitBlocksV2 c = _feeChain();
        vm.prank(alice);
        c.force{value: FEE}(_entry(1));
        vm.prank(bob);
        c.force{value: 2 * FEE}(_entry(2));
        // block 1 takes the first entry only
        Blk memory b = _still();
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(uint256(1));
        w[11] = c.queueHash(1);
        w[12] = bytes32((uint256(uint160(carol)) << 64) | block.timestamp);
        c.land(abi.encode(w), _proofs(), _lists(b));
        assertEq(carol.balance, FEE);
        // the second entry waits unreached until the chain may be frozen
        vm.warp(c.queuedAt(1) + c.FORCE_DELAY() + uint256(30 days));
        vm.expectRevert(TacitBlocksV2.NotFrozen.selector);
        c.refundForced(1);
        // the freeze reads the last state's bytes: the test blocks carry no real state, so the digest stored (slot 0) is set to that
        // of the genesis state's bytes, which the freeze then reads
        bytes memory s = _genesisState();
        vm.store(address(c), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        c.freeze(s, 0);
        assertTrue(c.frozen());
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        c.refundForced(0); // taken by a block: paid already
        uint256 before = bob.balance;
        assertEq(c.exodusHeld(ETH), 0, "the escrow is no part of what is set aside for the notes");
        c.refundForced(1);
        assertEq(c.owed(ETH, bob), 2 * FEE);
        c.withdraw(ETH, bob);
        assertEq(bob.balance - before, 2 * FEE);
        vm.expectRevert(TacitBlocksV2.NotPending.selector);
        c.refundForced(1); // once
        assertEq(c.forcedEscrow(), 0);
        assertEq(address(c).balance, 0);
    }

    // ── payouts as the block lands ──

    /// A successor that cannot take its totals as the block lands is credited them, and `withdraw` passes them on, as the alpha
    /// always did; one that can is paid at once.
    function test_aSuccessorThatRefusesIsCreditedItsTotals() public {
        _seed();
        address next = address(0x2e47);
        address kind = address(0x2e48);
        Blk memory b = _still();
        b.moves = bytes.concat(_move(next, TAC, bytes32("n1"), 3e10), _move(kind, ETH, bytes32("n2"), 1e8));
        b.totals = bytes.concat(_total(next, TAC, 3e10), _total(kind, ETH, 1e8));
        (b.pool[1], b.shares[1]) = (b.pool[1] - 3e10, b.shares[1] - 3e10 - 3e7);
        (b.pool[0], b.shares[0]) = (b.pool[0] - 1e8, b.shares[0] - 1e8 - 1e5);
        tac.setRefuses(next, true);
        _land(b);
        assertEq(chain.owed(TAC, next), 3e10 * UNIT, "refused: credited");
        assertEq(chain.totalOwed(TAC), 3e10 * UNIT);
        assertEq(tac.balanceOf(next), 0);
        assertEq(kind.balance, 1e8 * UNIT, "the other is paid at once");
        assertEq(chain.migrated(2, next, TAC), 3e10);
        tac.setRefuses(next, false);
        chain.withdraw(TAC, next);
        assertEq(tac.balanceOf(next), 3e10 * UNIT);
    }

    /// What a deposit paid above its shares' cost is sent back to its refund address as the block lands (a refund address that
    /// refuses is credited).
    function test_aDepositsOverpayIsSentBackAsTheBlockLands() public {
        _seed();
        bytes32 body = bytes32(uint256(0xfeed));
        _deposit(ETH, 1e8, 3e8, body); // pays 3 units for 1 unit's shares at rate 1: 2 back
        Blk memory b = _still();
        b.deposits = _dep(ETH, 1e8, 3e8, body);
        b.pool[0] += 1e8;
        b.shares[0] += 1e8;
        uint256 had = alice.balance;
        _land(b);
        assertEq(alice.balance - had, 2e8 * UNIT);
        assertEq(chain.owed(ETH, alice), 0);
        // the same for a refund address that refuses
        bytes32 body2 = bytes32(uint256(0xfeee));
        address stubborn = address(0x57b);
        vm.deal(address(this), 10 ether);
        chain.deposit{value: 3e8 * UNIT}(ETH, 1e8, 3e8, body2, stubborn);
        vm.etch(stubborn, hex"fe");
        Blk memory c = _still();
        c.deposits = _dep(ETH, 1e8, 3e8, body2);
        c.refunds = new address[](1);
        c.refunds[0] = stubborn;
        c.pool[0] += 1e8;
        c.shares[0] += 1e8;
        _land(c);
        assertEq(chain.owed(ETH, stubborn), 2e8 * UNIT);
        chain.withdraw(ETH, stubborn);
        assertEq(stubborn.balance, 2e8 * UNIT);
    }

    /// The freeze holds the exits to what the chain counted, as landing held the pools to it: a state that names a larger pool than the
    /// last block's (the block program's words and its state agree, so only a state its proofs did not mean can) has the excess counted
    /// as taken already, and a state of the same pool counts none.
    function test_aFrozenStateIsHeldToTheCountTheChainKept() public {
        _seed();
        uint256 counted = chain.inChain(ETH);
        assertEq(counted, 5e8);
        uint256 snap = vm.snapshotState();
        for (uint256 k; k < 2; ++k) {
            // an overdue entry for the freeze to find
            chain.force(abi.encodePacked(bytes32(0), ETH, uint8(0), new bytes(10)));
            vm.warp(chain.queuedAt(0) + chain.FORCE_DELAY() + uint256(30 days));
            // the state's bytes: the genesis state with ETH's pool set (pool, then shares, u64 each at the bytes' end)
            bytes memory s = _genesisState();
            uint256 named = k == 0 ? counted : counted + 777;
            uint256 at = s.length - 64;
            for (uint256 j; j < 8; ++j) {
                s[at + 7 - j] = bytes1(uint8(named >> (8 * j)));
            }
            vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
            chain.freeze(s, 0);
            (uint64 pool,) = chain.pools(ETH);
            assertEq(pool, named, "the pool is the state's");
            assertEq(chain.inChain(ETH), counted, "what the chain holds for the notes is what it counted");
            assertEq(chain.exodusTaken(ETH), named - counted, "the excess is counted as taken");
            vm.revertToState(snap);
        }
    }

    /// A token that calls back into the chain as it pays (a hook, as ERC-777 has) cannot re-enter it: every entry point that moves value or
    /// state a stranger can call is refused with `Reentered` while a landing pays (the revert data names the lock, not some other
    /// check), and a payout whose token stops on that is credited, one that goes on is paid, whichever the token does. Removing
    /// `nonReentrant` from any one of these entries fails this test (each was removed in turn and the test failed; `switchTac` is
    /// governance's alone, so a token cannot reach it, and its lock is the same modifier).
    function test_aTokenThatCallsBackWhileItPaysCannotReenter() public {
        _seed();
        bytes[7] memory calls = [
            abi.encodeCall(TacitBlocksV2.withdraw, (DAI, alice)),
            abi.encodeCall(TacitBlocksV2.force, (hex"00")),
            abi.encodeCall(TacitBlocksV2.reclaim, (DAI, 1, 1, bytes32(uint256(1)), alice)),
            abi.encodeCall(TacitBlocksV2.deposit, (DAI, 1, 1, bytes32(uint256(1)), alice)),
            abi.encodeCall(TacitBlocksV2.land, (hex"", new bytes[](0), _lists(_still()))),
            abi.encodeCall(TacitBlocksV2.refundForced, (0)),
            abi.encodeCall(TacitBlocksV2.freeze, (hex"", 0))
        ];
        string[7] memory names = ["withdraw", "force", "reclaim", "deposit", "land", "refundForced", "freeze"];
        for (uint256 k; k < calls.length; ++k) {
            for (uint256 strict; strict < 2; ++strict) {
                uint256 snap = vm.snapshotState();
                dai.setHook(address(chain), calls[k], strict == 1);
                // the hook is the DAI token itself: it must be able to pass every check but the lock
                vm.deal(address(dai), 1 ether);
                dai.mint(address(dai), 10e18);
                vm.prank(address(dai));
                dai.approve(address(chain), type(uint256).max);
                Blk memory b = _still();
                b.exits = _exit(DAI, 1e6, bob);
                b.pool[2] -= 1e6;
                b.shares[2] -= 1e6;
                uint256 paid = dai.balanceOf(bob);
                _land(b);
                if (strict == 1) {
                    // the token stopped the transfer (and with it its own record of the hook): credited, as a refusal always is
                    assertEq(dai.balanceOf(bob), paid, names[k]);
                    assertEq(chain.owed(DAI, bob), 1e6 * UNIT, names[k]);
                } else {
                    assertEq(dai.hookCalls(), 1, "the hook ran");
                    assertFalse(dai.hookOk(), string.concat(names[k], ": the chain refused it"));
                    assertEq(dai.balanceOf(bob), paid + 1e6 * UNIT, names[k]);
                    assertEq(chain.owed(DAI, bob), 0, names[k]);
                }
                // (a token that stops on the hook's failure reverts its own transfer, and its record of the answer with it)
                if (strict == 0) assertEq(bytes4(dai.hookRet()), TacitBlocksV2.Reentered.selector, string.concat(names[k], ": refused by the lock"));
                assertEq(chain.height(), 2);
                vm.revertToState(snap);
            }
        }
    }

    /// What the gate costs on the beta entry's real streaming calls (the merged `begin` with 121.5 KB of calldata, the largest measured on
    /// our proofs, and step 1 with 87.5 KB): the same two calls straight to an entry that does no work, and through the gate, each billed
    /// the way a transaction is (the larger of intrinsic + standard calldata + execution and the EIP-7623 floor). The entry's own work is
    /// the same either way, so the difference is the gate's. The gated `begin` also has to fit one transaction of the public mempool.
    function test_gas_theGateOverheadOnTheBetaEntrysRealSizedCalls() public {
        _seed();
        bytes memory words = _words(_still());
        bytes32 digest = sha256(words);
        uint256[2] memory sizes = [uint256(121_508), 87_556];
        uint256 sumDirect;
        uint256 sumGate;
        for (uint256 k; k < 2; ++k) {
            bytes memory direct;
            bytes memory gated;
            if (k == 0) {
                // the entry's own call is `sizes[0]` bytes: the wire (a little over half of it) and the first step's chunk
                uint256 rest = sizes[0] - 4 - 3 * 32 - 2 * 32;
                bytes memory wire = _noise(rest * 55 / 100, 1);
                bytes memory chunk = _noise(rest - wire.length, 2);
                direct = abi.encodeCall(IZirenStream.begin, (wire, digest, chunk));
                gated = abi.encodeCall(ZirenStreamGate.begin, (alice, words, wire, chunk));
                assertLe(gated.length, 131_072 - 256, "the gated begin fits one public-mempool transaction, with room for the envelope");
            } else {
                // the state a step is given is the entry's last answer, led by the block's digest; about one eighth of the bytes
                bytes memory state = bytes.concat(digest, _noise(sizes[k] / 8, k + 10));
                bytes memory chunk = _noise(sizes[k] - state.length - 150, k + 20);
                direct = abi.encodeCall(IZirenStream.step, (1, state, chunk));
                gated = abi.encodeCall(ZirenStreamGate.step, (alice, words, 1, state, chunk));
            }
            (uint256 execD, uint256 billedD) = _bill(address(stub), direct, alice);
            (uint256 execG, uint256 billedG) = _bill(address(gate), gated, alice);
            console.log(string.concat("call ", vm.toString(k), ": calldata ", vm.toString(direct.length), " -> ", vm.toString(gated.length)));
            console.log(string.concat("   execution ", vm.toString(execD), " -> ", vm.toString(execG), ", billed ", vm.toString(billedD), " -> ", vm.toString(billedG)));
            sumDirect += billedD;
            sumGate += billedG;
        }
        console.log(string.concat("two calls billed: direct ", vm.toString(sumDirect), ", through the gate ", vm.toString(sumGate), ", overhead ", vm.toString(sumGate - sumDirect)));
        assertLt(sumGate - sumDirect, 400_000, "the gate adds under 400k to a settlement of about 17M");
    }

    /// A transaction's bill for `data` sent to `to` by `from`, and the execution gas it took (all of the touched accounts cold).
    function _bill(address to, bytes memory data, address from) internal returns (uint256 exec, uint256 billed) {
        uint256 zeros;
        for (uint256 i; i < data.length; ++i) {
            if (data[i] == 0) ++zeros;
        }
        uint256 standard = 21_000 + 4 * zeros + 16 * (data.length - zeros);
        uint256 floor = 21_000 + 10 * (zeros + 4 * (data.length - zeros));
        vm.cool(address(stub));
        vm.cool(address(gate));
        vm.cool(address(chain));
        vm.cool(address(turns));
        vm.prank(from);
        uint256 g = gasleft();
        (bool ok,) = to.call(data);
        exec = g - gasleft();
        assertTrue(ok, "the call goes through");
        billed = standard + exec > floor ? standard + exec : floor;
    }

    /// `n` bytes of noise (nearly all nonzero, as a proof's field elements are), the same for the same `salt`.
    function _noise(uint256 n, uint256 salt) internal pure returns (bytes memory out) {
        out = new bytes(n);
        bytes32 h = keccak256(abi.encode(salt));
        assembly {
            for { let i := 0 } lt(i, n) { i := add(i, 32) } {
                h := keccak256(0, 0)
                mstore(0, h)
                h := keccak256(0, 32)
                mstore(add(add(out, 32), i), h)
            }
        }
    }

    /// The escrow and the tips leave in the same landing as the exits, whatever the gas a receiver takes: a block of many exits to
    /// receivers that burn gas stays within what PUSH_GAS leaves each.
    function test_gasABurningReceiverCanCostIsBounded() public {
        _seed();
        GasBurnerK burner = new GasBurnerK();
        Blk memory b = _still();
        for (uint256 i; i < 8; ++i) {
            b.exits = bytes.concat(b.exits, _exit(ETH, 1e6, address(burner)));
        }
        b.pool[0] -= 8e6;
        b.shares[0] -= 8e6 + 8e3;
        uint256 g = gasleft();
        _land(b);
        uint256 used = g - gasleft();
        assertLt(used, 8 * (uint256(10_000) + 30_000) + 600_000, "each refusal costs at most PUSH_GAS and a credit");
        assertEq(chain.owed(ETH, address(burner)), 8e6 * UNIT);
    }
}

/// A token that is not `SwitchedTac` (other creation code, so another address).
contract OtherTac {
    mapping(address => uint256) public balanceOf;

    constructor() {
        balanceOf[address(0xBAD)] = 1e30;
    }
}

contract GasBurnerK {
    receive() external payable {
        while (true) {}
    }
}
