// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {console2} from "forge-std/Test.sol";
import {TacitBlocksV2, ITurns, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitSeatsV2, IERC20Seats} from "../src/TacitSeatsV2.sol";
import {TacitV2Lens} from "../src/TacitV2Lens.sol";
import {ZirenStreamGate, IZirenStream, IBlocksCheck} from "../src/ZirenStreamGate.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";
import {StreamStub} from "./TacitBlocksV2K.t.sol";

/// A Safe's shape: a proxy that loads its singleton from slot 0 and delegatecalls it, and a singleton whose `receive` logs the payment.
contract SafeSingletonLike {
    event SafeReceived(address indexed sender, uint256 value);

    receive() external payable {
        emit SafeReceived(msg.sender, msg.value);
    }
}

contract SafeProxyLike {
    address internal singleton;

    constructor(address s) {
        singleton = s;
    }

    fallback() external payable {
        assembly {
            let s := sload(0)
            calldatacopy(0, 0, calldatasize())
            let ok := delegatecall(gas(), s, 0, calldatasize(), 0, 0)
            returndatacopy(0, 0, returndatasize())
            if iszero(ok) { revert(0, returndatasize()) }
            return(0, returndatasize())
        }
    }
}

/// A wallet whose `receive` does `NEED` gas of work (a loop that reads the gas left), nothing else.
contract GasHungryWallet {
    uint256 internal immutable NEED;

    constructor(uint256 need) {
        NEED = need;
    }

    receive() external payable {
        uint256 g = gasleft();
        while (g - gasleft() < NEED) {}
    }
}

/// A wallet that counts its payments in storage: the first costs a cold SSTORE (22,100 gas), more than a push gives.
contract CountingWallet {
    uint256 public count;

    receive() external payable {
        ++count;
    }
}

/// The ledger of the ETH the chain holds, which must always be what it says it owes: the pool's worth, the pending deposits, the escrow of
/// the forced entries no block has taken, and the credits not withdrawn.
abstract contract EthBooks is TacitBlocksV2Base {
    function _ethBooks(string memory when_) internal view {
        (uint64 pool,) = chain.pools(ETH);
        uint256 owes = (uint256(pool) - chain.exodusTaken(ETH) + chain.pendingIn(ETH) + chain.forcedEscrow()) * UNIT + chain.totalOwed(ETH);
        assertEq(address(chain).balance, owes, string.concat("the ETH books: ", when_));
    }
}

/// The real `TacitSeatsV2` as the chain's turns, with real seat flows: the house leading, a stranger's seat drawn and staked, the seed kept
/// by `land` itself, the stake following the chain's switched TAC.
contract TacitBlocksV2RealSeatsTest is EthBooks {
    TacitSeatsV2 seats;
    address house = address(0xA11CE5);
    address stranger = address(0x57A9E);
    uint256 constant SEAT_STAKE = 100e18;
    uint256 constant SLOT = 50;
    uint256 constant EPOCH = SLOT * 16;
    bytes32 constant TAC_SALT = bytes32(uint256(0x7ac));

    function setUp() public override {
        super.setUp();
        vm.roll(EPOCH * 100);
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        seats = new TacitSeatsV2(IERC20Seats(address(tac)), SEAT_STAKE, SLOT, house, 10, predicted);
        chain = new TacitBlocksV2(
            set, gov, SPEND_VK, ITurns(address(seats)), 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], TAC_SALT, hasher, 0, 0
        );
        lens = new TacitV2Lens(chain);
        assertEq(address(chain), predicted, "the seats were made for this chain");
        tac.mint(stranger, 10_000e18);
        vm.prank(stranger);
        tac.approve(address(seats), type(uint256).max);
    }

    function _landFrom(address who, Blk memory b) internal {
        bytes memory words = _words(b);
        TacitBlocksV2.Lists memory l = _lists(b);
        vm.prank(who);
        chain.land(words, _proofs(), l);
    }

    /// An epoch whose seed nobody kept is the house's: only it lands inside the window, and once the window has passed with no block, anyone.
    function test_theHouseLeadsAnEpochWhoseSeedWasNeverKept() public {
        vm.roll(EPOCH * 101 + 10); // past the seed window
        assertEq(seats.seedOf(101), bytes32(0));
        assertEq(seats.leader(), house);
        Blk memory b = _still();
        bytes memory words = _words(b);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        assertEq(seats.seedOf(101), bytes32(0), "a refused landing keeps nothing");
        _landFrom(house, b);
        assertEq(chain.height(), 1);
        // the window: a second block by a stranger is refused until WINDOW has passed
        b = _still();
        words = _words(b);
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        vm.warp(T0 + 601);
        b = _still();
        _landFrom(alice, b);
        assertEq(chain.height(), 2, "after the window anyone lands");
    }

    /// `land` calls `turn()`, which keeps the epoch's seed when it is the first call in the seed window: a landing by the house in the
    /// epoch's second block leaves the seed kept, from the beacon chain's randomness.
    function test_aLandingInTheSeedWindowKeepsTheEpochsSeed() public {
        vm.roll(EPOCH * 101 + 1);
        vm.prevrandao(bytes32(uint256(0xbeef)));
        assertEq(seats.seedOf(101), bytes32(0));
        _landFrom(house, _still());
        assertEq(seats.seedOf(101), keccak256(abi.encode(bytes32(uint256(0xbeef)), uint256(101))), "kept by the landing");
    }

    /// Finds, by the contract's own draw, a randomness for which the stranger's one seat leads the slot of block `at`.
    function _randomnessThatSeatsTheStranger(uint256 at) internal returns (bytes32 found) {
        uint256 snap = vm.snapshotState();
        for (uint256 r = 1; r < 400; ++r) {
            vm.roll(at);
            vm.prevrandao(bytes32(r));
            seats.turn();
            if (seats.leaderAt(at) == stranger) found = bytes32(r);
            vm.revertToState(snap);
            if (found != 0) return found;
        }
        revert("no randomness seats the stranger in 400 tries");
    }

    /// A stranger's seat, staked in the chain's TAC, is drawn for a slot and leads it: the house is refused in that slot, the stranger lands,
    /// and after the window anyone does. `check` agrees once the seed is kept.
    function test_aStrangerSeatStakedInTacLeadsItsSlotAndLandsIt() public {
        vm.prank(stranger);
        seats.join();
        assertEq(seats.seatsOf(stranger), 1);
        assertEq(tac.balanceOf(address(seats)), SEAT_STAKE, "the stake is locked in TAC");
        uint256 at = EPOCH * 101 + 1; // the next epoch's first slot, in its seed window
        bytes32 r = _randomnessThatSeatsTheStranger(at);
        vm.roll(at);
        vm.prevrandao(r);
        assertEq(seats.turn(), stranger, "a first call keeps the seed and says who leads");
        assertEq(seats.leaderAt(at), stranger);
        Blk memory b = _still();
        bytes memory words = _words(b);
        // `check` reads the turn now that the seed is kept
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        lens.check(house, words);
        lens.check(stranger, words);
        vm.prank(house);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
        _landFrom(stranger, b);
        assertEq(chain.height(), 1);
        // the stranger leaves, and its TAC comes back after EXIT_DELAY
        vm.startPrank(stranger);
        seats.leave(0);
        vm.expectRevert(TacitSeatsV2.TooSoon.selector);
        seats.claim();
        vm.warp(T0 + 7 days + 1);
        seats.claim();
        vm.stopPrank();
        assertEq(tac.balanceOf(stranger), 10_000e18);
    }

    /// A TAC switch moves the stake of a seat joined afterwards to the chain's new token, while the seat joined before stays in the TAC it
    /// locked and comes back in it.
    function test_theStakeFollowsTheChainsSwitchedTac() public {
        vm.warp(T0 + 601);
        _seed();
        address switched = chain.SWITCHED_TAC();
        assertEq(seats.stakeToken(), address(tac));
        vm.prank(stranger);
        seats.join(); // before the switch: in TAC
        vm.prank(gov);
        chain.switchTac();
        assertEq(chain.tacToken(), switched);
        assertEq(seats.stakeToken(), switched, "from the switch on a seat locks the new TAC");
        // the new TAC reaches the stranger as an exit of the chain's TAC pool, paid as the block lands (the window since the last landing has passed)
        vm.warp(T0 + 1300);
        Blk memory b = _still();
        b.exits = _exit(TAC, 1e10, stranger); // 100 TAC
        (b.pool[1], b.shares[1]) = (b.pool[1] - 1e10, b.shares[1] - 1e10);
        _land(b);
        assertEq(SwitchedTac(switched).balanceOf(stranger), 100e18);
        vm.startPrank(stranger);
        SwitchedTac(switched).approve(address(seats), type(uint256).max);
        seats.join();
        vm.stopPrank();
        assertEq(SwitchedTac(switched).balanceOf(address(seats)), SEAT_STAKE, "the new seat is staked in the new TAC");
        assertEq(tac.balanceOf(address(seats)), SEAT_STAKE, "the old seat stays in TAC");
        assertEq(seats.seatsOf(stranger), 2);
        assertEq(seats.tacSeatsOf(stranger), 1);
        // leaving: the TAC seat first
        vm.startPrank(stranger);
        seats.leave(0);
        seats.leave(0);
        vm.warp(T0 + 1300 + 7 days + 1);
        seats.claim();
        vm.stopPrank();
        assertEq(tac.balanceOf(stranger), 10_000e18, "the old seat came back in TAC");
        assertEq(SwitchedTac(switched).balanceOf(stranger), 100e18, "the new seat came back in the new TAC");
        assertEq(tac.balanceOf(address(seats)) + SwitchedTac(switched).balanceOf(address(seats)), 0);
    }

    /// What `check` costs with the real Seats' `turn()` read when the seed is kept (the common case).
    /// MEASURED, cold: 65,069 gas on forge 1.10.1, which cools the storage slots a `vm.cool` names (the real cold cost); 58,069 on
    /// forge 1.5.1, which keeps the slots of the test's own earlier calls warm. The bound holds on both.
    function test_gas_checkWithTheRealTurnRead() public {
        vm.roll(EPOCH * 101 + 10);
        vm.prank(house);
        seats.turn();
        Blk memory b = _still();
        bytes memory words = _words(b);
        vm.cool(address(chain));
        vm.cool(address(seats));
        uint256 g = gasleft();
        lens.check(house, words);
        uint256 cold = g - gasleft();
        g = gasleft();
        lens.check(house, words);
        uint256 warm = g - gasleft();
        console2.log("check with the real turn() read, cold / warm:", cold, warm);
        assertLt(cold, 70_000, "check with the real turn read");
    }

    /// The most gas `turn()` needs when it does not write (what `check` reads it for), worst case in storage reached: many seats, a seat
    /// change pending for the next epoch, every slot cold. `check` gives the read 40,000 gas, about 15 percent over the worst read.
    /// MEASURED: 34,873 gas on forge 1.10.1, which cools the storage slots a `vm.cool` names (the real cold cost); 11,309 on forge 1.5.1,
    /// which keeps the slots of the test's own earlier calls warm (so it undercounts). The assertion is what holds on both: the cap
    /// exceeds the worst read, and the worst read is not below what forge 1.5.1 measures (a read cheaper than that means the scenario
    /// no longer touches the slots it should).
    function test_gas_theTurnReadWithoutAWriteIsWellUnderCheckCap() public {
        for (uint256 i; i < 40; ++i) {
            tac.mint(address(uint160(0x5000 + i)), SEAT_STAKE);
            vm.startPrank(address(uint160(0x5000 + i)));
            tac.approve(address(seats), type(uint256).max);
            seats.join();
            vm.stopPrank();
        }
        vm.roll(EPOCH * 101 + 1);
        seats.turn(); // the seed is kept
        vm.prank(address(0x5003));
        seats.leave(3); // a change pending for the next epoch: the seat and count slots hold two versions
        uint256 worst;
        for (uint256 k; k < 16; ++k) {
            vm.roll(EPOCH * 101 + 10 + k * SLOT);
            vm.cool(address(seats));
            uint256 g = gasleft();
            seats.turn();
            uint256 used = g - gasleft();
            if (used > worst) worst = used;
        }
        console2.log("the worst read of turn() (no write), cold, over 16 slots:", worst);
        assertLt(worst, 40_000, "check's cap on the turn read (40,000) must exceed the worst read measured");
        assertGt(worst, 11_000, "the scenario must still reach the slots the worst read touches");
    }

    /// In the first blocks of an epoch whose seed nobody has kept, `turn()` writes (it keeps the seed), so `check`, a view, cannot read it
    /// and checks no turn; `land` can, and refuses a stranger. What `check` must not do is cost the caller for it: a read that fails must
    /// not burn the gas the caller has left. (A tx that calls `check` on chain, as `ZirenStreamGate` does, would otherwise lose
    /// all but a sixty-fourth of its gas in those blocks.)
    function test_aCheckThatCannotReadTheTurnDoesNotBurnTheCallersGas() public {
        vm.roll(EPOCH * 101 + 1);
        assertEq(seats.seedOf(101), bytes32(0));
        Blk memory b = _still();
        bytes memory words = _words(b);
        uint256 g = gasleft();
        lens.check{gas: 20_000_000}(alice, words); // passes: the turn is not read
        uint256 used = g - gasleft();
        console2.log("check in the seed window, gas used:", used);
        assertLt(used, 300_000, "check burned the gas it was given");
        vm.prank(alice);
        vm.expectRevert(TacitBlocksV2.NotYourTurn.selector);
        chain.land(words, _proofs(), _lists(b));
    }

    /// The same through the gate, which calls `check` on chain in every streaming transaction: a `begin` sent with 12M gas in the seed window
    /// costs what it needs, not what it was given.
    function test_theGatedStreamInTheSeedWindowCostsWhatItNeeds() public {
        StreamStub stub = new StreamStub();
        ZirenStreamGate gate = new ZirenStreamGate(IBlocksCheck(address(lens)), IZirenStream(address(stub)));
        vm.roll(EPOCH * 101 + 1);
        Blk memory b = _still();
        bytes memory words = _words(b);
        uint256 g = gasleft();
        gate.begin{gas: 12_000_000}(house, words, hex"01", hex"02");
        uint256 used = g - gasleft();
        console2.log("gate.begin in the seed window, gas used:", used);
        assertLt(used, 500_000, "the gate's begin burned the gas it was given");
    }
}

/// Entries of the forced queue with real money: several posters at several base fees, a first block that takes some and pays a smart
/// wallet, a stalled chain whose block passes one over and takes another (a deposit's), paid to a wallet that cannot take it at once,
/// then the freeze with one entry still waiting. The ETH books are checked after every step, and everything ends at zero.
contract TacitBlocksV2ForcedFlowsTest is EthBooks {
    uint256 constant FEE = 0.001 ether;
    address dave = address(0xDA7E);

    function setUp() public override {
        super.setUp();
        address[] memory set = new address[](2);
        set[0] = address(v0);
        set[1] = address(v1);
        chain = new TacitBlocksV2(set, gov, SPEND_VK, turns, 600, 10 minutes, address(tac), address(dai), address(wst), EMPTY_ROOT, [NONE, NONE, NONE, NONE], bytes32(0), hasher, 0, FEE);
        lens = new TacitV2Lens(chain);
        vm.deal(bob, 10 ether);
        vm.deal(carol, 10 ether);
    }

    function _force(address who, uint256 basefee, uint256 extra, bytes memory payload) internal returns (uint256 paid) {
        vm.fee(basefee);
        paid = chain.forceFeeNow() + extra;
        vm.prank(who);
        chain.force{value: paid}(payload);
    }

    function _junk(uint256 n) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes32(0), ETH, uint8(0), n);
    }

    function _takingTo(Blk memory b, uint256 done, uint256 skip, address payee, uint256 time) internal view returns (bytes memory) {
        b.feeTo = payee;
        b.time = time;
        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32((uint256(uint160(payee)) << 64) | time | (skip << 224));
        return abi.encode(w);
    }

    function test_severalEntriesOneSkippedOnePendingDepositThenTheFreeze() public {
        SafeProxyLike wallet = new SafeProxyLike(address(new SafeSingletonLike()));
        CountingWallet heavy = new CountingWallet();
        // E0 alice and E1 bob: the floor, and 1 gwei
        uint256 f0 = _force(alice, 0, 0, _junk(0));
        uint256 f1 = _force(bob, 1 gwei, 0, _junk(1));
        assertEq(f0, FEE);
        assertEq(f1, 0.0045 ether);
        _ethBooks("two entries posted");
        // block 1 (11 minutes on) takes both: the escrow goes to a smart wallet, which takes it where it is sent
        vm.warp(T0 + 11 minutes);
        Blk memory b = _still();
        bytes memory w = _takingTo(b, 2, 0, address(wallet), T0 + 11 minutes);
        chain.land(w, _proofs(), _lists(b));
        assertEq(chain.queueDone(), 2);
        assertEq(address(wallet).balance, f0 + f1, "a Safe-shaped wallet is paid the escrow as the block lands");
        assertEq(chain.owed(ETH, address(wallet)), 0);
        _ethBooks("block 1");
        // E2: carol, 2 gwei, with 5 units more than asked
        vm.warp(T0 + 12 minutes);
        uint256 f2 = _force(carol, 2 gwei, 5e10, _junk(2));
        assertEq(f2, 0.009 ether + 5e10);
        // the chain stalls; E3, a deposit's entry, and E4 come late
        uint256 edge = T0 + 12 minutes + 7 days + 10 minutes;
        bytes32 body = bytes32(uint256(0xdeb0));
        _deposit(ETH, 1e6, 1e6, body);
        vm.warp(edge - 20 minutes);
        bytes memory dep = abi.encodePacked(bytes32(0), ETH, uint8(1), uint64(1e6), uint64(1e6), body);
        uint256 f3 = _force(alice, 0.5 gwei, 0, dep);
        assertEq(f3, 4_500_000 * 0.5 gwei);
        assertEq(chain.forcedFee(3) * UNIT, f3);
        vm.warp(edge - 1 minutes);
        uint256 f4 = _force(bob, 1 gwei, 0, _junk(4));
        _ethBooks("five entries posted");
        assertEq(chain.forcedEscrow() * UNIT, f2 + f3 + f4);
        // block 2, at the edge: passes E2 over, takes E3 (E4 is not overdue yet), pays a wallet that cannot take it in a push
        vm.warp(edge);
        b = _still();
        w = _takingTo(b, 4, 1, address(heavy), edge);
        vm.expectEmit(address(chain));
        emit TacitBlocksV2.ForcedPaid(2, address(heavy), f3);
        chain.land(w, _proofs(), _lists(b));
        assertEq(chain.queueDone(), 4);
        assertEq(heavy.count(), 0, "the push did not fit its gas");
        assertEq(chain.owed(ETH, address(heavy)), f3, "so the escrow of the taken entry is credited (the skipped entry's is paid to no one)");
        assertEq(chain.pendingIn(ETH), 1e6, "the block took the deposit's entry but carried no deposit: it stays pending");
        _ethBooks("block 2");
        chain.withdraw(ETH, address(heavy));
        assertEq(address(heavy).balance, f3);
        assertEq(chain.owed(ETH, address(heavy)), 0);
        _ethBooks("the credit pulled");
        // nothing is left to take back for the entries the queue is past: the skipped one's escrow stays in the chain, counted
        assertEq(chain.forcedEscrow() * UNIT, f2 + f4);
        // the last entry waits unreached for the whole exodus delay: the chain freezes, its escrow goes back to its poster, and the deposit too
        vm.warp(edge - 1 minutes + chain.FORCE_DELAY() + uint256(30 days));
        bytes memory s = abi.encodePacked(
            EMPTY_ROOT, uint64(0), new bytes(32 * 32), bytes32(0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c), uint64(1),
            new bytes(32 * 31), EMPTY_ROOT, chain.CHAIN(), uint64(0), bytes32(0), new bytes(16 * 4)
        );
        vm.store(address(chain), bytes32(uint256(0)), sha256(abi.encodePacked("tacit-v2-state", s)));
        chain.freeze(s, 0);
        for (uint256 i; i < 4; ++i) {
            vm.expectRevert(TacitBlocksV2.NotPending.selector);
            chain.refundForced(i);
        }
        chain.refundForced(4);
        assertEq(chain.owed(ETH, bob), f4);
        uint256 had = bob.balance;
        chain.withdraw(ETH, bob);
        assertEq(bob.balance - had, f4);
        uint256 hadAlice = alice.balance;
        chain.reclaim(ETH, 1e6, 1e6, body, alice);
        assertEq(alice.balance - hadAlice, 1e6 * UNIT, "the pending deposit goes back at once");
        assertEq(chain.forcedEscrow() * UNIT, f2, "what the skipped entry escrowed stays, counted");
        assertEq(address(chain).balance, f2, "and everything else went where it was owed");
    }

    /// One block takes entries posted at base fees from nothing up to the cap, one of them with an escrow more than asked, and every escrow
    /// is paid once, to the named payee, whatever the entries were.
    function test_aBlockThatTakesEntriesOfEveryPriceIsPaidTheirSum() public {
        uint256 total;
        uint256[6] memory fees = [uint256(0), 0.3 gwei, 1 gwei, 2 gwei, 2.3 gwei, 40 gwei];
        for (uint256 i; i < 6; ++i) {
            total += _force(i % 2 == 0 ? alice : bob, fees[i], i == 3 ? 7e10 : 0, _junk(i));
        }
        _ethBooks("six entries");
        vm.warp(T0 + 11 minutes);
        Blk memory b = _still();
        chain.land(_takingTo(b, 6, 0, dave, T0 + 11 minutes), _proofs(), _lists(b));
        assertEq(dave.balance, total);
        assertEq(chain.forcedEscrow(), 0);
        _ethBooks("taken");
        assertEq(address(chain).balance, 0);
    }
}

/// What a landing does with an exit to a contract wallet: it is paid in the landing when the wallet takes it in the gas a push gives
/// (PUSH_GAS and the 2,300 a value call adds), and credited, for `withdraw`, when it needs more.
contract TacitBlocksV2PayoutGasTest is EthBooks {
    function setUp() public override {
        super.setUp();
        _seed();
    }

    function _exitTo(address to) internal {
        Blk memory b = _still();
        b.exits = _exit(ETH, 1e6, to);
        (b.pool[0], b.shares[0]) = (b.pool[0] - 1e6, b.shares[0] - 1e6);
        _land(b);
    }

    function _pushed(address wallet) internal returns (bool) {
        _exitTo(wallet);
        bool credited = chain.owed(ETH, wallet) != 0;
        assertEq(wallet.balance != 0, !credited, "paid or credited, never both or neither");
        _ethBooks("after an exit to a wallet");
        return !credited;
    }

    /// A Safe-shaped wallet (proxy, delegatecall, a logged event) fits inside the push.
    function test_anExitToASafeShapedWalletIsPaidInTheLanding() public {
        SafeProxyLike wallet = new SafeProxyLike(address(new SafeSingletonLike()));
        assertTrue(_pushed(address(wallet)));
        assertEq(address(wallet).balance, 1e6 * UNIT);
    }

    /// A wallet that writes a fresh storage slot as it receives needs about 22k gas: it is credited, and its owner pulls it with `withdraw`.
    function test_anExitToAWalletThatWritesStorageIsCreditedAndPulled() public {
        CountingWallet wallet = new CountingWallet();
        assertFalse(_pushed(address(wallet)));
        assertEq(chain.owed(ETH, address(wallet)), 1e6 * UNIT);
        chain.withdraw(ETH, address(wallet));
        assertEq(address(wallet).balance, 1e6 * UNIT, "withdraw sends it with all its gas, and a wallet that needs more is still paid");
        assertEq(chain.owed(ETH, address(wallet)), 0);
        _ethBooks("after the pull");
    }

    /// The most work a wallet may do as it receives and still be paid in the landing, found by search on the chain itself: past about
    /// 12k gas (PUSH_GAS plus the stipend a value call adds) it is credited.
    function test_theWorkAWalletMayDoWhileItIsPaidInTheLanding() public {
        uint256 lo = 0; // pushed
        uint256 hi = 20_000; // credited
        assertTrue(_probe(lo), "no work: paid");
        assertFalse(_probe(hi), "20k of work: credited");
        while (hi - lo > 8) {
            uint256 mid = (lo + hi) / 2;
            if (_probe(mid)) lo = mid;
            else hi = mid;
        }
        console2.log("the most work (gas in its receive, loop overhead included) a wallet may do and be pushed:", lo);
        console2.log("the least that gets it credited:", hi);
        // PUSH_GAS plus the 2,300 stipend is what the receiver is given; work near it fits, work past it does not
        assertGe(lo, 9_000);
        assertLe(hi, uint256(10_000) + 2_300);
    }

    function _probe(uint256 need) internal returns (bool pushed) {
        uint256 snap = vm.snapshotState();
        GasHungryWallet w = new GasHungryWallet(need);
        pushed = _pushed(address(w));
        vm.revertToState(snap);
    }

    /// A wallet that burns everything it is given costs the landing no more than PUSH_GAS and the stipend, not its whole gas.
    function test_aWalletThatBurnsItsGasCostsTheLanderOnlyThePush() public {
        GasHungryWallet w = new GasHungryWallet(type(uint256).max);
        vm.deal(address(0xE0A), 1); // an existing account, so the base pays no new-account charge
        Blk memory b = _still();
        b.exits = _exit(ETH, 1e6, address(w));
        (b.pool[0], b.shares[0]) = (b.pool[0] - 1e6, b.shares[0] - 1e6);
        bytes memory words = _words(b);
        bytes[] memory proofs = _proofs();
        TacitBlocksV2.Lists memory l = _lists(b);
        uint256 g = gasleft();
        chain.land(words, proofs, l);
        uint256 used = g - gasleft();
        assertEq(chain.owed(ETH, address(w)), 1e6 * UNIT);
        // the same exit to a plain account, for the base
        Blk memory c = _still();
        c.exits = _exit(ETH, 1e6, address(0xE0A));
        (c.pool[0], c.shares[0]) = (c.pool[0] - 1e6, c.shares[0] - 1e6);
        words = _words(c);
        l = _lists(c);
        g = gasleft();
        chain.land(words, proofs, l);
        uint256 base = g - gasleft();
        console2.log("land with a gas-burning wallet / with a plain account:", used, base);
        // the push's own gas (PUSH_GAS and the stipend), then the credit's storage writes: tens of thousands, never the block's gas
        assertLt(used - base, 100_000, "a burning receiver cost the lander more than its push and the credit");
    }
}

/// The size the core's code may reach. EIP-170 caps a runtime at 24,576 bytes and `forge test` does not enforce it, so a change that
/// passes every other test can make the deployment impossible. The core's size is pinned exactly (a change to it is a decision made with
/// the code pin, the TAC pair's inputs and the FV fixtures in view, not an accident), and the room that is left is said in the failure.
contract TacitBlocksV2SizeTest is TacitBlocksV2Base {
    uint256 constant EIP170_RUNTIME = 24_576;
    uint256 constant EIP3860_INITCODE = 49_152;
    /// The runtime of `TacitBlocksV2` as built with the settings of foundry.toml (solc 0.8.39, via_ir, optimizer_runs 200). Set from the
    /// first build that passes `test_theCoreStaysWithinEip170`.
    uint256 constant CORE_RUNTIME = 24323;

    function test_theCoreStaysWithinEip170() public view {
        uint256 size = address(chain).code.length;
        assertLe(
            size,
            EIP170_RUNTIME,
            string.concat(
                "TacitBlocksV2's runtime is ", vm.toString(size), " bytes, ", vm.toString(size > EIP170_RUNTIME ? size - EIP170_RUNTIME : 0), " over EIP-170's 24,576: cut code; the optimizer settings may not change (the mined TAC salt hashes SwitchedTac's creation code)"
            )
        );
    }

    function test_theCoreSizeIsTheOnePinned() public view {
        uint256 size = address(chain).code.length;
        assertEq(
            size,
            CORE_RUNTIME,
            string.concat(
                "TacitBlocksV2's runtime is now ", vm.toString(size), " bytes (", vm.toString(size < EIP170_RUNTIME ? EIP170_RUNTIME - size : 0), " under EIP-170's limit): a change to the core moved it; set CORE_RUNTIME here with the code pin in programs/pins.json"
            )
        );
    }

    function test_theCoreAndItsConstructorFitTheInitcodeLimit() public view {
        uint256 size = type(TacitBlocksV2).creationCode.length + 15 * 32 + 4 * 32 + 64;
        assertLe(size, EIP3860_INITCODE, "TacitBlocksV2's creation code and its arguments pass EIP-3860's initcode limit of 49,152 bytes");
    }
}
