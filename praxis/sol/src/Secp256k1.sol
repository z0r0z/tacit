// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

/// @title Secp256k1
/// @notice The few secp256k1 checks the pool needs to take a Praxis share and list a lock: a BIP-340 proof of
/// possession, the sum of the shares' points and its BIP-341 tweak. Scalar multiplication is never done here: each
/// product is checked through `ecrecover`, which compares points by address. Square roots and inverses go through the
/// modexp precompile.
library Secp256k1 {
    uint256 internal constant P = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEFFFFFC2F;
    uint256 internal constant N = 0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141;
    uint256 internal constant GX = 0x79BE667EF9DCBBAC55A06295CE870B07029BFCDB2DCE28D959F2815B16F81798;
    uint256 internal constant GY = 0x483ADA7726A3C4655DA4FBFC0E1108A8FD17B448A68554199C47D08FFB10D4B8;

    error NotOnCurve();
    error BadPoint();

    function expmod(uint256 b, uint256 e, uint256 m) internal view returns (uint256 r) {
        (bool ok, bytes memory out) = address(5).staticcall(abi.encode(32, 32, 32, b, e, m));
        if (!ok || out.length != 32) revert BadPoint();
        r = abi.decode(out, (uint256));
    }

    /// the point with x-coordinate `x` and the given parity of y; reverts if there is none
    function lift(uint256 x, bool odd) internal view returns (uint256 y) {
        if (x >= P) revert NotOnCurve();
        uint256 c = addmod(mulmod(mulmod(x, x, P), x, P), 7, P);
        y = expmod(c, (P + 1) / 4, P);
        if (mulmod(y, y, P) != c) revert NotOnCurve();
        if ((y & 1 == 1) != odd) y = P - y;
    }

    /// the sum of two points with different x; equal x (a doubling or a point and its negation) is refused
    function add(uint256 x1, uint256 y1, uint256 x2, uint256 y2) internal view returns (uint256 x3, uint256 y3) {
        if (x1 == x2) revert BadPoint();
        uint256 l = mulmod(addmod(y2, P - y1, P), expmod(addmod(x2, P - x1, P), P - 2, P), P);
        x3 = addmod(mulmod(l, l, P), P - addmod(x1, x2, P), P);
        y3 = addmod(mulmod(l, addmod(x1, P - x3, P), P), P - y1, P);
    }

    /// the address `ecrecover` gives for a point
    function addr(uint256 x, uint256 y) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(x, y)))));
    }

    /// address of t·G. ecrecover(z, v, r, s) is r⁻¹(s·R − z·G); with R = G and z = 1 that is (s − 1)/Gx · G.
    function mulGAddr(uint256 t) internal pure returns (address a) {
        uint256 s = addmod(mulmod(t % N, GX, N), 1, N);
        if (s == 0) revert BadPoint();
        a = ecrecover(bytes32(uint256(1)), 27, bytes32(GX), bytes32(s));
        if (a == address(0)) revert BadPoint();
    }

    function tagged(string memory tag, bytes memory m) internal pure returns (bytes32) {
        bytes32 t = sha256(bytes(tag));
        return sha256(abi.encodePacked(t, t, m));
    }

    /// BIP-340: `sig` (r ‖ s) by the x-only key `px` over the 32-byte `m`. With R = P (even y) in ecrecover and
    /// z = −s·px, s' = −e·px, it returns s·G − e·P, which must be the even-y point at x = r.
    function verify(uint256 px, bytes32 m, bytes memory sig) internal view returns (bool) {
        if (sig.length != 64) return false;
        uint256 r;
        uint256 s;
        assembly {
            r := mload(add(sig, 32))
            s := mload(add(sig, 64))
        }
        // ecrecover takes the key's x as its r, so x must be below N; a key at or above it (odds ~2⁻¹²⁸) is refused
        if (px == 0 || px >= N || r >= P || s >= N) return false;
        lift(px, false);
        uint256 ry;
        uint256 c = addmod(mulmod(mulmod(r, r, P), r, P), 7, P);
        ry = expmod(c, (P + 1) / 4, P);
        if (mulmod(ry, ry, P) != c) return false;
        if (ry & 1 == 1) ry = P - ry;
        uint256 e = uint256(tagged("BIP0340/challenge", abi.encodePacked(r, px, m))) % N;
        uint256 sp = (N - mulmod(e, px, N)) % N;
        if (sp == 0) return false;
        uint256 z = (N - mulmod(s, px, N)) % N;
        address got = ecrecover(bytes32(z), 27, bytes32(px), bytes32(sp));
        return got != address(0) && got == addr(r, ry);
    }

    /// BIP-341 output key of an internal point with no script tree: x(lift_x(x(P)) + H_TapTweak(x(P))·G)
    function isTweak(uint256 px, uint256 outputKey) internal view returns (bool) {
        uint256 py = lift(px, false);
        uint256 t = uint256(tagged("TapTweak", abi.encodePacked(px)));
        if (t >= N) return false;
        address tg = mulGAddr(t);
        // Q − P must be t·G for one of the two points at x = outputKey
        for (uint256 odd; odd < 2; ++odd) {
            uint256 qy = lift(outputKey, odd == 1);
            if (outputKey == px) return false;
            (uint256 dx, uint256 dy) = add(outputKey, qy, px, P - py);
            if (addr(dx, dy) == tg) return true;
        }
        return false;
    }
}
