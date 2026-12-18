// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, ITurns, SwitchedTac} from "../../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../../src/TacitV2Hasher.sol";

interface Hevm {
    function assume(bool) external;
    function warp(uint256) external;
    function deal(address, uint256) external;
    function load(address, bytes32) external view returns (bytes32);
    function store(address, bytes32, bytes32) external;
}

interface IBalance {
    function balanceOf(address) external view returns (uint256);
}

/// Exact-transfer mock; false-return mode checks rollback of actual contract writes.
contract MockToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    bool public refuse;
    function mint(address to, uint256 amount) external { balanceOf[to] += amount; }
    function setRefuse(bool value) external { refuse = value; }
    function approve(address to, uint256 amount) external returns (bool) {
        allowance[msg.sender][to] = amount;
        return true;
    }
    function transfer(address to, uint256 amount) external returns (bool) {
        if (refuse) return false;
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }
    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        if (refuse) return false;
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

/// The proof-system boundary is explicit: financial/liveness checks run on
/// the actual contract with accepted-proof stubs, not real proof generation.
contract AcceptVerifier {
    function verify(bytes calldata, bytes calldata) external pure returns (bool) { return true; }
}
/// Marks that the proof check was reached: a landing that is refused ahead of verification never gets here.
contract RevertingVerifier {
    error VerifierReached();
    function verify(bytes calldata, bytes calldata) external pure returns (bool) { revert VerifierReached(); }
}
contract NoLeader {
    function turn() external pure returns (address) { return address(0); }
}
/// Owner authentication is a stub boundary; this only makes successful bind
/// control flow observable after its real commitment-domain and delay checks.
contract OwnerHasherStub {
    function ownerOf(bytes32 bindKey, bytes32 nullifierKey) external pure returns (bytes32) {
        return keccak256(abi.encode(bindKey, nullifierKey));
    }
}

/// Compiled against production TacitBlocksV2, not a hand-copied contract model. Preconditions are reached through actual
/// deposits, force and land calls; the one storage write (`check_switch_tac_refuses_a_token_that_is_not_switched_tac`) is
/// pinned to the slot it models. This package compiles the harness (validation/solvency-solc.json); a Halmos or Kontrol run of
/// it is a separate step, and compiling is not a symbolic proof.
contract BlocksSolvency {
    Hevm constant vm = Hevm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant TAC_ASSET = bytes32(uint256(2));
    bytes32 constant VK = bytes32(uint256(0x1234));
    uint256 constant UNIT = 1e10;
    uint256 constant T0 = 1800000000;
    address constant PAYEE = address(0xBEEF);
    // TacitBlocksV2's internal constants that the timing checks below use, restated here: each check pins the ones it uses from
    // both sides (refused the second before, accepted at the second). MAX_FORCED, SKIP_AFTER and FORCE_DELAY are read from the chain.
    uint256 constant EXODUS_AFTER = 30 days;
    uint256 constant STUCK_AFTER = 8 days;
    uint256 constant SERVICE_TIME = 450;
    TacitBlocksV2 chain;
    MockToken tac;

    receive() external payable {}

    function setUp() public {
        vm.warp(T0);
        tac = new MockToken();
        MockToken dai = new MockToken();
        MockToken wst = new MockToken();
        address[] memory verifiers = new address[](1);
        verifiers[0] = address(new AcceptVerifier());
        uint256[4] memory caps;
        for (uint256 i; i < 4; ++i) caps[i] = type(uint256).max;
        chain = new TacitBlocksV2(verifiers, address(this), VK,
            ITurns(address(new NoLeader())), 0, 1 hours,
            address(tac), address(dai), address(wst), bytes32(uint256(1)),
            caps, bytes32(0), ITacitV2Hasher(address(new OwnerHasherStub())), 65, 0);
    }

    function _list(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked("tacit-v2-list", tag, uint64(count), items));
    }

    function _land(bytes memory deposits, address[] memory refunds, bytes memory exits,
        uint64 pool, uint64 shares, uint256 done, uint256 skip) internal
    {
        TacitBlocksV2.Lists memory lists;
        lists.leaves = new bytes(0);
        lists.memos = new bytes(0);
        lists.nullifiers = new bytes32[](0);
        lists.anchors = new bytes32[](0);
        lists.deposits = deposits;
        lists.refunds = refunds;
        lists.exits = exits;
        lists.migrations = new bytes(0);
        lists.migrationTotals = new bytes(0);
        bytes32[18] memory w;
        w[0] = chain.state();
        w[1] = sha256(abi.encodePacked("tacit-v2-state", _snapshot(pool, shares, done)));
        w[2] = chain.noteRoot();
        w[3] = chain.noteRoot();
        w[4] = _list(1, 0, "");
        w[5] = _list(2, 0, "");
        w[6] = _list(3, 0, "");
        w[7] = _list(4, deposits.length / 128, deposits);
        w[8] = _list(5, exits.length / 96, exits);
        w[9] = VK;
        w[10] = bytes32(done);
        w[11] = chain.queueHash(done);
        w[12] = bytes32((skip << 224) | block.timestamp);
        // TAC occupies the low pool/share pair of word 13; all other pools are zero.
        w[13] = bytes32((uint256(pool) << 64) | uint256(shares));
        w[15] = _list(6, 0, "");
        w[16] = _list(7, 0, "");
        w[17] = chain.capsAt(block.timestamp);
        bytes[] memory proofs = new bytes[](1);
        proofs[0] = new bytes(0);
        chain.land(abi.encode(w), proofs, lists);
    }

    // Serialized state for accepted-proof fixtures. No claim is made that a
    // production proof accepts these no-output pool transitions; the actual
    // contract checks the state digest and freeze reserve against these bytes.
    function _snapshot(uint64 pool, uint64 shares, uint256 done) internal view returns (bytes memory) {
        return abi.encodePacked(chain.noteRoot(), uint64(0), new bytes(32 * 32),
            bytes32(0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c),
            uint64(1), new bytes(32 * 31), chain.noteRoot(), chain.CHAIN(),
            uint64(done), chain.queueHash(done), new bytes(16), pool, shares, new bytes(32));
    }

    function _depositFunded(uint64 shares, uint64 funded) internal {
        tac.mint(address(this), uint256(funded) * UNIT);
        tac.approve(address(chain), uint256(funded) * UNIT);
        chain.deposit(TAC_ASSET, shares, funded, bytes32(0), address(this));
    }

    function _landFunded(uint64 shares, uint64 funded) internal {
        address[] memory refunds = new address[](1);
        refunds[0] = address(this);
        _land(abi.encode(TAC_ASSET, uint256(shares), bytes32(0), uint256(funded)),
            refunds, "", shares, shares, 0, 0);
    }

    // External self-call gives try/catch access to the production revert.
    function landFundedForCheck(uint64 shares, uint64 funded) external {
        require(msg.sender == address(this));
        _landFunded(shares, funded);
    }

    function _tacCap(uint64 units) internal {
        uint256[4] memory caps;
        for (uint256 i; i < 4; ++i) caps[i] = type(uint256).max;
        caps[1] = uint256(units) * UNIT;
        chain.setCaps(caps);
    }

    function _deposit(uint64 units) internal {
        tac.mint(address(this), uint256(units) * UNIT);
        tac.approve(address(chain), uint256(units) * UNIT);
        chain.deposit(TAC_ASSET, units, units, bytes32(0), address(this));
    }

    function _landDeposit(uint64 units) internal {
        address[] memory refunds = new address[](1);
        refunds[0] = address(this);
        _land(abi.encode(TAC_ASSET, uint256(units), bytes32(0), uint256(units)),
            refunds, "", units, units, 0, 0);
    }

    function _credit(uint64 inPool, uint64 out) internal {
        _land("", new address[](0), abi.encode(TAC_ASSET, uint256(out), uint256(uint160(PAYEE))),
            inPool - out, inPool - out, 0, 0);
    }

    function _liabilities() internal view returns (uint256) {
        return (chain.inChain(TAC_ASSET) + chain.pendingIn(TAC_ASSET)) * UNIT + chain.totalOwed(TAC_ASSET);
    }

    /// ASSUMPTION A1 (genesis cost). `_cost(asset, shares)` is `ceil(shares * (pool + v) / (poolShares + v))`; at an untouched
    /// pool (pool == 0 and poolShares == 0) that is `ceil(shares * v / v)`, which is exactly `shares` for every `v > 0`. An SMT
    /// bitvector solver cannot close that identity (it times out on the 64/256-bit lemma alone), so it is stated here as an explicit
    /// assumption on the symbolic `shares`, for `v = 1e8` (TAC's `_virtual`), written as the contract's own expression:
    ///   (shares * 1e8 + 1e8 - 1) / 1e8 == shares          for every uint64 `shares` (so no uint256 overflow).
    /// DISCHARGED BY (Lean 4, no custom axioms): `Tacit.Conformance.ceilDiv_mul_eq` (`ceilDiv (k * d) d = k` for `0 < d`) and its
    /// corollary `Tacit.ContractDelta.sourceCost_genesis_eq_shares` (`sourceCost <0, 0> asset shares = shares`). It is a theorem,
    /// so assuming it removes no real input; what this call checks instead of
    /// assuming is its scope: the TAC pool word really is untouched (concrete, read from the chain) when `_cost` runs, and no
    /// landing has happened in this test before the point where `_cost` is first reached. NOT valid, and not used, at a pool that
    /// already holds units or shares. Used only where `_cost` is reached outside a landing that must equal the block's pool word
    /// (`check_cost_fit_blocks_early_reclaim`: the reclaim guard; `check_over_cap_land_rolls_back_refund`: the reverting first
    /// landing); in the other checks a landing that succeeds already forces cost == shares (the contract refuses a block whose pool
    /// word differs from the cost it computed), and removing A1 there was measured not to matter.
    function _assumeGenesisCost(uint64 shares) internal {
        (uint64 pool, uint64 poolShares) = chain.pools(TAC_ASSET);
        assert(pool == 0 && poolShares == 0);
        vm.assume((uint256(shares) * 1e8 + 1e8 - 1) / 1e8 == uint256(shares));
    }

    /// ASSUMPTION A2 (unit scaling distributes over a funded split). For `funded = shares + excess` (uint64, the vm.assume in
    /// each caller keeps the sum within uint64), `UNIT * funded == UNIT * shares + UNIT * excess` in uint256: both sides are below
    /// 2^98, so there is no wraparound on either side. This is ring distributivity on the naturals (Lean core `Nat.mul_add`; the
    /// no-overflow bound is `u64 * 1e10 < 2^98 < 2^256`, the same bound `Tacit.ContractDelta.u64_amount_to_base_uint256_safe`
    /// states for a u64 amount times UNIT). It removes no real input. The solver does not find this identity by itself: with
    /// A1 in place, the 64-bit wrapping add followed by a 256-bit constant multiply against two separate 256-bit constant
    /// multiplies is the remaining hard miter (measured: yices answers the isolated query in 1 s with this fact, and not within
    /// 100 s without it).
    function _assumeUnitScalingSplits(uint64 shares, uint64 excess) internal {
        vm.assume(uint256(shares) + excess <= type(uint64).max);
        vm.assume(UNIT * uint256(uint64(shares + excess)) == UNIT * uint256(shares) + UNIT * uint256(excess));
    }

    /// ASSUMPTION A3 (unit scaling distributes over a payout split). For `exitUnits <= units` (uint64; the caller's vm.assume),
    /// `UNIT * (units - exitUnits) == UNIT * units - UNIT * exitUnits` in uint256, with the uint64 subtraction exact and every
    /// term below 2^98 (no wraparound). Ring distributivity on the naturals (Lean core `Nat.mul_sub` / `Nat.mul_sub_le`-style
    /// subtraction law; bound as for A2). It removes no real input. Same reason as A2: the 64-bit subtract then 256-bit constant
    /// multiply against two separate 256-bit constant multiplies is a miter the solver does not close in reasonable time.
    function _assumeUnitScalingSubtracts(uint64 units, uint64 exitUnits) internal {
        vm.assume(exitUnits <= units);
        vm.assume(UNIT * uint256(uint64(units - exitUnits)) == UNIT * uint256(units) - UNIT * uint256(exitUnits));
    }

    /// ASSUMPTION A4 (cap round trip). `_tacCap(c)` stores `c * UNIT` and the contract reads it back as `(c * UNIT) / UNIT` (floor
    /// division, `_units`). For every uint64 `c`, `c * UNIT / UNIT == c` exactly: `c * UNIT < 2^98` so the product does not wrap,
    /// and floor division by `d > 0` of an exact multiple of `d` returns the multiplier (Lean core `Nat.mul_div_cancel`; the
    /// ceiling version of the same fact is `Tacit.Conformance.ceilDiv_mul_eq`). It removes no real input. Stated for the two
    /// caps `check_over_cap_land_rolls_back_refund` sets, `shares - 1` (shares > 0, so the subtraction is exact) and `shares`.
    function _assumeCapRoundTrips(uint64 shares) internal {
        vm.assume(shares > 0);
        vm.assume((uint256(shares - 1) * UNIT) / UNIT == uint256(shares - 1));
        vm.assume((uint256(shares) * UNIT) / UNIT == uint256(shares));
    }

    /// ASSUMPTION A5 (checked multiply by UNIT of a refund). The contract refunds `(amount - cost) * UNIT`, and Solidity's checked
    /// multiply tests `product / factor == UNIT` for the factor `amount - cost`. Here that factor is `excess` (A1 gives
    /// cost == shares, so `amount - cost == (shares + excess) - shares == excess`), and for `excess > 0`,
    /// `(excess * UNIT) / excess == UNIT` exactly: the product is below 2^98, no wrap, and floor division by `d > 0` of `d * k`
    /// is `k` (Lean core `Nat.mul_div_cancel_left`). It removes no real input.
    function _assumeRefundProductChecks(uint64 excess) internal {
        vm.assume(excess > 0);
        vm.assume((uint256(excess) * UNIT) / uint256(excess) == UNIT);
    }

    /// Tacit.CurrencySolvency.switch_exact_active_backing and Tacit.CurrencySolvency.switch_preserves_old_book.
    /// Includes a nonzero old-token donation without treating the switch as a no-op.
    function check_switch_currency_backing(uint64 units, uint64 exitUnits, uint128 donation) public {
        vm.assume(units > 0 && exitUnits <= units);
        _deposit(units);
        _landDeposit(units);
        _credit(units, exitUnits);
        tac.mint(address(chain), donation);
        uint256 oldCash = tac.balanceOf(address(chain));
        uint256 liabilities = _liabilities();
        chain.switchTac();
        address replacement = chain.tacToken();
        assert(replacement == chain.SWITCHED_TAC() && replacement != address(tac));
        assert(tac.balanceOf(address(chain)) == oldCash);
        assert(IBalance(replacement).balanceOf(address(chain)) == liabilities);
        assert(_liabilities() == liabilities);
        assert(chain.pendingIn(TAC_ASSET) == 0);
        try chain.switchTac() { assert(false); } catch { }
    }

    /// Tacit.CurrencySolvency.switch_never_mints_for_pending.
    function check_switch_refuses_pending(uint64 units) public {
        vm.assume(units > 0);
        _deposit(units);
        uint256 cash = tac.balanceOf(address(chain));
        try chain.switchTac() { assert(false); } catch { }
        assert(chain.tacToken() == address(tac));
        assert(chain.pendingIn(TAC_ASSET) == units);
        assert(tac.balanceOf(address(chain)) == cash);
    }

    /// Tacit.EntryPoints.failed_transfer_rolls_back, and a successful retry to avoid
    /// satisfying the assertion only because an unrelated earlier guard fails.
    function check_failed_withdraw_rolls_back(uint64 units, uint64 exitUnits) public {
        vm.assume(units > 0 && exitUnits > 0 && exitUnits <= units);
        _deposit(units);
        _landDeposit(units);
        uint256 amount = uint256(exitUnits) * UNIT;
        uint256 cash = tac.balanceOf(address(chain));
        // `land` pays the exit as it lands; a token that refuses the push leaves it credited, which is what `withdraw` pays
        tac.setRefuse(true);
        _credit(units, exitUnits);
        try chain.withdraw(TAC_ASSET, PAYEE) { assert(false); } catch { }
        assert(chain.owed(TAC_ASSET, PAYEE) == amount);
        assert(chain.totalOwed(TAC_ASSET) == amount);
        assert(tac.balanceOf(address(chain)) == cash);
        tac.setRefuse(false);
        chain.withdraw(TAC_ASSET, PAYEE);
        assert(chain.owed(TAC_ASSET, PAYEE) == 0);
        assert(chain.totalOwed(TAC_ASSET) == 0);
        assert(tac.balanceOf(PAYEE) == amount);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        chain.withdraw(TAC_ASSET, PAYEE);
        assert(tac.balanceOf(PAYEE) == amount);
    }

    /// Tacit.EntryPoints.landCall_keeps_solvency and currency-preserving payout bound.
    function check_land_and_payout_keep_backing(uint64 units, uint64 exitUnits, uint128 donation) public {
        vm.assume(units > 0 && exitUnits <= units);
        _assumeUnitScalingSubtracts(units, exitUnits);
        _deposit(units);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        tac.mint(address(chain), donation);
        _landDeposit(units);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        _credit(units, exitUnits);
        // the landing paid the exit itself: nothing is owed, and a `withdraw` after it pays nothing more
        assert(tac.balanceOf(PAYEE) == uint256(exitUnits) * UNIT);
        assert(chain.owed(TAC_ASSET, PAYEE) == 0 && chain.totalOwed(TAC_ASSET) == 0);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        chain.withdraw(TAC_ASSET, PAYEE);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        assert(tac.balanceOf(PAYEE) == uint256(exitUnits) * UNIT);
    }

    /// A payout the token refuses at the landing is credited, backed, and paid once by `withdraw`.
    function check_land_credits_a_refused_payout_and_keeps_backing(uint64 units, uint64 exitUnits, uint128 donation) public {
        vm.assume(units > 0 && exitUnits > 0 && exitUnits <= units);
        _deposit(units);
        tac.mint(address(chain), donation);
        _landDeposit(units);
        tac.setRefuse(true);
        _credit(units, exitUnits);
        assert(tac.balanceOf(PAYEE) == 0);
        assert(chain.owed(TAC_ASSET, PAYEE) == uint256(exitUnits) * UNIT);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        tac.setRefuse(false);
        chain.withdraw(TAC_ASSET, PAYEE);
        assert(tac.balanceOf(PAYEE) == uint256(exitUnits) * UNIT);
        assert(chain.totalOwed(TAC_ASSET) == 0);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
    }

    // ===========================================================================================================
    // The exodus clock. `freeze(s, i)` is judged by `_exodusDue(i)`: entry `i` (the oldest unreached entry, when `i` is already
    // reached) was posted FORCE_DELAY + EXODUS_AFTER ago, and one of: it has waited its lag besides (SERVICE_TIME for each entry
    // unread ahead of it when it was posted, at most MAX_LAG); or nothing has landed for STUCK_AFTER; or a pass-over run is on, every
    // entry queued before the run is reached, and the entry fell overdue within EXODUS_AFTER of the last pass-over. Entries posted in
    // one second carry the lags 0, 450, 900, ... seconds, so the entry after MAX_FORCED others carries MAX_FORCED * SERVICE_TIME.
    // ===========================================================================================================

    function _burst(uint256 n) internal {
        for (uint256 i; i < n; ++i) chain.force(new bytes(65));
    }

    /// `freeze` judged on entry `i` is refused as NotStuck and leaves the chain live.
    function _assertNotStuck(bytes memory s, uint256 i) internal {
        try chain.freeze(s, i) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.NotStuck.selector);
        }
        assert(!chain.frozen());
    }

    /// Entry 0 is posted at T0 and passed over by the first block `skipWait` allows (SKIP_AFTER after the last landing, FORCE_DELAY
    /// past the entry's own overdue time): a pass-over run begins, and the queue is empty. Returns the second of that block. The
    /// checks keep times they set as values they computed, never as `block.timestamp` read before a later `vm.warp`: the compiler
    /// may read the clock again where such a local is used, after the warp.
    function _passOverFirstEntry() internal returns (uint256 passedAt) {
        chain.force(new bytes(65));
        passedAt = T0 + chain.SKIP_AFTER() + chain.FORCE_DELAY();
        vm.warp(passedAt);
        _land("", new address[](0), "", 0, 0, 1, 1);
        assert(chain.queueDone() == 1 && chain.queued() == 1);
        assert(chain.lastLanded() == passedAt);
    }

    /// Tacit.EntryPoints.unserved_queue_age_necessary and Tacit.EntryPoints.freeze_demands_unserved_queue_age: no clause opens the
    /// freeze before the entry it is judged on has waited FORCE_DELAY + EXODUS_AFTER. The first entry is passed over (a run is on)
    /// and the block has just landed, but the second, posted later, is the oldest unreached entry and it is young, so `freeze` refuses.
    function check_young_queue_after_skip_delays_freeze(uint32 elapsed) public {
        vm.assume(uint256(elapsed) < chain.FORCE_DELAY() + EXODUS_AFTER);
        chain.force(new bytes(65));
        uint256 landedAt = T0 + chain.SKIP_AFTER() + chain.FORCE_DELAY();
        vm.warp(landedAt);
        chain.force(new bytes(65));
        _land("", new address[](0), "", 0, 0, 1, 1);
        assert(chain.lastLanded() == landedAt);
        assert(chain.queueDone() < chain.queued());
        vm.warp(landedAt + elapsed);
        _assertNotStuck(_snapshot(0, 0, 1), 0);
    }

    /// Tacit.EntryPoints.landing_preserves_unserved_exodus and Tacit.EntryPoints.later_landing_never_hastens_exodus. Five entries
    /// posted in one second carry the lags 0, 450, 900, 1350 and 1800 seconds. A block that reads MAX_FORCED of them leaves the fifth
    /// unreached and is the chain's last landing: the landing time enters the freeze only through STUCK_AFTER, and no pass-over run is
    /// on. So the fifth entry opens the freeze exactly when it has waited FORCE_DELAY + EXODUS_AFTER + MAX_FORCED * SERVICE_TIME: the
    /// recent landing neither postpones that second nor hastens it.
    function check_recent_landing_does_not_postpone_exodus() public {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap + 1);
        uint256 age = T0 + chain.FORCE_DELAY() + EXODUS_AFTER;
        vm.warp(age);
        _land("", new address[](0), "", 0, 0, cap, 0);
        assert(chain.lastLanded() == block.timestamp);
        assert(chain.queueDone() == cap && chain.queued() == cap + 1);
        assert(chain.queuedAt(cap) + chain.FORCE_DELAY() + EXODUS_AFTER == block.timestamp);
        _assertNotStuck(_snapshot(0, 0, cap), 0);
        uint256 deadline = age + cap * SERVICE_TIME;
        vm.warp(deadline - 1);
        _assertNotStuck(_snapshot(0, 0, cap), 0);
        vm.warp(deadline);
        chain.freeze(_snapshot(0, 0, cap), 0);
        assert(chain.frozen());
    }

    /// The entry a recent landing leaves is freezable at its own age when its lag is zero. The first four entries are posted in one
    /// second (lags 0, 450, 900, 1350); the fifth is posted MAX_FORCED * SERVICE_TIME later, once the fourth's lag has run out, so its
    /// own lag is zero. A block that reads four leaves it unreached, and `freeze` accepts it that second, as at its age.
    function _freezeAfterRecentLanding() internal {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap);
        vm.warp(T0 + cap * SERVICE_TIME);
        chain.force(new bytes(65));
        vm.warp(block.timestamp + chain.FORCE_DELAY() + EXODUS_AFTER);
        _land("", new address[](0), "", 0, 0, cap, 0);
        assert(chain.lastLanded() == block.timestamp);
        assert(chain.queueDone() == cap && chain.queued() == cap + 1);
        assert(chain.queuedAt(cap) + chain.FORCE_DELAY() + EXODUS_AFTER == block.timestamp);
        chain.freeze(_snapshot(0, 0, cap), 0);
        assert(chain.frozen());
    }

    /// Tacit.EntryPoints.recent_landing_can_remain_freezable.
    function check_recent_landing_can_remain_freezable() public {
        _freezeAfterRecentLanding();
    }

    /// Tacit.EntryPoints.stuck_chain_freezes_at_age. A chain nobody serves freezes as early as ever: with nothing landed for
    /// STUCK_AFTER, the freeze that names the fifth entry (lag MAX_FORCED * SERVICE_TIME) is refused the second before the entry has
    /// waited FORCE_DELAY + EXODUS_AFTER and accepted at it, its lag not yet run out.
    function check_stuck_chain_freezes_at_age() public {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap + 1);
        uint256 age = T0 + chain.FORCE_DELAY() + EXODUS_AFTER;
        assert(age >= chain.lastLanded() + STUCK_AFTER);
        vm.warp(age - 1);
        _assertNotStuck(_snapshot(0, 0, 0), cap);
        vm.warp(age);
        chain.freeze(_snapshot(0, 0, 0), cap);
        assert(chain.frozen());
    }

    /// The STUCK_AFTER clause opens exactly STUCK_AFTER after the last landing, never sooner. A block at `age - STUCK_AFTER + 1`
    /// reads MAX_FORCED entries and leaves the fifth: naming it is refused at `age` and accepted the second after, which is
    /// STUCK_AFTER after that landing (the lag clause would open MAX_FORCED * SERVICE_TIME after `age`).
    function check_stuck_clause_opens_stuck_after_the_last_landing() public {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap + 1);
        uint256 age = T0 + chain.FORCE_DELAY() + EXODUS_AFTER;
        uint256 landedAt = age - STUCK_AFTER + 1;
        vm.warp(landedAt);
        _land("", new address[](0), "", 0, 0, cap, 0);
        assert(chain.lastLanded() == landedAt);
        vm.warp(age);
        _assertNotStuck(_snapshot(0, 0, cap), cap);
        vm.warp(landedAt + STUCK_AFTER);
        assert(landedAt + STUCK_AFTER == age + 1);
        chain.freeze(_snapshot(0, 0, cap), cap);
        assert(chain.frozen());
    }

    /// Tacit.EntryPoints.pass_over_run_freezes_at_age. Entry 0 is passed over, which begins a run (runFrom is the entries queued
    /// so far, one). Five entries are posted after it, the fifth carrying the lag MAX_FORCED * SERVICE_TIME, and a block on day 29
    /// reads four of them. With the run on, every entry queued before it reached, and the fifth fallen overdue within EXODUS_AFTER
    /// of the pass-over, the freeze is accepted the second the fifth has waited FORCE_DELAY + EXODUS_AFTER: before its lag runs out,
    /// and with the landing too recent for STUCK_AFTER.
    function check_pass_over_run_freezes_at_age() public {
        uint256 cap = chain.MAX_FORCED();
        uint256 passedAt = _passOverFirstEntry();
        _burst(cap + 1);
        vm.warp(passedAt + 29 days);
        _land("", new address[](0), "", 0, 0, 1 + cap, 0);
        assert(chain.queueDone() == 1 + cap && chain.queued() == 2 + cap);
        assert(chain.lastLanded() == passedAt + 29 days);
        uint256 age = passedAt + chain.FORCE_DELAY() + EXODUS_AFTER;
        assert(age < chain.lastLanded() + STUCK_AFTER);
        vm.warp(age - 1);
        _assertNotStuck(_snapshot(0, 0, 1 + cap), 0);
        vm.warp(age);
        chain.freeze(_snapshot(0, 0, 1 + cap), 0);
        assert(chain.frozen());
    }

    /// Tacit.EntryPoints.queued_before_the_run_keep_their_lag. The same as the check above, except that the five entries were posted
    /// before the block that passes entry 0 over, so they were queued before the run began (runFrom is past them). While one of them
    /// is unreached the run clause is shut, whichever entry is named: the fifth opens the freeze only when it has waited its lag too
    /// (STUCK_AFTER is shut by the recent landing here as well).
    function check_entries_queued_before_the_run_keep_their_lag() public {
        uint256 cap = chain.MAX_FORCED();
        chain.force(new bytes(65));
        uint256 passedAt = T0 + chain.SKIP_AFTER() + chain.FORCE_DELAY();
        vm.warp(passedAt);
        _burst(cap + 1);
        _land("", new address[](0), "", 0, 0, 1, 1);
        assert(chain.queueDone() == 1 && chain.queued() == 2 + cap);
        assert(chain.lastLanded() == passedAt);
        vm.warp(passedAt + 29 days);
        _land("", new address[](0), "", 0, 0, 1 + cap, 0);
        assert(chain.queueDone() == 1 + cap && chain.queued() == 2 + cap);
        assert(chain.lastLanded() == passedAt + 29 days);
        uint256 age = passedAt + chain.FORCE_DELAY() + EXODUS_AFTER;
        uint256 deadline = age + cap * SERVICE_TIME;
        assert(deadline < chain.lastLanded() + STUCK_AFTER);
        vm.warp(age);
        _assertNotStuck(_snapshot(0, 0, 1 + cap), 0);
        vm.warp(deadline - 1);
        _assertNotStuck(_snapshot(0, 0, 1 + cap), 0);
        vm.warp(deadline);
        chain.freeze(_snapshot(0, 0, 1 + cap), 0);
        assert(chain.frozen());
    }

    // ===========================================================================================================
    // The reach rule and the open day, the switch guards, the spend cap and the passed-over escrow.
    // ===========================================================================================================

    function landExt(uint256 done, uint256 skip) external {
        _land("", new address[](0), "", 0, 0, done, skip);
    }

    /// Reach rule: an overdue entry left unreached and fewer than MAX_FORCED read => QueueOverdue.
    /// Tacit.Block.queue_due_progress, Tacit.Block.queue_overdue_head_accepts_iff and Tacit.Block.maxForced_is_four.
    function check_reach_rule_rejects_short_read() public {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap + 1);
        vm.warp(T0 + chain.FORCE_DELAY());
        try this.landExt(cap - 1, 0) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.QueueOverdue.selector);
        }
    }

    /// ... and reading exactly MAX_FORCED is accepted even though an overdue entry is left.
    function check_reach_rule_accepts_max_forced_read() public {
        uint256 cap = chain.MAX_FORCED();
        _burst(cap + 1);
        vm.warp(T0 + chain.FORCE_DELAY());
        this.landExt(cap, 0);
        assert(chain.queueDone() == cap);
    }

    /// Tacit.Block.queue_open_day_owes_nothing, Tacit.Block.open_day_is_never_backlogged and
    /// Tacit.Block.queue_overdue_head_accepts_iff. After a block that passes an entry over, no queued entry is owed for a day
    /// (`openUntil`): a block that reads none lands, and nothing is `backlogged`, with an overdue entry queued. From `openUntil` on
    /// the same block is refused as QueueOverdue and the entry is backlogged; a block that reads it lands.
    function check_open_day_after_pass_over_owes_no_read() public {
        uint256 passedAt = _passOverFirstEntry();
        assert(chain.openUntil() == passedAt + 1 days);
        chain.force(new bytes(65));
        vm.warp(chain.openUntil() - 1);
        assert(chain.queuedAt(1) + chain.FORCE_DELAY() <= block.timestamp);
        assert(!chain.backlogged());
        this.landExt(1, 0);
        vm.warp(chain.openUntil());
        assert(chain.backlogged());
        try this.landExt(1, 0) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.QueueOverdue.selector);
        }
        this.landExt(2, 0);
        assert(chain.queueDone() == 2);
    }

    // ----- switchTac: refused after the freeze, and only the token at SWITCHED_TAC is accepted -----

    /// Governance (this contract) cannot switch TAC once the chain has frozen: the exodus is paid in the token it held then.
    /// Every other switch precondition holds here (no pending TAC, not switched yet), so the refusal is the freeze's.
    function check_switch_tac_refused_after_freeze() public {
        _freezeAfterRecentLanding();
        assert(chain.pendingIn(TAC_ASSET) == 0 && chain.tacToken() == address(tac));
        try chain.switchTac() { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.Frozen.selector);
        }
        assert(chain.tacToken() == address(tac));
    }

    /// Control for the two checks around it: the same call, same caller, on a chain that has not frozen and holds its real tacCode,
    /// goes through and leaves TAC at SWITCHED_TAC. So the refusals above and below are the freeze's and the token check's.
    function check_switch_tac_succeeds_untampered_before_freeze() public {
        assert(!chain.frozen());
        chain.switchTac();
        assert(chain.tacToken() == chain.SWITCHED_TAC());
        assert(chain.SWITCHED_TAC().code.length != 0);
    }

    /// The token `_newTac` makes must be the one at SWITCHED_TAC. The constructor keeps `tacCode` (storage slot 26) and SWITCHED_TAC commits
    /// to the code's hash, so no call path makes a different token; this check seeds that one storage slot to model code that does not
    /// match (the one place this harness writes storage directly), after pinning that slot 26 really is `tacCode`: its length word
    /// and its first data word equal `type(SwitchedTac).creationCode`'s. The replacement code is `60 00 80 f3` (returns no code), which
    /// creates a different address, so `switchTac` must revert BadToken and change nothing.
    function check_switch_tac_refuses_a_token_that_is_not_switched_tac() public {
        bytes memory real = type(SwitchedTac).creationCode;
        bytes32 lenSlot = bytes32(uint256(26));
        assert(vm.load(address(chain), lenSlot) == bytes32(real.length * 2 + 1));
        bytes32 first;
        assembly { first := mload(add(real, 32)) }
        assert(vm.load(address(chain), keccak256(abi.encode(uint256(26)))) == first);
        vm.store(address(chain), lenSlot, bytes32(hex"600080f3") | bytes32(uint256(8)));
        try chain.switchTac() { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.BadToken.selector);
        }
        assert(chain.tacToken() == address(tac));
        assert(chain.pendingIn(TAC_ASSET) == 0);
    }

    // ----- the cap on the nullifier keys a block publishes (MAX_SPENDS = 45): refused ahead of everything else -----

    function _deployChain(address verifier) internal returns (TacitBlocksV2) {
        address[] memory verifiers = new address[](1);
        verifiers[0] = verifier;
        uint256[4] memory caps;
        for (uint256 i; i < 4; ++i) caps[i] = type(uint256).max;
        return new TacitBlocksV2(verifiers, address(this), VK,
            ITurns(address(new NoLeader())), 0, 1 hours,
            address(tac), address(new MockToken()), address(new MockToken()), bytes32(uint256(1)),
            caps, bytes32(0), ITacitV2Hasher(address(new OwnerHasherStub())), 65, 0);
    }

    /// An otherwise empty block that publishes `n` nullifier keys (all zero: the contract counts and hashes them, it reads no value).
    /// Its words are the right ones for that list, so a landing refused for the count is refused for nothing else. `emptyWords` sends no
    /// words at all, to see whether the count is checked before the words are read.
    function _landN(uint256 n, bool emptyWords) internal {
        TacitBlocksV2.Lists memory lists;
        lists.leaves = new bytes(0);
        lists.memos = new bytes(0);
        lists.nullifiers = new bytes32[](n);
        lists.anchors = new bytes32[](0);
        lists.deposits = new bytes(0);
        lists.refunds = new address[](0);
        lists.exits = new bytes(0);
        lists.migrations = new bytes(0);
        lists.migrationTotals = new bytes(0);
        bytes32[18] memory w;
        w[0] = chain.state();
        w[1] = sha256(abi.encodePacked("tacit-v2-state", _snapshot(0, 0, 0)));
        w[2] = chain.noteRoot();
        w[3] = chain.noteRoot();
        w[4] = _list(1, 0, "");
        w[5] = _list(2, n, abi.encodePacked(lists.nullifiers));
        w[6] = _list(3, 0, "");
        w[7] = _list(4, 0, "");
        w[8] = _list(5, 0, "");
        w[9] = VK;
        w[10] = bytes32(uint256(0));
        w[11] = chain.queueHash(0);
        w[12] = bytes32(block.timestamp);
        w[15] = _list(6, 0, "");
        w[16] = _list(7, 0, "");
        w[17] = chain.capsAt(block.timestamp);
        bytes[] memory proofs = new bytes[](1);
        proofs[0] = new bytes(0);
        chain.land(emptyWords ? new bytes(0) : abi.encode(w), proofs, lists);
    }

    function landNExt(uint256 n, bool emptyWords) external { _landN(n, emptyWords); }

    function _isTooManySpends(bytes memory reason, uint256 n) internal pure returns (bool) {
        if (reason.length != 36 || bytes4(reason) != TacitBlocksV2.TooManySpends.selector) return false;
        uint256 arg;
        assembly { arg := mload(add(reason, 36)) }
        return arg == n;
    }

    /// Exactly MAX_SPENDS keys (45; internal to the contract, pinned from both sides by this check and the next): the block lands.
    function check_max_spends_45_lands() public {
        _landN(45, false);
        assert(chain.height() == 1);
    }

    /// One more, with the words right for that list: refused with TooManySpends(46) and nothing lands. Only the count differs
    /// from the 45 block above.
    function check_max_spends_46_is_refused_by_the_cap_alone() public {
        try this.landNExt(46, false) { assert(false); }
        catch (bytes memory reason) { assert(_isTooManySpends(reason, 46)); }
        assert(chain.height() == 0);
    }

    /// A far larger block is refused the same way.
    function check_max_spends_255_is_refused() public {
        try this.landNExt(255, false) { assert(false); }
        catch (bytes memory reason) { assert(_isTooManySpends(reason, 255)); }
        assert(chain.height() == 0);
    }

    /// Over the cap, no verifier is called: the verifier here reverts VerifierReached if it is reached, and the landing still
    /// reverts TooManySpends.
    function check_max_spends_over_cap_is_refused_before_any_verifier() public {
        chain = _deployChain(address(new RevertingVerifier()));
        try this.landNExt(46, false) { assert(false); }
        catch (bytes memory reason) { assert(_isTooManySpends(reason, 46)); }
    }

    /// Control for the one above: at the cap, with the same verifier and the same words, the landing does reach the verifier.
    function check_max_spends_45_reaches_the_verifier() public {
        chain = _deployChain(address(new RevertingVerifier()));
        try this.landNExt(45, false) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == RevertingVerifier.VerifierReached.selector);
        }
    }

    /// The count is checked before the block's words are read: with no words at all, 46 keys revert TooManySpends and 45 revert
    /// BadPublicValues (the cap passed, the words were read next).
    function check_max_spends_cap_precedes_the_words() public {
        try this.landNExt(46, true) { assert(false); }
        catch (bytes memory reason) { assert(_isTooManySpends(reason, 46)); }
        try this.landNExt(45, true) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.BadPublicValues.selector);
        }
    }

    // ----- the escrow of a forced entry a block passes over stays in the chain and is paid to no one -----

    /// Two forced entries with escrow f0 and f1 value units. A block that passes the first over and takes the second pays the
    /// lander (it names no payee) f1 and nothing of f0: forcedEscrow keeps f0, the chain holds f0, and nothing is credited.
    function check_passed_over_escrow_stays_in_the_chain_and_is_not_paid(uint8 f0, uint8 f1) public {
        vm.assume(f0 > 0 && f1 > 0);
        vm.deal(address(this), 1e18);
        chain.force{value: uint256(f0) * UNIT}(new bytes(65));
        vm.warp(T0 + 7 days + 1 hours);
        chain.force{value: uint256(f1) * UNIT}(new bytes(65));
        assert(chain.forcedEscrow() == uint64(f0) + uint64(f1));
        assert(address(chain).balance == (uint256(f0) + uint256(f1)) * UNIT);
        uint256 before = address(this).balance;
        _land("", new address[](0), "", 0, 0, 2, 1);
        assert(chain.queueDone() == 2);
        assert(address(this).balance - before == uint256(f1) * UNIT);
        assert(chain.forcedEscrow() == uint64(f0));
        assert(address(chain).balance == uint256(f0) * UNIT);
        assert(chain.totalOwed(chain.ETH_ASSET()) == 0);
    }

    /// Deposit cost is the initial 1:1 share price. Funded excess is paid to the authenticated refund address as the block lands
    /// (nothing is owed after it, and a `withdraw` pays nothing more).
    function check_overfunded_land_refund_is_pushed(uint64 shares, uint64 excess) public {
        vm.assume(shares > 0 && excess > 0 && uint256(shares) + excess <= type(uint64).max);
        _assumeUnitScalingSplits(shares, excess);
        uint64 funded = shares + excess;
        _depositFunded(shares, funded);
        uint256 cash = tac.balanceOf(address(chain));
        _landFunded(shares, funded);
        assert(chain.pendingIn(TAC_ASSET) == 0);
        assert(chain.inChain(TAC_ASSET) == shares);
        assert(chain.owed(TAC_ASSET, address(this)) == 0 && chain.totalOwed(TAC_ASSET) == 0);
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
        assert(tac.balanceOf(address(chain)) == cash - uint256(excess) * UNIT);
        assert(_liabilities() == tac.balanceOf(address(chain)));
        chain.withdraw(TAC_ASSET, address(this));
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
    }

    /// The same refund when the token refuses the push: it becomes owed to the refund address and is withdrawn exactly once.
    function check_overfunded_land_refund(uint64 shares, uint64 excess) public {
        vm.assume(shares > 0 && excess > 0 && uint256(shares) + excess <= type(uint64).max);
        _assumeUnitScalingSplits(shares, excess);
        uint64 funded = shares + excess;
        _depositFunded(shares, funded);
        uint256 cash = tac.balanceOf(address(chain));
        tac.setRefuse(true);
        _landFunded(shares, funded);
        tac.setRefuse(false);
        assert(chain.pendingIn(TAC_ASSET) == 0);
        assert(chain.inChain(TAC_ASSET) == shares);
        assert(chain.owed(TAC_ASSET, address(this)) == uint256(excess) * UNIT);
        assert(chain.totalOwed(TAC_ASSET) == uint256(excess) * UNIT);
        assert(tac.balanceOf(address(chain)) == cash);
        assert(_liabilities() == cash);
        chain.withdraw(TAC_ASSET, address(this));
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
        assert(_liabilities() == tac.balanceOf(address(chain)));
        chain.withdraw(TAC_ASSET, address(this));
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
    }

    /// A cap failure after provisional pending deletion/refund credit rolls
    /// both back. Raising the cap permits a retry with exactly one refund.
    function check_over_cap_land_rolls_back_refund(uint64 shares, uint64 excess) public {
        vm.assume(shares > 0 && excess > 0 && uint256(shares) + excess <= type(uint64).max);
        _assumeGenesisCost(shares);
        _assumeUnitScalingSplits(shares, excess);
        _assumeCapRoundTrips(shares);
        _assumeRefundProductChecks(excess);
        uint64 funded = shares + excess;
        _depositFunded(shares, funded);
        bytes32 key = chain.depositKey(TAC_ASSET, shares, funded, bytes32(0), address(this));
        bytes32 oldState = chain.state();
        uint256 cash = tac.balanceOf(address(chain));
        _tacCap(shares - 1);
        try this.landFundedForCheck(shares, funded) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4 && bytes4(reason) == TacitBlocksV2.OverCap.selector);
        }
        (address refund,,) = chain.pending(key);
        assert(refund == address(this));
        assert(chain.pendingIn(TAC_ASSET) == funded && chain.inChain(TAC_ASSET) == 0);
        assert(chain.totalOwed(TAC_ASSET) == 0 && chain.owed(TAC_ASSET, address(this)) == 0);
        assert(chain.height() == 0 && chain.state() == oldState);
        assert(tac.balanceOf(address(chain)) == cash);
        _tacCap(shares);
        _landFunded(shares, funded);
        assert(chain.pendingIn(TAC_ASSET) == 0 && chain.inChain(TAC_ASSET) == shares);
        // exactly one refund, paid as the retry landed
        assert(chain.totalOwed(TAC_ASSET) == 0);
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
    }

    /// Excess funding must not authorize early reclaim when the
    /// current cost fits the new cap, even after the previous-cap window ends.
    function check_cost_fit_blocks_early_reclaim(uint64 shares, uint64 excess) public {
        vm.assume(shares > 0 && excess > 0 && uint256(shares) + excess <= type(uint64).max);
        _assumeGenesisCost(shares);
        _assumeUnitScalingSplits(shares, excess);
        uint64 funded = shares + excess;
        _depositFunded(shares, funded);
        _tacCap(shares);
        vm.warp(T0 + 1 hours);
        try chain.reclaim(TAC_ASSET, shares, funded, bytes32(0), address(this)) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4 && bytes4(reason) == TacitBlocksV2.TooSoon.selector);
        }
        assert(chain.pendingIn(TAC_ASSET) == funded);
        assert(chain.totalOwed(TAC_ASSET) == 0);
        _landFunded(shares, funded);
        assert(chain.inChain(TAC_ASSET) == shares);
        assert(chain.totalOwed(TAC_ASSET) == 0);
        assert(tac.balanceOf(address(this)) == uint256(excess) * UNIT);
    }

    /// The old cap protects a pending deposit until TIME_WINDOW after its
    /// change; exactly at the boundary the lower current cap permits reclaim.
    function check_previous_cap_reclaim_boundary(uint64 shares) public {
        vm.assume(shares > 0);
        _deposit(shares);
        _tacCap(shares - 1);
        try chain.reclaim(TAC_ASSET, shares, shares, bytes32(0), address(this)) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4 && bytes4(reason) == TacitBlocksV2.TooSoon.selector);
        }
        assert(chain.pendingIn(TAC_ASSET) == shares);
        vm.warp(T0 + 1 hours);
        chain.reclaim(TAC_ASSET, shares, shares, bytes32(0), address(this));
        assert(chain.pendingIn(TAC_ASSET) == 0);
        assert(tac.balanceOf(address(this)) == uint256(shares) * UNIT);
    }

    /// The current-chain commitment is the only key bind looks up. This tests
    /// the actual ABI/Keccak call and an explicit noncollision premise; owner
    /// hashing is the stub boundary declared above.
    function check_bind_chain_id_domain(uint64 otherChainId) public {
        vm.assume(uint256(otherChainId) != block.chainid);
        bytes32 bindKey = bytes32(uint256(11));
        bytes32 nullifierKey = bytes32(uint256(22));
        bytes32 foreign = keccak256(abi.encode(uint256(otherChainId), address(chain), bindKey, nullifierKey, PAYEE));
        bytes32 current = keccak256(abi.encode(block.chainid, address(chain), bindKey, nullifierKey, PAYEE));
        vm.assume(foreign != current);
        chain.commit(foreign);
        chain.force(new bytes(65));
        vm.warp(T0 + chain.FORCE_DELAY() + EXODUS_AFTER);
        chain.freeze(_snapshot(0, 0, 0), 0);
        try chain.bind(bindKey, nullifierKey, PAYEE) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4 && bytes4(reason) == TacitBlocksV2.TooSoon.selector);
        }
        chain.commit(current);
        vm.warp(block.timestamp + 1 hours);
        chain.bind(bindKey, nullifierKey, PAYEE);
        bytes32 owner = keccak256(abi.encode(bindKey, nullifierKey));
        (address destination,,) = chain.bindings(owner);
        assert(destination == PAYEE);
    }
}
