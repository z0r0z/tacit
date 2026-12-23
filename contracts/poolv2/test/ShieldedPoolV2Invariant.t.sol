// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ShieldedPoolV2, IPoolV2Verifier, IPoolV2Hasher} from "../src/ShieldedPoolV2.sol";
import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {HasherStack} from "./HasherStack.sol";
import {MockToken, FlagVerifier} from "./PoolV2Mocks.sol";

/// Stateful fuzzing (not proof) of ShieldedPoolV2's own accounting, in the style of Starfish V2's PeripheryAdversarial:
/// each action predicts its outcome, and the first property it sees broken is recorded in `broken` for the invariants.
/// The verifier says yes to anything (FlagVerifier), so the handler is the circuit: its honest spends conserve value.
/// Its dishonest ones (double spends, overdraws, a spend past held) must be refused by the contract alone.
contract PoolHandler is Test {
    uint256 constant R = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    struct Note {
        uint256 asset;
        uint64 v;
        uint256 nf;
        bool spent;
    }

    ShieldedPoolV2 public pool;
    MockToken public token;
    Note[] public notes;
    bytes32 public broken;
    string public why;
    uint256 public inserts;
    uint256 public donatedEth;
    uint256 nonce;
    address[3] actors = [address(0xA1), address(0xA2), address(0xA3)];

    constructor(ShieldedPoolV2 p, MockToken t) {
        (pool, token) = (p, t);
        for (uint256 i; i < 3; ++i) {
            vm.deal(actors[i], 1e9 ether);
            t.mint(actors[i], 1e40);
            vm.prank(actors[i]);
            t.approve(address(p), type(uint256).max);
        }
    }

    function _break(bytes32 p, string memory w) internal {
        if (broken == 0) (broken, why) = (p, w);
    }

    function notesLength() external view returns (uint256) {
        return notes.length;
    }

    function _fresh() internal returns (uint256) {
        return uint256(keccak256(abi.encode(++nonce))) % (R - 1) + 1;
    }

    function _assetOf(uint256 seed) internal pure returns (uint256) {
        return seed % 2 == 0 ? ETH : TXBTC;
    }

    // ─────────── actions ───────────

    function shield(uint256 actorSeed, uint256 assetSeed, uint64 units, uint256 inner) external {
        address who = actors[actorSeed % 3];
        uint256 asset = _assetOf(assetSeed);
        units = uint64(bound(units, 1, 3e9));
        inner = inner % R;
        bool fits = true; // no cap: the actors are funded far past anything shielded here
        vm.prank(who);
        bool ok;
        if (asset == ETH) {
            try pool.shield{value: uint256(units) * UNIT}(asset, units, inner, "") {
                ok = true;
            } catch {}
        } else {
            try pool.shield(asset, units, inner, "") {
                ok = true;
            } catch {}
        }
        if (ok != fits) _break("shield", "a funded shield was refused");
        if (ok) {
            notes.push(Note(asset, units, _fresh(), false));
            inserts++;
        }
    }

    /// An honest spend: one or two unspent notes of one asset, value conserved across outputs, exit and fee.
    function spend(uint256 i, uint256 j, bool two, uint64 exitPart, uint64 feePart, uint64 split) external {
        if (notes.length == 0) return;
        i %= notes.length;
        if (notes[i].spent) return;
        j = _second(i, j, two);
        (ShieldedPoolV2.Transaction memory t, uint64 v0, uint64 v1) = _honest(i, j, exitPart, feePart, split);
        _submit(t, i, j, v0, v1);
    }

    /// A second note of the same asset, or none (max).
    function _second(uint256 i, uint256 j, bool two) internal view returns (uint256) {
        if (!two || notes.length < 2) return type(uint256).max;
        j %= notes.length;
        Note memory a = notes[i];
        Note memory b = notes[j];
        if (j == i || b.spent || b.asset != a.asset || uint256(a.v) + b.v > type(uint64).max) return type(uint256).max;
        return j;
    }

    function _honest(uint256 i, uint256 j, uint64 exitPart, uint64 feePart, uint64 split)
        internal
        returns (ShieldedPoolV2.Transaction memory t, uint64 v0, uint64 v1)
    {
        Note memory a = notes[i];
        uint256 total = a.v;
        t.root = pool.root();
        t.asset = a.asset;
        t.nf = [a.nf, uint256(0)];
        if (j != type(uint256).max) {
            total += notes[j].v;
            t.nf[1] = notes[j].nf;
        }
        t.exit = uint64(bound(exitPart, 0, total));
        t.fee = uint64(bound(feePart, 0, total - t.exit));
        uint256 rest = total - t.exit - t.fee;
        v0 = uint64(bound(split, 0, rest));
        v1 = uint64(rest - v0);
        if (v0 != 0) (t.out[0], t.memo0) = (_fresh(), new bytes(1152));
        if (v1 != 0) (t.out[1], t.memo1) = (_fresh(), new bytes(1152));
        if (t.exit != 0) t.recipient = actors[exitPart % 3];
        if (t.fee != 0) t.relayer = actors[feePart % 3];
    }

    function _submit(ShieldedPoolV2.Transaction memory t, uint256 i, uint256 j, uint64 v0, uint64 v1) internal {
        uint256 before = _paid(t);
        try pool.transact(t) {}
        catch {
            _break("spend", "an honest spend was refused");
            return;
        }
        if (_paid(t) - before != (uint256(t.exit) + t.fee) * UNIT) _break("payout", "exit + fee not paid exactly");
        notes[i].spent = true;
        if (j != type(uint256).max) notes[j].spent = true;
        if (v0 != 0) notes.push(Note(t.asset, v0, _fresh(), false));
        if (v1 != 0) notes.push(Note(t.asset, v1, _fresh(), false));
        if (v0 != 0 || v1 != 0) inserts++;
    }

    /// What the recipient and relayer hold together (each counted once).
    function _paid(ShieldedPoolV2.Transaction memory t) internal view returns (uint256 sum) {
        if (t.recipient != address(0)) sum += _bal(t.asset, t.recipient);
        if (t.relayer != address(0) && t.relayer != t.recipient) sum += _bal(t.asset, t.relayer);
    }

    function doubleSpend(uint256 i, uint256 slot) external {
        if (notes.length == 0) return;
        Note memory a = notes[i % notes.length];
        if (!a.spent) return;
        ShieldedPoolV2.Transaction memory t;
        t.root = pool.root();
        t.asset = a.asset;
        if (slot % 2 == 0) t.nf = [a.nf, 0];
        else t.nf = [_fresh(), a.nf];
        try pool.transact(t) {
            _break("double", "a spent nullifier was spent again");
        } catch {}
    }

    /// A "proof" for more than the pool holds of an asset (the verifier says yes): only held stands in the way.
    function overdraw(uint256 assetSeed, uint64 extra) external {
        uint256 asset = _assetOf(assetSeed);
        uint256 h = pool.held(asset);
        uint256 want = h + bound(extra, 1, 1e12);
        if (want > type(uint64).max) return;
        ShieldedPoolV2.Transaction memory t;
        t.root = pool.root();
        t.asset = asset;
        t.nf = [_fresh(), 0];
        t.exit = uint64(want);
        t.recipient = actors[0];
        try pool.transact(t) {
            _break("overdraw", "an exit took more than held");
        } catch {}
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 1, 10 ether);
        vm.deal(address(pool), address(pool).balance + amount); // forced ETH (selfdestruct, coinbase)
        donatedEth += amount;
    }

    function warp(uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 1, 30 days));
    }

    function _bal(uint256 asset, address who) internal view returns (uint256) {
        return asset == ETH ? who.balance : token.balanceOf(who);
    }
}

contract ShieldedPoolV2InvariantTest is Test {
    uint256 constant ETH = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34; // v1's tETH id (deployments/1.json tethBitcoinId)
    uint256 constant TXBTC = 5;
    uint256 constant UNIT = 1e10;

    ShieldedPoolV2 pool;
    MockToken token;
    PoolHandler h;

    function setUp() public {
        token = new MockToken();
        ShieldedPoolV2.AssetConfig[] memory cfg = new ShieldedPoolV2.AssetConfig[](2);
        cfg[0] = ShieldedPoolV2.AssetConfig(ETH, address(0), UNIT);
        cfg[1] = ShieldedPoolV2.AssetConfig(TXBTC, address(token), UNIT);
        pool = new ShieldedPoolV2(
            IPoolV2Verifier(address(new FlagVerifier())), IPoolV2Hasher(address(HasherStack.make())), cfg
        );
        h = new PoolHandler(pool, token);
        targetContract(address(h));
    }

    function invariant_nothingBroken() public view {
        assertEq(h.broken(), bytes32(0), h.why());
    }

    function invariant_heldIsTheNotes() public view {
        uint256 eth;
        uint256 btc;
        uint256 n = h.notesLength();
        for (uint256 i; i < n; ++i) {
            (uint256 asset, uint64 v, uint256 nf, bool spent) = h.notes(i);
            if (!spent) {
                if (asset == ETH) eth += v;
                else btc += v;
            }
            assertEq(pool.spent(nf), spent, "nullifier state = note state");
        }
        assertEq(pool.held(ETH), eth);
        assertEq(pool.held(TXBTC), btc);
    }

    function invariant_solvent() public view {
        assertEq(address(pool).balance, pool.held(ETH) * UNIT + h.donatedEth());
        assertEq(token.balanceOf(address(pool)), pool.held(TXBTC) * UNIT);
    }

    function invariant_tree() public view {
        assertEq(pool.nextIndex(), 2 * h.inserts());
        assertTrue(pool.knownRoot(pool.root()));
    }
}
