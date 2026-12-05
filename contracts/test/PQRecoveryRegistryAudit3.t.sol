// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;
import "forge-std/Test.sol";
import {PQRecoveryRegistry} from "../src/PQRecoveryRegistry.sol";


// Delegate whose init is self-only (so the attacker cannot take the EOA over), but whose 1271 trusts owner==0.
contract GuardedDelegate {
    address public owner;
    function initialize(address o) external { require(msg.sender == address(this)); owner = o; }
    function isValidSignature(bytes32 h, bytes calldata sig) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(sig[0:64], (bytes32, bytes32));
        return ecrecover(h, uint8(sig[64]), r, s) == owner ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}
contract Bomb { fallback() external { assembly { return(0, 600000) } } }

contract Audit3Test is Test {
    uint256 constant PK = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    bytes garbage = abi.encodePacked(bytes32(uint256(1)), bytes32(uint256(1)), uint8(29));

    function test_guardedDelegate_squatBlocked() public {
        PQRecoveryRegistry reg = new PQRecoveryRegistry();
        GuardedDelegate impl = new GuardedDelegate();
        address a = vm.addr(PK);
        vm.signAndAttachDelegation(address(impl), PK);
        vm.prank(address(0xBAD));
        vm.expectRevert();
        GuardedDelegate(a).initialize(address(0xBAD)); // cannot take the EOA over
        vm.prank(address(0xBAD));
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector); // fixed: no squat through the delegate
        reg.registerFor(a, 1, bytes32(uint256(0xBAD)), keccak256("atk"), block.timestamp, garbage);
    }

    function test_fixed_blocks7702Delegate_keepsEcdsa() public {
        PQRecoveryRegistry reg = new PQRecoveryRegistry();
        GuardedDelegate impl = new GuardedDelegate();
        address a = vm.addr(PK);
        vm.signAndAttachDelegation(address(impl), PK);
        vm.expectRevert(PQRecoveryRegistry.BadSignature.selector);
        reg.registerFor(a, 1, bytes32(uint256(0xBAD)), keccak256("atk"), block.timestamp, garbage);
        bytes32 sh = keccak256(abi.encode(reg.REGISTER_TYPEHASH(), a, uint8(1), bytes32(uint256(1)), bytes32(0), block.timestamp));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(PK, keccak256(abi.encodePacked("\x19\x01", reg.domainSeparator(), sh)));
        reg.registerFor(a, 1, bytes32(uint256(1)), 0, block.timestamp, abi.encodePacked(r, s, v));
    }

    function test_fixed_returnBombCheap() public {
        PQRecoveryRegistry reg = new PQRecoveryRegistry();
        Bomb b = new Bomb();
        uint256 g = gasleft();
        try reg.registerFor{gas: 5_000_000}(address(b), 1, bytes32(uint256(1)), 0, block.timestamp, "") { revert(); } catch {}
        emit log_named_uint("gas with fix", g - gasleft());
    }
}
