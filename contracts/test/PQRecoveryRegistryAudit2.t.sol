// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import "forge-std/Test.sol";
import {PQRecoveryRegistry} from "../src/PQRecoveryRegistry.sol";

// Typical "storage owner" 7702 delegate / proxy wallet: isValidSignature = ecrecover(hash,sig) == owner.
contract NaiveOwnerWallet {
    address public owner; // unset until initialize()
    function initialize(address o) external { require(owner == address(0)); owner = o; }
    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(sig[0:64], (bytes32, bytes32));
        uint8 v = uint8(sig[64]);
        return ecrecover(h, v, r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

contract Bomb {
    fallback() external {
        assembly { return(0, 600000) }
    }
}

contract Echo {
    fallback(bytes calldata d) external returns (bytes memory) { return d; }
}

contract Yes {
    fallback() external {
        assembly { mstore(0, shl(224, 0x1626ba7e)) return(0, 32) }
    }
}

contract Audit2Test is Test {
    PQRecoveryRegistry reg;
    uint256 constant PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80; // anvil #0
    uint256 constant N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;

    function setUp() public { reg = new PQRecoveryRegistry(); }

    function _digest(PQRecoveryRegistry r, address a, uint8 alg, bytes32 c, bytes32 rh, uint256 dl)
        internal view returns (bytes32)
    {
        bytes32 sh = keccak256(abi.encode(r.REGISTER_TYPEHASH(), a, alg, c, rh, dl));
        return keccak256(abi.encodePacked("\x19\x01", r.domainSeparator(), sh));
    }

    function _sig(uint256 pk, bytes32 d) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, d);
        return abi.encodePacked(r, s, v);
    }

    // ---- test vector, also cross-checked against forge's own EIP-712 JSON hasher ----
    function test_vector() public {
        address va = 0x0000000000002128fD14004c9f5EA831e93f2022;
        vm.chainId(1);
        vm.etch(va, address(reg).code);
        PQRecoveryRegistry r = PQRecoveryRegistry(va);
        address acct = vm.addr(PK);
        bytes32 c = bytes32(uint256(1));
        bytes32 rh = bytes32(uint256(2));
        uint256 dl = 2000000000;
        bytes32 sh = keccak256(abi.encode(r.REGISTER_TYPEHASH(), acct, uint8(1), c, rh, dl));
        bytes32 d = _digest(r, acct, 1, c, rh, dl);
        string memory json = string.concat(
            '{"types":{"EIP712Domain":[{"name":"name","type":"string"},{"name":"version","type":"string"},',
            '{"name":"chainId","type":"uint256"},{"name":"verifyingContract","type":"address"}],',
            '"Register":[{"name":"account","type":"address"},{"name":"alg","type":"uint8"},',
            '{"name":"commitment","type":"bytes32"},{"name":"rotationHash","type":"bytes32"},',
            '{"name":"deadline","type":"uint256"}]},"primaryType":"Register",',
            '"domain":{"name":"PQRecoveryRegistry","version":"1","chainId":1,',
            '"verifyingContract":"0x0000000000002128fD14004c9f5EA831e93f2022"},',
            '"message":{"account":"', vm.toString(acct), '","alg":1,',
            '"commitment":"0x0000000000000000000000000000000000000000000000000000000000000001",',
            '"rotationHash":"0x0000000000000000000000000000000000000000000000000000000000000002",',
            '"deadline":2000000000}}'
        );
        assertEq(vm.eip712HashTypedData(json), d, "digest != EIP-712 typed data hash");
        bytes memory sig = _sig(PK, d);
        emit log_named_address("account", acct);
        emit log_named_bytes32("typehash", r.REGISTER_TYPEHASH());
        emit log_named_bytes32("structHash", sh);
        emit log_named_bytes32("domainSeparator", r.domainSeparator());
        emit log_named_bytes32("digest", d);
        emit log_named_bytes("signature", sig);
        vm.warp(1999999999);
        r.registerFor(acct, 1, c, rh, dl, sig);
        assertEq(r.entryOf(acct).commitment, c);
    }

    // ---- deadline boundary: == timestamp accepted, +1 rejected ----
    function test_deadlineBoundary() public {
        address a = vm.addr(PK);
        vm.warp(1000);
        uint256 dl = 1000;
        bytes memory s = _sig(PK, _digest(reg, a, 1, bytes32(uint256(1)), 0, dl));
        vm.warp(1001);
        vm.expectRevert(PQRecoveryRegistry.BadDeadline.selector);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, dl, s);
        vm.warp(dl);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, dl, s);
    }

    // ---- v=0/1 and EIP-2098 64-byte signatures are refused for EOAs (client must normalize) ----
    function test_vZeroOneAndCompactRefused() public {
        address a = vm.addr(PK);
        bytes32 d = _digest(reg, a, 1, bytes32(uint256(1)), 0, block.timestamp);
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PK, d);
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, abi.encodePacked(r, s, v - 27));
        bytes32 vs = bytes32(uint256(s) | (uint256(v - 27) << 255));
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, abi.encodePacked(r, vs));
    }

    // ---- signature for account A cannot register B, nor be used after A registered ----
    function test_crossAccountReplay() public {
        address a = vm.addr(PK);
        address b = vm.addr(PK + 1);
        bytes memory s = _sig(PK, _digest(reg, a, 1, bytes32(uint256(1)), 0, block.timestamp));
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(b, 1, bytes32(uint256(1)), 0, block.timestamp, s);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, s);
        vm.expectRevert(PQRecoveryRegistry.AlreadyRegistered.selector);
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, s);
    }

    // ---- precompile / empty / zero addresses ----
    function test_precompileAndZero() public {
        bytes memory junk = new bytes(65);
        for (uint160 i = 0; i <= 0x11; i++) {
            vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
            reg.registerFor(address(i), 1, bytes32(uint256(1)), 0, block.timestamp, junk);
        }
    }

    // ---- echo fallback cannot fake the magic word ----
    function test_echoFallbackRefused() public {
        Echo e = new Echo();
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(address(e), 1, bytes32(uint256(1)), 0, block.timestamp, "");
    }

    // ---- a "yes to everything" contract: anyone can set its entry (only that contract's own problem) ----
    function test_yesWalletSquattable() public {
        Yes y = new Yes();
        vm.prank(address(0xBAD));
        reg.registerFor(address(y), 1, bytes32(uint256(0xBAD)), 0, block.timestamp, "");
        assertEq(reg.entryOf(address(y)).commitment, bytes32(uint256(0xBAD)));
    }

    // ---- returnbomb: costs only the submitter, state unchanged ----
    function test_returnBomb() public {
        Bomb b = new Bomb();
        uint256 g = gasleft();
        try reg.registerFor{gas: 5_000_000}(address(b), 1, bytes32(uint256(1)), 0, block.timestamp, "") {
            revert("should fail");
        } catch {}
        emit log_named_uint("gas burned by 600kB returnbomb", g - gasleft());
        assertEq(reg.entryOf(address(b)).registeredAt, 0);
    }

    // ---- gas-starved 1271: reverts whole tx, never registers ----
    function test_gasStarved1271() public {
        NaiveOwnerWallet w = new NaiveOwnerWallet();
        address o = vm.addr(PK);
        w.initialize(o);
        bytes memory s = _sig(PK, _digest(reg, address(w), 1, bytes32(uint256(1)), 0, block.timestamp));
        try reg.registerFor{gas: 30_000}(address(w), 1, bytes32(uint256(1)), 0, block.timestamp, s) {
            revert("should fail");
        } catch {}
        assertEq(reg.entryOf(address(w)).registeredAt, 0);
        reg.registerFor(address(w), 1, bytes32(uint256(1)), 0, block.timestamp, s);
    }

    // ---- 7702 EOA, ECDSA branch (needs --evm-version prague) ----
    function test_7702_ecdsaBranch() public {
        NaiveOwnerWallet impl = new NaiveOwnerWallet();
        address a = vm.addr(PK);
        vm.signAndAttachDelegation(address(impl), PK);
        assertEq(a.code.length, 23);
        bytes memory s = _sig(PK, _digest(reg, a, 1, bytes32(uint256(1)), 0, block.timestamp));
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, s);
        assertEq(reg.entryOf(a).commitment, bytes32(uint256(1)));
    }

    // ---- 7702 EOA delegated to a storage-owner wallet not yet initialized:
    //      a garbage signature recovers to 0 == owner(0), anyone squats the EOA's entry forever ----
    function test_7702_uninitDelegateSquat_blocked() public {
        NaiveOwnerWallet impl = new NaiveOwnerWallet();
        address a = vm.addr(PK);
        vm.signAndAttachDelegation(address(impl), PK);
        bytes memory garbage = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(1)), uint8(29)); // ecrecover -> 0
        // Fixed: a 7702 EOA's delegate never speaks for it through ERC-1271.
        vm.prank(address(0xBAD));
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(a, 1, bytes32(uint256(0xBAD)), keccak256("attacker"), block.timestamp, garbage);
        assertEq(reg.entryOf(a).registeredAt, 0);
    }

    // ---- a leaked, never-used signature front-runs the owner's changed-mind register ----
    function test_staleLongSignature_refused() public {
        address a = vm.addr(PK);
        uint256 dl = block.timestamp + 365 days;
        bytes32 oldC = bytes32(uint256(0x01d)); // key the owner later lost / secret later leaked
        bytes32 oldRh = reg.rotationHashOf(a, keccak256("old secret"));
        bytes memory s = _sig(PK, _digest(reg, a, 1, oldC, oldRh, dl));
        bytes32 newRh = reg.rotationHashOf(a, keccak256("new secret"));
        newRh;
        vm.warp(100 days);
        // Fixed: signatures may live at most MAX_SIGNATURE_LIFETIME, so a year-long one is refused outright.
        vm.prank(address(0xBAD));
        vm.expectRevert(PQRecoveryRegistry.BadDeadline.selector);
        reg.registerFor(a, 1, oldC, oldRh, dl, s);
    }

    // ---- secret reuse across epochs (A -> B -> A) re-arms a public secret ----
    function test_secretReuseABA_blocked() public {
        address a = vm.addr(PK);
        bytes32 sA = keccak256("A");
        bytes32 sB = keccak256("B");
        bytes32 hA = reg.rotationHashOf(a, sA);
        bytes32 hB = reg.rotationHashOf(a, sB);
        vm.prank(a);
        reg.register(1, bytes32(uint256(1)), hA);
        reg.seal(reg.sealOf(a, 1, bytes32(uint256(2)), hB, sA));
        vm.warp(1 + 7 days);
        reg.rotate(a, 1, bytes32(uint256(2)), hB, sA); // sA now public
        reg.seal(reg.sealOf(a, 1, bytes32(uint256(3)), hA, sB));
        vm.warp(1 + 14 days);
        // Fixed: hA was revealed (spent) at the first rotation, so going back to it is refused.
        vm.expectRevert(PQRecoveryRegistry.BadInput.selector);
        reg.rotate(a, 1, bytes32(uint256(3)), hA, sB);
        assertTrue(reg.spent(hA));
    }

    // ---- seal at the same timestamp as the previous rotation is accepted (at == updatedAt) ----
    function test_sameTimestampSealCountsAsFresh() public {
        address a = vm.addr(PK);
        bytes32 s1 = keccak256("1");
        bytes32 s2 = keccak256("2");
        bytes32 h1 = reg.rotationHashOf(a, s1);
        vm.prank(a);
        reg.register(1, bytes32(uint256(1)), h1);
        // seal for the NEXT epoch made in the same block as registration
        reg.seal(reg.sealOf(a, 1, bytes32(uint256(5)), reg.rotationHashOf(a, s2), s1));
        vm.warp(1 + 7 days);
        reg.rotate(a, 1, bytes32(uint256(5)), reg.rotationHashOf(a, s2), s1);
    }

    // ---- entriesOf: large batch is view-only ----
    function test_entriesOfLarge() public view {
        address[] memory xs = new address[](2000);
        for (uint256 i; i < xs.length; i++) xs[i] = address(uint160(i + 1));
        PQRecoveryRegistry.Entry[] memory es = reg.entriesOf(xs);
        assertEq(es.length, 2000);
    }
}
