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
contract R3UnusedHasher { }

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
            caps, bytes32(0), ITacitV2Hasher(address(new R3UnusedHasher())), 65);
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
        w[1] = sha256(abi.encode(w[0], chain.height() + 1));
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
        _credit(units, exitUnits);
        uint256 amount = uint256(exitUnits) * UNIT;
        uint256 cash = tac.balanceOf(address(chain));
        tac.setRefuse(true);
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
        _deposit(units);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        tac.mint(address(chain), donation);
        _landDeposit(units);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        _credit(units, exitUnits);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        chain.withdraw(TAC_ASSET, PAYEE);
        assert(_liabilities() <= tac.balanceOf(address(chain)));
        assert(tac.balanceOf(PAYEE) == uint256(exitUnits) * UNIT);
    }

    /// EntryPoints.skip_only_landing_shuts_exodus. A fresh second queue item
    /// ensures the test does not rely solely on the queue becoming empty.
    function check_skip_only_landing_shuts_exodus(uint32 elapsed) public {
        vm.assume(elapsed < 30 days);
        chain.force(new bytes(65));
        vm.warp(T0 + 7 days + 1 hours);
        chain.force(new bytes(65));
        uint256 landedAt = block.timestamp;
        _land("", new address[](0), "", 0, 0, 1, 1);
        assert(chain.lastLanded() == landedAt);
        assert(chain.queueDone() < chain.queued());
        assert(chain.inChain(TAC_ASSET) == 0 && chain.totalOwed(TAC_ASSET) == 0);
        vm.warp(landedAt + elapsed);
        try chain.freeze("") { assert(false); }
        catch (bytes memory reason) {
            assert(reason.length == 4);
            assert(bytes4(reason) == TacitBlocksV2.NotStuck.selector);
        }
        assert(!chain.frozen());
    }
}
