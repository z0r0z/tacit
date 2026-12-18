// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../../src/TacitBlocksV2.sol";
import {FVVerifier, FVTurns, FVToken, FVHasher, FVSP1, FVSP1Gateway} from "../adversarial/FVMocks.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../../src/SP1BlockVerifier.sol";
import {HalmosAddrs} from "./HalmosAddrs.sol";
import {TacitBlocksV2Fixture} from "./TacitBlocksV2Fixture.sol";

/// Symbolic checks of TacitBlocksV2's function-level properties with Halmos. The chain is etched from a concrete deployment
/// (TacitBlocksV2Fixture.sol, written by gen_fixture.py), so setUp runs no constructor; the pre-state each check needs is written
/// into storage symbolically, constrained only by the property's hypothesis (for C1: the chain is solvent before the call).
/// Storage slots are the contract's layout (`forge inspect TacitBlocksV2 storageLayout`), checked in `check_layout`: every slot a
/// check writes is read back through its public getter there, so a moved slot fails that check instead of silently aliasing.
contract TacitBlocksV2HalmosC is Test, HalmosAddrs, TacitBlocksV2Fixture {
    uint256 constant UNIT = 1e10;
    uint256 constant S_PENDING = 5;
    uint256 constant S_OWED = 8;
    uint256 constant S_TOTAL_OWED = 9;
    uint256 constant S_EXODUS_TAKEN = 10;
    uint256 constant S_PENDING_IN = 11;
    // `inChain` is no longer a slot: it is the pool in `poolWords[(asset - 1) / 2]` less `exodusTaken`.
    uint256 constant S_POOL_WORDS = 14;
    // lastTime (u64), capsFrom (u40), lastSkipped (u64), skipRun (u8), then forcedEscrow (u64) at byte 22.
    uint256 constant S_BOOKS = 3;
    uint256 constant FORCED_ESCROW_SHIFT = 22 * 8;
    bytes32 constant ETH = bytes32(uint256(1));
    bytes32 constant TAC_ASSET = bytes32(uint256(2));
    bytes32 constant DAI_ASSET = bytes32(uint256(3));
    // height (u64), lastLanded (byte 8), queued (byte 16), queueDone (byte 24); then the clock word, S_BOOKS, whose lastSkipped is at
    // byte 13 and skipRun at byte 21; forcedAt by queue index; disabled, dropping, dropAt, successor and frozen (byte 30); runFrom.
    uint256 constant S_QUEUE = 2;
    uint256 constant S_FORCED_AT = 7;
    uint256 constant S_FLAGS = 15;
    uint256 constant S_RUN_FROM = 27;
    uint256 constant S_EXODUS_HELD = 21;
    // restated from the contract's internal constants (`test_constants_match_the_contract` in the adversarial suite compares the same
    // numbers with the contract's own; a wrong one here also fails the freeze checks below)
    uint256 constant EXODUS_AFTER = 30 days;
    uint256 constant STUCK_AFTER = 8 days;
    uint256 constant FEE_MASK = 0x7fffffff;
    uint256 constant LAG_SHIFT = 71;
    uint256 constant LAG_MASK = 0x1ffffff;
    uint256 constant SERVICE_TIME = 450;
    uint256 constant MAX_LAG = 335 days;
    uint256 constant STATE_POOLS = 2200;

    TacitBlocksV2 chain;

    function setUp() public {
        vm.warp(T0);
        vm.etch(V0, type(FVVerifier).runtimeCode);
        vm.etch(V1, type(FVVerifier).runtimeCode);
        vm.etch(TURNS, type(FVTurns).runtimeCode);
        vm.etch(TAC, type(FVToken).runtimeCode);
        vm.etch(DAI, type(FVToken).runtimeCode);
        vm.etch(WST, type(FVToken).runtimeCode);
        vm.etch(HASHER, type(FVHasher).runtimeCode);
        vm.etch(CHAIN, _chainCode());
        _chainStorage(vm);
        chain = TacitBlocksV2(payable(CHAIN));
        FVVerifier(V0).set(true, false, 0);
        FVVerifier(V1).set(true, false, 0);
    }

    function _map(uint256 slot, bytes32 key) internal pure returns (bytes32) {
        return keccak256(abi.encode(key, slot));
    }

    function _map2(uint256 slot, bytes32 k1, address k2) internal pure returns (bytes32) {
        return keccak256(abi.encode(k2, keccak256(abi.encode(k1, slot))));
    }

    /// Makes `chain.inChain(asset)` equal `units` (a u64): the pool of the asset is a u64 in `poolWords[(asset - 1) / 2]`, at bits
    /// 192..255 for an even `asset - 1` and bits 64..127 for an odd one (shares sit 64 bits below); `exodusTaken` is zero.
    function _setInChain(bytes32 asset, uint256 units) internal {
        uint256 a = uint256(asset) - 1;
        bytes32 slot = keccak256(abi.encode(a / 2, S_POOL_WORDS));
        uint256 shift = a % 2 == 0 ? 192 : 64;
        uint256 word = uint256(vm.load(CHAIN, slot));
        word = (word & ~(uint256(type(uint64).max) << shift)) | (units << shift);
        vm.store(CHAIN, slot, bytes32(word));
        vm.store(CHAIN, _map(S_EXODUS_TAKEN, asset), bytes32(0));
        assertEq(chain.inChain(asset), units, "inChain seeded through the pool word");
    }

    /// Makes `chain.forcedEscrow()` equal `escrow` (a u64, value units), leaving the packed fields beside it as they are.
    function _setForcedEscrow(uint256 escrow) internal {
        bytes32 slot = bytes32(S_BOOKS);
        uint256 word = uint256(vm.load(CHAIN, slot));
        word = (word & ~(uint256(type(uint64).max) << FORCED_ESCROW_SHIFT)) | (escrow << FORCED_ESCROW_SHIFT);
        vm.store(CHAIN, slot, bytes32(word));
        assertEq(uint256(chain.forcedEscrow()), escrow, "forcedEscrow seeded");
    }

    /// Writes `v` over `size` bytes at byte `at` of storage word `slot`, the rest of the word as it was (`v` fits `size` bytes).
    function _setField(uint256 slot, uint256 at, uint256 size, uint256 v) internal {
        uint256 shift = at * 8;
        uint256 mask = ((uint256(1) << (size * 8)) - 1) << shift;
        uint256 w = uint256(vm.load(CHAIN, bytes32(slot)));
        vm.store(CHAIN, bytes32(slot), bytes32((w & ~mask) | (v << shift)));
    }

    /// lastLanded, queued and queueDone.
    function _setQueue(uint64 landed, uint64 queued, uint64 done) internal {
        _setField(S_QUEUE, 8, 8, landed);
        _setField(S_QUEUE, 16, 8, queued);
        _setField(S_QUEUE, 24, 8, done);
    }

    /// lastSkipped, skipRun and runFrom: the pass-over run the freeze reads.
    function _setRun(uint64 skipped, uint8 run, uint64 from) internal {
        _setField(S_BOOKS, 13, 8, skipped);
        _setField(S_BOOKS, 21, 1, run);
        _setField(S_RUN_FROM, 0, 8, from);
    }

    function _setFrozen(bool f) internal {
        _setField(S_FLAGS, 30, 1, f ? 1 : 0);
    }

    function _entrySlot(uint256 i) internal pure returns (bytes32) {
        return keccak256(abi.encode(i, S_FORCED_AT));
    }

    /// Queue entry `i`'s packed word: time (40 bits), escrow units (31), lag (25), poster (160).
    function _setEntry(uint256 i, uint256 posted, uint256 fee, uint256 lag, address by) internal {
        vm.store(CHAIN, _entrySlot(i), bytes32(posted | (fee << 40) | (lag << LAG_SHIFT) | (uint256(uint160(by)) << 96)));
    }

    /// The last state's bytes with ETH's pool at `ethPool` and everything else zero (State::to_bytes, 2264 bytes), and the chain's
    /// `state` set to the digest that `freeze` checks them against.
    function _stateBytes(uint64 ethPool) internal pure returns (bytes memory) {
        return abi.encodePacked(new bytes(STATE_POOLS), ethPool, uint64(0), new bytes(48));
    }

    function _setState(bytes memory s) internal {
        vm.store(CHAIN, bytes32(0), sha256(abi.encodePacked("tacit-v2-state", s)));
    }

    function _dead(address to) internal view returns (bool) {
        return to == CHAIN || to == TAC || to == DAI || to == WST || to == chain.SWITCHED_TAC();
    }

    function _usable(address to) internal view returns (bool) {
        // an address that is not a dead end, a mock, a precompile or the test itself
        return !_dead(to) && uint160(to) > 0x100 && to != V0 && to != V1 && to != TURNS && to != HASHER && to != address(this)
            && to != address(vm) && to.code.length == 0;
    }

    /// The fixture's storage layout matches the slots these checks write.
    function check_layout() public {
        assertEq(chain.state(), vm.load(CHAIN, bytes32(0)));
        assertEq(chain.noteRoot(), vm.load(CHAIN, bytes32(uint256(1))));
        assertEq(chain.tacToken(), TAC);
        assertEq(uint256(vm.load(CHAIN, bytes32(uint256(16)))), uint256(uint160(TAC)));
        assertEq(chain.caps(), vm.load(CHAIN, bytes32(uint256(17))));
        // Every slot the checks write reads back through its getter (a moved slot, as `inChain` did, fails here).
        vm.store(CHAIN, _map(S_TOTAL_OWED, ETH), bytes32(uint256(7)));
        assertEq(chain.totalOwed(ETH), 7, "S_TOTAL_OWED");
        vm.store(CHAIN, _map(S_PENDING_IN, ETH), bytes32(uint256(8)));
        assertEq(chain.pendingIn(ETH), 8, "S_PENDING_IN");
        vm.store(CHAIN, _map(S_EXODUS_TAKEN, ETH), bytes32(uint256(9)));
        assertEq(chain.exodusTaken(ETH), 9, "S_EXODUS_TAKEN");
        vm.store(CHAIN, _map2(S_OWED, ETH, address(0xABCD)), bytes32(uint256(10)));
        assertEq(chain.owed(ETH, address(0xABCD)), 10, "S_OWED");
        for (uint256 a = 1; a <= 4; ++a) _setInChain(bytes32(a), 1000 + a);
        for (uint256 a = 1; a <= 4; ++a) assertEq(chain.inChain(bytes32(a)), 1000 + a, "the four pools stay apart");
        _setForcedEscrow(11);
        assertEq(chain.height(), uint64(0), "forcedEscrow write leaves the packed height alone");
        // the queue word, a forced entry's packed word and the flags word
        _setQueue(11, 13, 12);
        assertEq(chain.lastLanded(), 11, "lastLanded");
        assertEq(chain.queued(), 13, "queued");
        assertEq(chain.queueDone(), 12, "queueDone");
        assertEq(chain.height(), uint64(0), "the queue write leaves the packed height alone");
        _setEntry(5, 0x0123456789, 0x1234567, 0x987654, address(0xABCD));
        assertEq(chain.queuedAt(5), 0x0123456789, "forcedAt: time");
        assertEq(chain.forcedFee(5), 0x1234567, "forcedAt: escrow units");
        assertEq(chain.forcedBy(5), address(0xABCD), "forcedAt: poster");
        assertFalse(chain.frozen());
        _setFrozen(true);
        assertTrue(chain.frozen(), "frozen");
        _setFrozen(false);
        assertFalse(chain.frozen(), "unfrozen");
        // lastSkipped through openUntil, skipRun through skipWait (it reads skipRun while the first entry still waits)
        _setQueue(11, 1, 0);
        _setEntry(0, T0, 0, 0, address(0));
        _setRun(uint64(T0), 2, 7);
        assertEq(chain.openUntil(), T0 + 1 days, "lastSkipped");
        assertEq(chain.skipWait(), chain.SKIP_AFTER() << 2, "skipRun");
        assertEq(chain.lastLanded(), 11, "the run write leaves the queue word alone");
        assertEq(uint256(vm.load(CHAIN, bytes32(S_RUN_FROM))), 7, "runFrom is its own slot");
    }

    /// `runFrom` is internal, so its slot is read back through the freeze: with a pass-over run on, only the run clause can open it
    /// here (the entry is a day past EXODUS_AFTER, its lag is the largest and the last block landed now), and that clause needs
    /// queueDone to have reached runFrom. (It runs the freeze, which hashes the state: see the notes on SHA-256 in fv/RESULTS.md.)
    function check_layout_of_the_pass_over_run() public {
        _setQueue(uint64(T0), 1, 0);
        _setEntry(0, T0 - 31 days, 0, LAG_MASK, address(0));
        bytes memory s0 = _stateBytes(0);
        _setState(s0);
        _setRun(uint64(T0 - 1 days), 1, 1);
        try chain.freeze(s0, 0) {
            assert(false);
        } catch {}
        _setRun(uint64(T0 - 1 days), 1, 0);
        chain.freeze(s0, 0);
        assertTrue(chain.frozen(), "runFrom");
    }

    /// Solvency before a call, for `asset`, with the books written symbolically: (inChain + pendingIn + forcedEscrow, the last for ETH
    /// only) x UNIT + totalOwed is at most the balance, and `owed[asset][to]` at most totalOwed.
    function _solventBooks(
        bytes32 asset,
        address to,
        uint256 inChain,
        uint256 pendingIn,
        uint256 totalOwed,
        uint256 owedTo,
        uint256 bal,
        uint256 escrow
    ) internal {
        vm.assume(inChain <= type(uint64).max && pendingIn <= type(uint64).max && totalOwed <= type(uint128).max && bal <= type(uint128).max);
        vm.assume(escrow <= type(uint64).max);
        vm.assume(owedTo <= totalOwed);
        // forced entries escrow ETH only, held beside the books below: (inChain + pendingIn + forcedEscrow) x UNIT + totalOwed <= balance
        uint256 forced = asset == ETH ? escrow : 0;
        vm.assume((inChain + pendingIn + forced) * UNIT + totalOwed <= bal);
        _setInChain(asset, inChain);
        _setForcedEscrow(forced);
        vm.store(CHAIN, _map(S_PENDING_IN, asset), bytes32(pendingIn));
        vm.store(CHAIN, _map(S_TOTAL_OWED, asset), bytes32(totalOwed));
        vm.store(CHAIN, _map2(S_OWED, asset, to), bytes32(owedTo));
        if (asset == ETH) vm.deal(CHAIN, bal);
        else FVToken(DAI).mint(CHAIN, bal);
    }

    function _solvent(bytes32 asset) internal view returns (bool) {
        uint256 bal = asset == ETH ? CHAIN.balance : FVToken(DAI).balanceOf(CHAIN);
        uint256 forced = asset == ETH ? chain.forcedEscrow() : 0;
        return (chain.inChain(asset) + chain.pendingIn(asset) + forced) * UNIT + chain.totalOwed(asset) <= bal;
    }

    // ── C7 and C1 over withdraw ──

    /// C7: withdraw pays `to` exactly what it is owed, once (a second call pays nothing), for ETH and for a token.
    function check_withdraw_pays_exactly_once(bool eth, address to, address caller, uint256 inChain, uint256 pendingIn, uint256 totalOwed, uint256 owedTo, uint256 bal, uint256 escrow)
        public
    {
        bytes32 asset = eth ? ETH : DAI_ASSET;
        vm.assume(_usable(to));
        _solventBooks(asset, to, inChain, pendingIn, totalOwed, owedTo, bal, escrow);
        uint256 before = eth ? to.balance : FVToken(DAI).balanceOf(to);
        vm.prank(caller);
        chain.withdraw(asset, to);
        uint256 afterOne = eth ? to.balance : FVToken(DAI).balanceOf(to);
        assertEq(afterOne - before, owedTo, "paid what was owed");
        assertEq(chain.owed(asset, to), 0, "owes nothing after");
        chain.withdraw(asset, to);
        assertEq(eth ? to.balance : FVToken(DAI).balanceOf(to), afterOne, "a second withdraw pays nothing");
    }

    /// C1 over withdraw: from any solvent books, a withdraw leaves them solvent (the inductive step for this function).
    function check_withdraw_keeps_solvency(bool eth, address to, uint256 inChain, uint256 pendingIn, uint256 totalOwed, uint256 owedTo, uint256 bal, uint256 escrow) public {
        bytes32 asset = eth ? ETH : DAI_ASSET;
        vm.assume(_usable(to));
        _solventBooks(asset, to, inChain, pendingIn, totalOwed, owedTo, bal, escrow);
        chain.withdraw(asset, to);
        assertTrue(_solvent(asset), "solvent after withdraw");
    }

    /// C12: no withdraw reaches a dead end (the chain or a token it holds), whatever it is owed.
    function check_withdraw_never_to_a_dead_end(bool eth, uint8 which, uint256 owedTo) public {
        bytes32 asset = eth ? ETH : DAI_ASSET;
        uint256 k = which % 5;
        address to = k == 0 ? CHAIN : k == 1 ? TAC : k == 2 ? DAI : k == 3 ? WST : chain.SWITCHED_TAC();
        _solventBooks(asset, to, 0, 0, owedTo, owedTo, owedTo, 0);
        try chain.withdraw(asset, to) {
            assert(false);
        } catch {}
    }

    // ── C6 and C1 over deposit and reclaim ──

    /// C6 and C1: an ETH deposit with any terms and refund address, then a reclaim at any later time by anyone. The deposit keeps
    /// the books solvent; a reclaim succeeds only once RECLAIM_AFTER has passed or the deposit is stale or past the caps, pays the
    /// refund address exactly the deposit, keeps solvency, and a second reclaim fails.
    function check_reclaim_waits(uint256 shares, uint256 amount, bytes32 body, address refund, address depositor, address caller, uint256 dt) public {
        vm.assume(_usable(refund) && _usable(depositor) && depositor != refund);
        vm.assume(amount > 0 && amount <= 5e9 && shares > 0 && shares <= type(uint64).max);
        vm.assume(dt <= 365 days);
        body = body & ~bytes32(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000);
        vm.deal(depositor, amount * UNIT);
        vm.prank(depositor);
        chain.deposit{value: amount * UNIT}(ETH, shares, amount, body, refund);
        assertTrue(_solvent(ETH), "solvent after deposit");
        assertEq(chain.pendingIn(ETH), amount, "pending");
        vm.warp(T0 + dt);
        uint256 before = refund.balance;
        vm.prank(caller);
        chain.reclaim(ETH, shares, amount, body, refund);
        // reached only when the reclaim went through
        assertTrue(dt >= 7 days || chain.stale(ETH, shares, amount) || amount > 5e9, "reclaimed early");
        assertEq(refund.balance - before, amount * UNIT, "paid the deposit back to its refund address");
        assertTrue(_solvent(ETH), "solvent after reclaim");
        try chain.reclaim(ETH, shares, amount, body, refund) {
            assert(false);
        } catch (bytes memory err) {
            assertEq(bytes4(err), TacitBlocksV2.NotPending.selector, "a second reclaim: refused for another reason");
        }
    }

    /// C1 over deposit, from any solvent books (ETH and DAI).
    function check_deposit_keeps_solvency(bool eth, uint256 shares, uint256 amount, bytes32 body, address refund, uint256 inChain, uint256 pendingIn, uint256 totalOwed, uint256 bal, uint256 escrow)
        public
    {
        bytes32 asset = eth ? ETH : DAI_ASSET;
        vm.assume(_usable(refund));
        _solventBooks(asset, refund, inChain, pendingIn, totalOwed, 0, bal, escrow);
        address depositor = address(0xD0D0);
        vm.assume(amount <= type(uint64).max);
        if (eth) vm.deal(depositor, amount * UNIT);
        else {
            FVToken(DAI).mint(depositor, amount * UNIT);
            vm.prank(depositor);
            FVToken(DAI).approve(CHAIN, amount * UNIT);
        }
        vm.prank(depositor);
        chain.deposit{value: eth ? amount * UNIT : 0}(asset, shares, amount, body, refund);
        assertTrue(_solvent(asset), "solvent after deposit");
    }

    // ── C4: governance ──

    /// A refusal by `err` is the governance refusal and no other: a call that failed for another reason would not show that the
    /// access check is there (in this fixture `switchTac` and `retire` fail further on without it).
    function _refusedAsNotGovernance(bytes memory err) internal pure {
        assertEq(bytes4(err), TacitBlocksV2.NotGovernance.selector, "refused for another reason");
    }

    /// C4: no address but GOVERNANCE may call a governance function: each is refused `NotGovernance`.
    function check_governance_only(address caller, uint8 which, uint8 i, address next, uint256[4] calldata caps) public {
        vm.assume(caller != GOV);
        uint256 w = which % 5;
        vm.prank(caller);
        if (w == 0) {
            try chain.scheduleDrop(i) {
                assert(false);
            } catch (bytes memory err) {
                _refusedAsNotGovernance(err);
            }
        } else if (w == 1) {
            try chain.cancelDrop() {
                assert(false);
            } catch (bytes memory err) {
                _refusedAsNotGovernance(err);
            }
        } else if (w == 2) {
            try chain.retire(next) {
                assert(false);
            } catch (bytes memory err) {
                _refusedAsNotGovernance(err);
            }
        } else if (w == 3) {
            try chain.switchTac() {
                assert(false);
            } catch (bytes memory err) {
                _refusedAsNotGovernance(err);
            }
        } else {
            try chain.setCaps(caps) {
                assert(false);
            } catch (bytes memory err) {
                _refusedAsNotGovernance(err);
            }
        }
    }

    /// C4: the governance calls that touch no token (scheduleDrop, cancelDrop, setCaps, retire) leave every balance and book as
    /// they were, from any books.
    function check_governance_moves_nothing(uint8 which, uint8 i, uint256[4] calldata caps, uint256 inChain, uint256 pendingIn, uint256 totalOwed, uint256 bal, uint256 escrow)
        public
    {
        _solventBooks(ETH, address(0xD0D0), inChain, pendingIn, totalOwed, 0, bal, escrow);
        bytes32 state = chain.state();
        uint256 w = which % 4;
        vm.startPrank(GOV);
        if (w == 0) chain.scheduleDrop(i);
        else if (w == 1) chain.cancelDrop();
        else if (w == 2) chain.setCaps(caps);
        else chain.retire(V0);
        vm.stopPrank();
        assertEq(CHAIN.balance, bal);
        assertEq(chain.inChain(ETH), inChain);
        assertEq(chain.pendingIn(ETH), pendingIn);
        assertEq(chain.totalOwed(ETH), totalOwed);
        assertEq(chain.forcedEscrow(), escrow);
        assertEq(chain.state(), state);
        assertTrue(chain.disabled() == 0, "no governance call disables at once");
    }

    // ── C3: a landing needs every verifier ──

    /// C3: with verifier `which` refusing, no landing goes through, whatever the public values, proofs and caller.
    function check_land_needs_every_verifier(bool which, bytes32[18] memory w, address caller) public {
        (which ? FVVerifier(V1) : FVVerifier(V0)).set(false, false, 0);
        TacitBlocksV2.Lists memory l;
        vm.prank(caller);
        try chain.land(abi.encode(w), new bytes[](2), l) {
            assert(false);
        } catch {}
    }

    // ── C11: the SP1 leg ──

    /// C11: for any pinned key, the key the verifier accepts, public values and proof (Halmos tries lengths 0, 65 and 1024), the SP1 leg returns
    /// true only if the verifier accepted under the pinned key for exactly these values and this proof, and it never reverts.
    function check_sp1_leg_only_under_its_key(bytes32 pinned, bytes32 k, bytes32 p, bytes32 q, bytes calldata pv, bytes calldata proof) public {
        vm.assume(pinned != 0);
        FVSP1 sp1 = new FVSP1();
        sp1.set(k, p, q);
        SP1BlockVerifier leg = new SP1BlockVerifier(ISP1Verifier(address(sp1)), pinned);
        try leg.verify(pv, proof) returns (bool ok) {
            if (ok) {
                assertEq(k, pinned, "accepted under another key");
                assertEq(p, keccak256(pv), "accepted for other values");
                assertEq(q, keccak256(proof), "accepted another proof");
            }
        } catch {
            assert(false);
        }
    }

    /// C11: no SP1 leg over a gateway (no VERIFIER_HASH) or with a zero program key: refused `NotAVersionsVerifier` and `BadProgram`, and
    /// by no other error (without its refusal a gateway's empty answer would still fail the leg's constructor, on the decoding).
    function check_sp1_leg_refuses_gateway(bytes32 pinned) public {
        vm.assume(pinned != 0);
        address g = address(new FVSP1Gateway());
        try new SP1BlockVerifier(ISP1Verifier(g), pinned) {
            assert(false);
        } catch (bytes memory err) {
            assertEq(bytes4(err), SP1BlockVerifier.NotAVersionsVerifier.selector, "gateway: refused for another reason");
        }
        address v = address(new FVSP1());
        try new SP1BlockVerifier(ISP1Verifier(v), bytes32(0)) {
            assert(false);
        } catch (bytes memory err) {
            assertEq(bytes4(err), SP1BlockVerifier.BadProgram.selector, "zero key: refused for another reason");
        }
    }

    // ── C13: the freeze's deadline (`freeze(s, i)`, `_exodusDue`) ──
    // The state bytes are concrete (a state `freeze` accepts, all zero but ETH's pool), so that the SHA-256 call is concrete; what the
    // checks leave symbolic is the queue, the clock and the entry named.

    /// The freeze rule as its comment states it, from the public views and the entry's packed word: the entry named, or the oldest one
    /// no block has reached when `i` is behind it, was posted and has waited FORCE_DELAY + EXODUS_AFTER, and then also its lag, or the
    /// chain has landed nothing for STUCK_AFTER, or a pass-over run is on (only for entries queued after it began and within it).
    function _due(uint256 i, uint256 skipped, uint256 run, uint256 from) internal view returns (bool) {
        uint256 done = chain.queueDone();
        if (i < done) i = done;
        if (i >= chain.queued()) return false;
        uint256 v = uint256(vm.load(CHAIN, _entrySlot(i)));
        uint256 late = uint40(v) + chain.FORCE_DELAY();
        if (block.timestamp < late + EXODUS_AFTER) return false;
        return block.timestamp >= late + EXODUS_AFTER + ((v >> LAG_SHIFT) & LAG_MASK)
            || block.timestamp >= uint256(chain.lastLanded()) + STUCK_AFTER
            || (run != 0 && done >= from && late < skipped + EXODUS_AFTER);
    }

    /// C13: `freeze(s, i)` goes through exactly when the rule says: for any queue (queueDone at most queued), any entry named, the
    /// entry's time and lag, the last landing, the pass-over run and the time.
    function check_freeze_only_when_due(
        uint256 i,
        uint64 done,
        uint64 queued,
        uint64 landed,
        uint64 skipped,
        uint8 run,
        uint64 from,
        uint40 posted,
        uint256 lag,
        uint64 t
    ) public {
        vm.assume(done <= queued && lag <= LAG_MASK);
        _setQueue(landed, queued, done);
        _setRun(skipped, run, from);
        uint256 j = i < done ? done : i;
        if (j < queued) _setEntry(j, posted, 0, lag, address(0));
        bytes memory s0 = _stateBytes(0);
        _setState(s0);
        vm.warp(t);
        bool due = _due(i, skipped, run, from);
        try chain.freeze(s0, i) {
            assertTrue(due, "froze when the rule does not allow it");
        } catch {
            assertFalse(due, "refused when the rule allows it");
        }
    }

    /// C13, the safety half stated on its own: no freeze while nothing is queued, and none before the oldest entry no block has reached
    /// has waited FORCE_DELAY + EXODUS_AFTER, whichever entry is named (entries are posted in time order, so one named behind the
    /// oldest was posted no earlier, and one named before it reads as the oldest). Neither the lag, the last landing nor a pass-over
    /// run can bring it forward.
    function check_freeze_waits_for_the_oldest_entry(
        uint256 i,
        uint64 done,
        uint64 queued,
        uint64 landed,
        uint64 skipped,
        uint8 run,
        uint64 from,
        uint40 oldest,
        uint40 named,
        uint256 lag0,
        uint256 lag1,
        uint64 t
    ) public {
        vm.assume(done <= queued && lag0 <= LAG_MASK && lag1 <= LAG_MASK);
        _setQueue(landed, queued, done);
        _setRun(skipped, run, from);
        if (done < queued) _setEntry(done, oldest, 0, lag0, address(0));
        if (i > done && i < queued) {
            vm.assume(named >= oldest);
            _setEntry(i, named, 0, lag1, address(0));
        }
        vm.assume(done == queued || t < uint256(oldest) + chain.FORCE_DELAY() + EXODUS_AFTER);
        bytes memory s0 = _stateBytes(0);
        _setState(s0);
        vm.warp(t);
        try chain.freeze(s0, i) {
            assert(false);
        } catch {}
    }

    /// C13: what the freeze sets aside for ETH's exits is the lesser of the pool's worth and what the chain holds beyond its pending
    /// deposits, its credits and the forced entries' escrow, and it records the pool the state names beyond the chain's own count.
    function check_freeze_sets_aside_what_the_chain_holds(uint256 bal, uint256 pendingIn, uint256 owedTotal, uint256 escrow, uint64 pool) public {
        vm.assume(bal <= type(uint128).max && pendingIn <= type(uint64).max && owedTotal <= type(uint128).max && escrow <= type(uint64).max);
        // an entry queued 40 days ago and no block since for 9: the chain may freeze
        _setQueue(uint64(T0 - 9 days), 1, 0);
        _setEntry(0, T0 - 40 days, 0, 0, address(0));
        vm.store(CHAIN, _map(S_PENDING_IN, ETH), bytes32(pendingIn));
        vm.store(CHAIN, _map(S_TOTAL_OWED, ETH), bytes32(owedTotal));
        _setForcedEscrow(escrow);
        vm.deal(CHAIN, bal);
        bytes memory s0 = _stateBytes(pool);
        _setState(s0);
        chain.freeze(s0, 0);
        uint256 kept = pendingIn * UNIT + owedTotal + escrow * UNIT;
        uint256 held = bal > kept ? bal - kept : 0;
        uint256 worth = uint256(pool) * UNIT;
        assertEq(uint256(vm.load(CHAIN, _map(S_EXODUS_HELD, ETH))), held < worth ? held : worth, "set aside");
        assertEq(chain.exodusTaken(ETH), pool, "the pool beyond the chain's own count is already taken");
        assertEq(chain.inChain(ETH), 0, "nothing left in the chain's count");
    }

    // ── C1: the forced entries' escrow ──

    /// C1: after the freeze `refundForced(i)` credits the entry's escrow to the address that posted it, once, and the books stay solvent
    /// (the escrow moves from the forced-entry book to the credits). Any caller, any entry no block has taken, any books.
    function check_refund_forced_credits_once(
        uint256 i,
        uint64 done,
        uint64 queued,
        uint256 fee,
        address poster,
        address caller,
        uint40 posted,
        uint256 lag,
        uint256 inChain,
        uint256 pendingIn,
        uint256 totalOwed,
        uint256 owedTo,
        uint256 bal,
        uint256 escrow
    ) public {
        vm.assume(done <= i && i < queued && fee >= 1 && fee <= FEE_MASK && lag <= LAG_MASK && escrow >= fee);
        _solventBooks(ETH, poster, inChain, pendingIn, totalOwed, owedTo, bal, escrow);
        _setQueue(uint64(T0), queued, done);
        _setEntry(i, posted, fee, lag, poster);
        _setFrozen(true);
        vm.prank(caller);
        chain.refundForced(i);
        assertEq(chain.owed(ETH, poster), owedTo + fee * UNIT, "credited to the poster");
        assertEq(chain.totalOwed(ETH), totalOwed + fee * UNIT, "and booked");
        assertEq(uint256(chain.forcedEscrow()), escrow - fee, "out of the escrow book");
        assertEq(chain.forcedFee(i), 0, "the entry's escrow is spent");
        assertEq(chain.forcedBy(i), poster, "the entry keeps its poster");
        assertTrue(_solvent(ETH), "solvent after the refund");
        vm.prank(caller);
        try chain.refundForced(i) {
            assert(false);
        } catch {}
    }

    /// C1: `refundForced(i)` refuses before the freeze, for an entry a block has reached (index below queueDone) or none has posted
    /// (index at or above queued), and for an entry with no escrow left, whatever the entry's word.
    function check_refund_forced_refusals(uint256 i, uint64 done, uint64 queued, uint256 word, bool isFrozen) public {
        vm.assume(done <= queued);
        _setQueue(uint64(T0), queued, done);
        vm.store(CHAIN, _entrySlot(i), bytes32(word));
        _setForcedEscrow(type(uint64).max);
        _setFrozen(isFrozen);
        vm.assume(!isFrozen || i < done || i >= queued || ((word >> 40) & FEE_MASK) == 0);
        try chain.refundForced(i) {
            assert(false);
        } catch {}
    }

    /// An all-zero forced entry of the least size `force` takes (a header with no anchor, no deposit, no move; MIN_FORCED_LEN bytes at
    /// the deployed value). Made before a prank: it calls the chain.
    function _entry() internal view returns (bytes memory) {
        uint256 n = chain.MIN_FORCED_LEN();
        return new bytes(n > 65 ? n : 65);
    }

    /// C5, C1: `force` takes an escrow exactly when it is at least the day's floor, a whole number of value units and at most FEE_MASK
    /// of them; then it books the escrow beside the entry (units, poster, time), counts it in the escrow book and holds it. A first
    /// entry with a plain payload (zero anchor, no deposit, no exit) and any value from any caller.
    function check_force_escrow_rules(address caller, uint256 value) public {
        vm.assume(caller != address(0) && value <= type(uint128).max);
        vm.deal(caller, value);
        bytes memory payload = _entry();
        uint256 floor = chain.forceFeeNow();
        vm.prank(caller);
        try chain.force{value: value}(payload) {
            assertTrue(value >= floor && value % UNIT == 0 && value / UNIT <= FEE_MASK, "took an escrow it should refuse");
            assertEq(uint256(chain.forcedEscrow()), value / UNIT, "escrow book");
            assertEq(chain.forcedFee(0), value / UNIT, "entry's escrow");
            assertEq(chain.forcedBy(0), caller, "entry's poster");
            assertEq(chain.queuedAt(0), block.timestamp, "entry's time");
            assertEq(chain.queued(), 1, "queued");
            assertEq(CHAIN.balance, value, "held");
        } catch {
            assertTrue(value < floor || value % UNIT != 0 || value / UNIT > FEE_MASK, "refused a good escrow");
        }
    }

    /// C13: the lag `force` stamps on an entry (what the freeze's deadline adds to the entry's wait) is the stated rule, for any queue
    /// depth, any previous entry and any clock: none for the first entry; otherwise what the previous entry's own lag still leaves
    /// (its time + lag + SERVICE_TIME - now, when that is ahead), at most SERVICE_TIME for each entry unread ahead, at most MAX_LAG.
    /// So it always fits the 25 bits just under the poster, and the word carries the time, the escrow and the poster as given.
    function check_force_lag_rule(uint64 done, uint64 queued, uint40 prevPosted, uint256 prevLag, uint40 t, address caller) public {
        vm.assume(done <= queued && queued < type(uint64).max && prevLag <= LAG_MASK && caller != address(0));
        _setQueue(uint64(T0), queued, done);
        if (queued > 0) _setEntry(queued - 1, prevPosted, 0, prevLag, address(0xBEEF));
        vm.warp(t);
        uint256 want;
        if (queued > 0) {
            uint256 due = uint256(prevPosted) + prevLag + SERVICE_TIME;
            if (due > t) {
                want = due - t;
                uint256 ahead = (uint256(queued) - done) * SERVICE_TIME;
                if (want > ahead) want = ahead;
                if (want > MAX_LAG) want = MAX_LAG;
            }
        }
        uint256 fee = chain.forceFeeNow();
        bytes memory payload = _entry();
        vm.deal(caller, fee);
        vm.prank(caller);
        try chain.force{value: fee}(payload) {} catch {
            assert(false);
        }
        uint256 w = uint256(vm.load(CHAIN, _entrySlot(queued)));
        assertEq((w >> LAG_SHIFT) & LAG_MASK, want, "the lag");
        assertEq(address(uint160(w >> 96)), caller, "the poster");
        assertEq(uint40(w), t, "the time");
        assertEq((w >> 40) & FEE_MASK, fee / UNIT, "the escrow");
    }

    // ── C6: a deposit a queued entry names ──

    /// C6: a pending deposit a queued entry names (`forced` above queueDone) is not reclaimed, however late, until a block reaches the
    /// entry; once the chain has frozen it goes back at once.
    function check_reclaim_waits_for_a_queued_entry(uint256 shares, uint256 amount, bytes32 body, address refund, address depositor, uint64 done, uint56 forced, uint256 dt)
        public
    {
        vm.assume(_usable(refund) && _usable(depositor) && depositor != refund);
        vm.assume(amount > 0 && amount <= 5e9 && shares > 0 && shares <= type(uint64).max);
        vm.assume(dt >= 7 days && dt <= 365 days && forced > done);
        body = body & ~bytes32(0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000);
        vm.deal(depositor, amount * UNIT);
        vm.prank(depositor);
        chain.deposit{value: amount * UNIT}(ETH, shares, amount, body, refund);
        bytes32 key = chain.depositKey(ETH, shares, amount, body, refund);
        // the Pending record in one word: refund (20 bytes), madeAt (5), forced (7)
        bytes32 slot = keccak256(abi.encode(key, S_PENDING));
        vm.store(CHAIN, slot, bytes32((uint256(vm.load(CHAIN, slot)) & ((uint256(1) << 200) - 1)) | (uint256(forced) << 200)));
        (address r,, uint56 f) = chain.pending(key);
        assertEq(r, refund, "pending: refund");
        assertEq(f, forced, "pending: forced");
        _setQueue(uint64(T0), forced, done);
        vm.warp(T0 + dt);
        try chain.reclaim(ETH, shares, amount, body, refund) {
            assert(false);
        } catch {}
        _setFrozen(true);
        uint256 before = refund.balance;
        chain.reclaim(ETH, shares, amount, body, refund);
        assertEq(refund.balance - before, amount * UNIT, "frozen: back at once");
    }

    // ── C4, C8: retire and switchTac ──

    /// C4: `retire(next)` names only an account with code that is no dead end for credits (this contract or a token it holds).
    function check_retire_refuses_unusable_successors(address next) public {
        vm.prank(GOV);
        try chain.retire(next) {
            assertTrue(next.code.length != 0, "a successor without code");
            assertFalse(_dead(next), "a dead end as successor");
            assertEq(chain.successor(), next);
        } catch {}
    }

    /// C4: no EIP-7702 delegated account (code `0xef0100` and an address) is taken as the successor, and an ordinary account is.
    function check_retire_refuses_a_delegated_account(address target) public {
        address delegated = address(0xDE1E6A7ED);
        vm.etch(delegated, abi.encodePacked(hex"ef0100", target));
        vm.prank(GOV);
        try chain.retire(delegated) {
            assert(false);
        } catch {}
        address plain = address(0x70C0DE);
        vm.etch(plain, hex"00");
        vm.prank(GOV);
        chain.retire(plain);
        assertEq(chain.successor(), plain);
    }

    /// C8: `switchTac` refuses while a TAC deposit is pending (`PendingTac`), and once the chain has frozen (`Frozen`): by those errors
    /// and no other, since in this fixture the call fails further on whether or not these refusals are there.
    function check_switch_tac_refusals(uint256 pending, bool isFrozen) public {
        vm.assume(pending != 0 || isFrozen);
        vm.store(CHAIN, _map(S_PENDING_IN, TAC_ASSET), bytes32(pending));
        _setFrozen(isFrozen);
        vm.prank(GOV);
        try chain.switchTac() {
            assert(false);
        } catch (bytes memory err) {
            assertEq(bytes4(err), pending != 0 ? TacitBlocksV2.PendingTac.selector : TacitBlocksV2.Frozen.selector, "refused for another reason");
        }
    }
}
