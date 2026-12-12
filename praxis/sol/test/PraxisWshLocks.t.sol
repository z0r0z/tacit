// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";
import {PraxisWshLocks} from "../src/PraxisWshLocks.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
}

/// stands in for the header chain: it vouches for one block
contract WshBlock is ISignetRelay {
    bytes32 public immutable root;

    constructor(bytes32 root_) {
        root = root_;
    }

    function advanceTip(bytes calldata) external {}

    function tipHeight() external pure returns (uint256) {
        return 334878;
    }

    function blockTarget(bytes32) external pure returns (uint256) {
        return 1;
    }

    function verifyBlock(bytes calldata, uint256 height, uint256 confirmations) external view returns (bytes32) {
        require(height == 334878 && confirmations == 1, "relay");
        return root;
    }
}

/// signet block 334878, transaction 8de0c15a02da09c6aca6b5ce5a4589406be099aab35333c123d05ada14ee38b4
/// (display order), without its witness: output 0 pays 10,000 sats to the P2WSH script of a seed lock (praxis/pqsb/,
/// level 88), output 1 is change to a P2WPKH key
contract PraxisWshLocksTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    /// sha256 of the lock's witness script
    bytes32 constant WSH = 0x74bc84e87a7752cbbaeb25f5ee97ec882acd54a890d7ef9465d6a0b725b48fcd;
    bytes32 constant ROOT = 0x8b12b02aa91e2c544648d62ea9fdc77d947a0ce70ef913c2baf71b33bc70145f;
    bytes constant TX = hex"020000000209dcec848f39c52dbcda09c833874dae2976d16dc025043777ec5dfa2fd9cc8f0000000000fdffffffc9f267b41688a132f528dec85dbd64aa5bdfbfe0072e49b66f4c5f6bfec9510b0000000000fdffffff02102700000000000022002074bc84e87a7752cbbaeb25f5ee97ec882acd54a890d7ef9465d6a0b725b48fcd342100000000000016001454b13471fc647c6c21e08a132a534c0ff5275ba300000000";
    uint256 constant HEIGHT = 334878;
    uint256 constant INDEX = 69;
    address constant ALICE = address(0xa11ce);

    WshBlock relay;
    PraxisWshLocks locks;

    function setUp() public {
        relay = new WshBlock(ROOT);
        locks = new PraxisWshLocks(relay, 1, 0, address(0));
    }

    function path() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](8);
        p[0] = 0xf5755e37e501fde6a9eda11a1631442eae4c725e5a833504a0ee84cdfd53b3c4;
        p[1] = 0x52618c98cdcf372b40f30feee5e0d6d65202ed77bc10b44ca04769a9b098502a;
        p[2] = 0xa288c8497c1f2823e7eedac5d86bbf0ed97d3871049ca6342c02af8a6198d97f;
        p[3] = 0xef9696a37a9d22e4c051e7ab1ea4d125bb6457e2678a782980ce02dea50fb292;
        p[4] = 0xb0ef2ae4fbc76fd7ac7459ad7f6ece7477d2b0d4f1259b8524b9cd4debd97769;
        p[5] = 0x17125994063734fb66134fbab4103313404b3dea58a44db2343bc7b0cf96aaa9;
        p[6] = 0xebdcc1661c32ad3f323d05fbda01332fa69709d988baf334b3f715f491a9fa1f;
        p[7] = 0xd77cc8cd10e8abe513d43663c0af4cca7d64db83b59c2208a66e0eccb4bc5701;
    }

    function claim(PraxisLocks on, bytes32 key, uint256 vout) internal {
        bytes32[] memory p = path();
        vm.prank(ALICE);
        on.claim(key, "", "", HEIGHT, TX, p, INDEX, vout);
    }

    function test_a_p2wsh_payment_on_signet_claims() public {
        vm.prank(ALICE);
        locks.reserve(WSH);
        claim(locks, WSH, 0);
        (address holder, uint64 sats,, bytes32 deposit,) = locks.locks(WSH);
        require(holder == ALICE && sats == 10_000, "claim");
        require(deposit == sha256(abi.encodePacked(sha256(TX))), "txid");
    }

    function test_only_the_p2wsh_output_pays() public {
        vm.prank(ALICE);
        locks.reserve(WSH);
        // the change output is a P2WPKH script
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        claim(locks, WSH, 1);
    }

    function test_taproot_locks_refuse_it() public {
        PraxisLocks v1 = new PraxisLocks(relay, 1, 0, address(0));
        vm.prank(ALICE);
        v1.reserve(WSH);
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        claim(v1, WSH, 0);
    }
}
