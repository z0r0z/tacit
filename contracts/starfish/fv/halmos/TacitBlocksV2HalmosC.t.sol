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
    bytes32 constant DAI_ASSET = bytes32(uint256(3));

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
        } catch {}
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

    /// C4: no address but GOVERNANCE may call a governance function.
    function check_governance_only(address caller, uint8 which, uint8 i, address next, uint256[4] calldata caps) public {
        vm.assume(caller != GOV);
        uint256 w = which % 5;
        vm.prank(caller);
        if (w == 0) {
            try chain.scheduleDrop(i) {
                assert(false);
            } catch {}
        } else if (w == 1) {
            try chain.cancelDrop() {
                assert(false);
            } catch {}
        } else if (w == 2) {
            try chain.retire(next) {
                assert(false);
            } catch {}
        } else if (w == 3) {
            try chain.switchTac() {
                assert(false);
            } catch {}
        } else {
            try chain.setCaps(caps) {
                assert(false);
            } catch {}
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

    /// C11: no SP1 leg over a gateway (no VERIFIER_HASH) or with a zero program key.
    function check_sp1_leg_refuses_gateway(bytes32 pinned) public {
        address g = address(new FVSP1Gateway());
        try new SP1BlockVerifier(ISP1Verifier(g), pinned) {
            assert(false);
        } catch {}
        address v = address(new FVSP1());
        try new SP1BlockVerifier(ISP1Verifier(v), bytes32(0)) {
            assert(false);
        } catch {}
    }
}
