// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, ITurns} from "../../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../../src/TacitV2Hasher.sol";

interface R3Vm {
    function assume(bool) external;
    function warp(uint256) external;
}

interface R3Balance {
    function balanceOf(address) external view returns (uint256);
}

/// Exact-transfer mock; false-return mode checks rollback of actual contract writes.
contract R3Token {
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
contract R3AcceptVerifier {
    function verify(bytes calldata, bytes calldata) external pure returns (bool) { return true; }
}
contract R3NoLeader {
    function turn() external pure returns (address) { return address(0); }
}
/// Owner authentication is a stub boundary; this only makes successful bind
/// control flow observable after its real commitment-domain and delay checks.
contract R5OwnerHasherStub {
    function ownerOf(bytes32 bindKey, bytes32 nullifierKey) external pure returns (bytes32) {
        return keccak256(abi.encode(bindKey, nullifierKey));
    }
}

/// Compile against production TacitBlocksV2, not a hand-copied contract model.
/// No storage-slot seeding or stale runtime fixture is used: preconditions are
/// reached through actual deposits, force and land calls. Halmos/Kontrol runs
/// remain the user's next gate; compiling this harness is not a symbolic proof.
contract TacitRound3Solvency {
    R3Vm constant vm = R3Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 constant TAC_ASSET = bytes32(uint256(2));
    bytes32 constant VK = bytes32(uint256(0x1234));
    uint256 constant UNIT = 1e10;
    uint256 constant T0 = 1800000000;
    address constant PAYEE = address(0xBEEF);
    TacitBlocksV2 chain;
    R3Token tac;

    function setUp() public {
        vm.warp(T0);
        tac = new R3Token();
        R3Token dai = new R3Token();
        R3Token wst = new R3Token();
        address[] memory verifiers = new address[](1);
        verifiers[0] = address(new R3AcceptVerifier());
        uint256[4] memory caps;
        for (uint256 i; i < 4; ++i) caps[i] = type(uint256).max;
        chain = new TacitBlocksV2(verifiers, address(this), VK,
            ITurns(address(new R3NoLeader())), 0, 1 hours,
            address(tac), address(dai), address(wst), bytes32(uint256(1)),
            caps, bytes32(0), ITacitV2Hasher(address(new R5OwnerHasherStub())), 65, 0);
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
    /// corollary `Tacit.ContractDelta.sourceCost_genesis_eq_shares` (`sourceCost <0, 0> asset shares = shares`), commit dfc1395d3,
    /// branch fv/cost-genesis-lemma. It is a theorem, so assuming it removes no real input; what this call checks instead of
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

    /// CurrencySolvency.switch_exact_active_backing / switch_preserves_old_book.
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
        assert(R3Balance(replacement).balanceOf(address(chain)) == liabilities);
        assert(_liabilities() == liabilities);
        assert(chain.pendingIn(TAC_ASSET) == 0);
        try chain.switchTac() { assert(false); } catch { }
    }

    /// CurrencySolvency.switch_never_mints_for_pending.
    function check_switch_refuses_pending(uint64 units) public {
        vm.assume(units > 0);
        _deposit(units);
        uint256 cash = tac.balanceOf(address(chain));
        try chain.switchTac() { assert(false); } catch { }
        assert(chain.tacToken() == address(tac));
        assert(chain.pendingIn(TAC_ASSET) == units);
        assert(tac.balanceOf(address(chain)) == cash);
    }

    /// EntryPoints.failed_transfer_rolls_back, and a successful retry to avoid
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

    /// EntryPoints.landCall_keeps_solvency and currency-preserving payout bound.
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

    /// A young new queue head still prevents freeze because of its age.
    /// This deliberately does not assert the retired landing-inactivity rule.
    function check_young_queue_after_skip_delays_freeze(uint32 elapsed) public {
        vm.assume(elapsed < 30 days);
        chain.force(new bytes(65));
        vm.warp(T0 + 7 days + 1 hours);
        chain.force(new bytes(65));
        uint256 landedAt = block.timestamp;
        _land("", new address[](0), "", 0, 0, 1, 1);
        assert(chain.lastLanded() == landedAt);
        assert(chain.queueDone() < chain.queued());
        vm.warp(landedAt + elapsed);
        try chain.freeze(_snapshot(0, 0, 1)) { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.NotStuck.selector);
        }
        assert(!chain.frozen());
    }

    /// EntryPoints.unserved_queue_deadline_suffices: an actual recent landing
    /// can leave an old queue item behind the 16-entry work cap. At its exact
    /// deadline freeze succeeds against the accepted state despite lastLanded.
    function check_recent_landing_does_not_postpone_exodus() public {
        for (uint256 i; i < 17; ++i) chain.force(new bytes(65));
        vm.warp(T0 + 1 hours + 30 days);
        _land("", new address[](0), "", 0, 0, 16, 0);
        assert(chain.lastLanded() == block.timestamp);
        assert(chain.queueDone() == 16 && chain.queued() == 17);
        assert(chain.queuedAt(16) + chain.FORCE_DELAY() + chain.EXODUS_AFTER() == block.timestamp);
        chain.freeze(_snapshot(0, 0, 16));
        assert(chain.frozen());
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

    /// fea9b022: excess funding must not authorize early reclaim when the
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
        vm.warp(T0 + 1 hours + 30 days);
        chain.freeze(_snapshot(0, 0, 0));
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
