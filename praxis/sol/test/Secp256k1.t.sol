// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Secp256k1} from "../src/Secp256k1.sol";

interface Vm {
    function createWallet(uint256) external returns (Wallet memory);
}

struct Wallet {
    address addr;
    uint256 publicKeyX;
    uint256 publicKeyY;
    uint256 privateKey;
}

/// `Secp256k1.isTweak`: the key a lock's shares add up to is the taproot output key, compared as a whole point.
contract Secp256k1Test {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    uint256 constant N = Secp256k1.N;
    uint256 constant P = Secp256k1.P;

    event log_named_uint(string key, uint256 value);

    /// the k whose k·G − S has these low address bits (`test_a_key_found_by_matching_addresses_is_not_a_tweak`)
    mapping(uint256 => uint256) byAddress;

    // ---- what the old check was, kept here to measure and to show what it could not tell apart ----

    /// the address of t·G, as `ecrecover` gives it: r⁻¹(s·R − z·G) with R = G, z = 1 and s = 1 + t·Gx
    function oldMulGAddr(uint256 t) internal pure returns (address a) {
        uint256 s = addmod(mulmod(t % N, Secp256k1.GX, N), 1, N);
        a = ecrecover(bytes32(uint256(1)), 27, bytes32(Secp256k1.GX), bytes32(s));
        require(a != address(0));
    }

    /// `isTweak` as it was: Q − P and t·G compared by the low `bits` of their addresses (160 bits is all an address has)
    function oldIsTweak(uint256 px, uint256 outputKey, uint256 bits) internal view returns (bool) {
        uint256 py = Secp256k1.lift(px, false);
        uint256 t = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(px)));
        if (t >= N) return false;
        uint256 mask = (uint256(1) << bits) - 1;
        uint256 tg = uint160(oldMulGAddr(t)) & mask;
        for (uint256 odd; odd < 2; ++odd) {
            uint256 qy = Secp256k1.lift(outputKey, odd == 1);
            if (outputKey == px) return false;
            (uint256 dx, uint256 dy) = Secp256k1.add(outputKey, qy, px, P - py);
            if (uint160(Secp256k1.addr(dx, dy)) & mask == tg) return true;
        }
        return false;
    }

    // ---- keys ----

    function point(uint256 d) internal returns (uint256 x, uint256 y) {
        Wallet memory w = vm.createWallet(d);
        return (w.publicKeyX, w.publicKeyY);
    }

    /// the internal key's x and the output key x(lift_x(P) + H_TapTweak(x(P))·G) for the scalar d, with the output
    /// point's y
    function tweaked(uint256 d) internal returns (uint256 px, uint256 outputKey, uint256 qy) {
        (uint256 x, uint256 y) = point(d);
        if (y & 1 == 1) d = N - d;
        uint256 t = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(x)));
        (outputKey, qy) = point(addmod(d, t, N));
        px = x;
    }

    function scalarOf(uint256 i) internal pure returns (uint256) {
        return uint256(keccak256(abi.encode("tweak", i))) % N;
    }

    function test_the_tweak_is_taken_whichever_way_the_output_key_leans() public {
        uint256 odd;
        uint256 even;
        for (uint256 i = 1; i <= 24; ++i) {
            (uint256 px, uint256 key, uint256 qy) = tweaked(scalarOf(i));
            require(Secp256k1.isTweak(px, key), "the tweak of a key is its output key");
            if (qy & 1 == 1) ++odd;
            else ++even;
            // the same point tweaked once more, the internal key, and another key's output key are not
            (uint256 other, uint256 otherKey,) = tweaked(scalarOf(i + 1000));
            require(!Secp256k1.isTweak(px, otherKey), "another key's output key");
            require(!Secp256k1.isTweak(px, px), "the internal key is not its own output key");
            require(!Secp256k1.isTweak(other, key), "another internal key");
        }
        require(odd != 0 && even != 0, "both parities were exercised");
    }

    function test_one_step_from_the_tweak_is_not_the_tweak() public {
        (uint256 px,,) = tweaked(scalarOf(7));
        uint256 t = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(px)));
        uint256 d = scalarOf(7);
        (, uint256 y) = point(d);
        if (y & 1 == 1) d = N - d;
        // x(P + (t + 1)·G) and x(P + (t − 1)·G): one generator off
        (uint256 up,) = point(addmod(addmod(d, t, N), 1, N));
        (uint256 down,) = point(addmod(addmod(d, t, N), N - 1, N));
        require(!Secp256k1.isTweak(px, up) && !Secp256k1.isTweak(px, down), "off by one generator");
    }

    function test_a_point_is_t_times_g_only_exactly() public {
        uint256 t = scalarOf(3);
        (uint256 x, uint256 y) = point(t);
        require(Secp256k1.isMulG(x, y, t), "t times g");
        require(!Secp256k1.isMulG(x, P - y, t), "its negation");
        require(!Secp256k1.isMulG(x, y, t + 1), "another scalar");
        require(!Secp256k1.isMulG(x, y, 0) && !Secp256k1.isMulG(x, y, N), "no scalar");
        // a point off the curve is never taken for an answer, which is what ecrecover says of it too
        require(!Secp256k1.isMulG(x, y ^ 2, t), "off the curve");
        require(!Secp256k1.isMulG(0, 0, t) && !Secp256k1.isMulG(N, y, t), "x out of range");
        (uint256 gx, uint256 gy) = (Secp256k1.GX, Secp256k1.GY);
        require(Secp256k1.isMulG(gx, gy, 1) && !Secp256k1.isMulG(gx, gy, 2), "g");
    }

    // ---- what the old check could not tell apart ----

    /// The old check compared the addresses of Q − P and t·G. A maker who shares last sees S, the sum of the others'
    /// points, and picks d: P = S + d·G, so t = H(x(P)) depends on d alone. Taking Q = (k + d)·G makes Q − P = k·G − S,
    /// which depends on k alone, and Q is a key whose scalar is known to that maker. So any k and d whose two addresses
    /// agree forge an output key. With a whole address that is 2⁸⁰ work (two lists, not one); here the old check is
    /// cut to 22 bits to do it in a test, and then the key is found in a few seconds. The new check does not read an
    /// address, so the same key is refused however long it was searched for.
    function test_a_key_found_by_matching_addresses_is_not_a_tweak() public {
        uint256 bits = 22;
        uint256 mask = (uint256(1) << bits) - 1;
        (uint256 sx, uint256 sy) = point(scalarOf(11));
        // by k: the low bits of the address of k·G − S
        uint256 listed = 6000;
        for (uint256 k = 1; k <= listed; ++k) {
            (uint256 kx, uint256 ky) = point(k);
            (uint256 ax, uint256 ay) = Secp256k1.add(kx, ky, sx, P - sy);
            uint256 a = uint160(Secp256k1.addr(ax, ay)) & mask;
            if (byAddress[a] == 0) byAddress[a] = k;
        }
        // by d: the address of t·G, for the d with P = S + d·G of even y (the other half would take k·G + S)
        uint256 found;
        uint256 foundK;
        uint256 foundX;
        for (uint256 d = listed + 1; d <= listed + 20_000 && found == 0; ++d) {
            (uint256 dx, uint256 dy) = point(d);
            (uint256 px, uint256 py) = Secp256k1.add(sx, sy, dx, dy);
            if (py & 1 == 1) continue;
            uint256 t = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(px)));
            if (t >= N) continue;
            uint256 k = byAddress[uint160(oldMulGAddr(t)) & mask];
            if (k != 0) {
                found = d;
                foundK = k;
                foundX = px;
            }
        }
        require(found != 0, "an address match was found");
        // the key the maker holds the scalar of: (k + d)·G
        uint256 q = addmod(foundK, found, N);
        (uint256 forged,) = point(q);
        require(oldIsTweak(foundX, forged, bits), "the cut-down check takes it");
        require(!oldIsTweak(foundX, forged, 160), "and a whole address does not, at this work");
        require(!Secp256k1.isTweak(foundX, forged), "the pool's check does not");
        // the honest key for the same internal key is still taken
        uint256 h = uint256(Secp256k1.tagged("TapTweak", abi.encodePacked(foundX)));
        uint256 internalScalar = addmod(found, scalarOf(11), N);
        (uint256 honest,) = point(addmod(internalScalar, h, N));
        require(Secp256k1.isTweak(foundX, honest), "the honest output key");
    }

    // ---- cost ----

    function test_the_gas_of_the_check() public {
        (uint256 px, uint256 key,) = tweaked(scalarOf(5));
        uint256 g = gasleft();
        bool a = oldIsTweak(px, key, 160);
        uint256 before_ = g - gasleft();
        g = gasleft();
        bool b = Secp256k1.isTweak(px, key);
        uint256 after_ = g - gasleft();
        require(a && b, "both take the honest key");
        emit log_named_uint("old isTweak gas", before_);
        emit log_named_uint("new isTweak gas", after_);
    }
}
