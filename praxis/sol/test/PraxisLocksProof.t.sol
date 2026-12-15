// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";

interface Vm {
    function expectRevert(bytes4) external;
}

contract RootRelay {
    bytes32 public root;

    function set(bytes32 r) external {
        root = r;
    }

    function advanceTip(bytes calldata) external {}

    function verifyBlock(bytes calldata, uint256, uint256) external view returns (bytes32) {
        return root;
    }
}

/// checks on a payment's proof
contract PraxisLocksProofTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    bytes constant COINBASE = hex"01000000010000000000000000000000000000000000000000000000000000000000000000ffffffff0451010151ffffffff0100f2052a01000000015100000000";
    bytes32 constant KEY = keccak256("lock");
    RootRelay relay = new RootRelay();
    PraxisLocks locks;
    bytes payment;
    bytes32 prefix = keccak256("node");

    function setUp() public {
        locks = new PraxisLocks(ISignetRelay(address(relay)), 6, 0, address(this));
        locks.reserve(KEY);
        payment = abi.encodePacked(
            hex"01000000", hex"01", keccak256("coin"), hex"00000000", hex"00", hex"ffffffff",
            hex"02", hex"00e1f50500000000", hex"225120", KEY,
            hex"0000000000000000", hex"1c6a1a", bytes6("PXMINT"), address(0xBEEF), hex"00000000"
        );
        relay.set(h(abi.encodePacked(h(COINBASE), h(abi.encodePacked(prefix, h(payment))))));
    }

    function h(bytes memory b) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(b)));
    }

    function show(bytes32[] memory path, bytes memory cb, bytes32[] memory cbPath) internal {
        locks.show(KEY, "", new bytes(7 * 80), 100, payment, abi.encode(path, cb, cbPath), 3, 0);
    }

    function test_a_payment_beside_the_coinbase_is_shown() public {
        relay.set(h(abi.encodePacked(h(COINBASE), h(payment))));
        bytes32[] memory p = new bytes32[](1);
        bytes32[] memory c = new bytes32[](1);
        p[0] = h(COINBASE);
        c[0] = h(payment);
        locks.show(KEY, "", new bytes(7 * 80), 100, payment, abi.encode(p, COINBASE, c), 1, 0);
    }

    function other() internal view returns (bytes32[] memory p) {
        p = new bytes32[](2);
        p[0] = prefix;
        p[1] = h(COINBASE);
    }

    function test_proof_case_one() public {
        bytes32[] memory c = new bytes32[](1);
        c[0] = h(abi.encodePacked(prefix, h(payment)));
        bytes32[] memory path_ = other();
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        show(path_, COINBASE, c);
    }

    function test_proof_case_two() public {
        bytes32[] memory c = new bytes32[](2);
        c[0] = bytes32(0);
        c[1] = h(abi.encodePacked(prefix, h(payment)));
        bytes32[] memory path_ = other();
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        show(path_, COINBASE, c);
    }

    function test_proof_case_three() public {
        bytes32[] memory c = new bytes32[](2);
        bytes32[] memory path_ = other();
        bytes memory node = abi.encodePacked(h(COINBASE), bytes32(0));
        vm.expectRevert(PraxisLocks.BadTx.selector);
        show(path_, node, c);
    }
}
