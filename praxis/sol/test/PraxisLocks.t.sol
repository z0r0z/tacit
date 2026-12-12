// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";

interface Vm {
    function warp(uint256) external;
    function roll(uint256) external;
    function chainId(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
}

/// stands in for the header chain: it vouches for one block, and holds the headers it was advanced with
contract OneBlock is ISignetRelay {
    bytes32 public root;
    uint256 public advanced;
    uint256 public tipHeight;
    mapping(bytes32 => uint256) public blockTarget;

    constructor(bytes32 root_) {
        root = root_;
    }

    function advanceTip(bytes calldata headers) external {
        advanced++;
        for (uint256 i; i + 80 <= headers.length; i += 80) {
            blockTarget[sha256(abi.encodePacked(sha256(headers[i:i + 80])))] = 1;
        }
    }

    function verifyBlock(bytes calldata, uint256 height, uint256 confirmations) external view returns (bytes32) {
        require(height == 333586 && confirmations == 1, "relay");
        return root;
    }
}

/// signet block 333586, transaction 5850f95c5d2f912b2a440a7cfa0c06d5f1557276147ae54d630adc38ae7b1b08
/// (display order), without its witness; output 1 pays a taproot key
contract PraxisLocksTest {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);

    bytes32 constant KEY = 0x790876d5bd7ee2f98bbf4dd86d6d77deab5213490759d78cd1910fbe2db57c08;
    bytes32 constant ROOT = 0x71d24cddafe3b0168c5e7b438dc2e2a8878d9f9e29b999f39032a664fd27c3e1;
    bytes constant TX =
        hex"0200000002776133db681ebc5549cf5079242b1876f528cbe73133dfd5c47528fcb7f892590100000000ffffffff97f07f443e9f3d14f219230071ac8cf3ef451b01e29cd4b073d64753b76860b02100000000ffffffff028ee2f50500000000225120a7bb42e72c1a3757430e2b7fc0a764b08e89d1868cfeea03f6236f46acc0c1a387de940000000000225120790876d5bd7ee2f98bbf4dd86d6d77deab5213490759d78cd1910fbe2db57c0800000000";
    bytes constant WITH_WITNESS =
        hex"02000000000102776133db681ebc5549cf5079242b1876f528cbe73133dfd5c47528fcb7f892590100000000ffffffff97f07f443e9f3d14f219230071ac8cf3ef451b01e29cd4b073d64753b76860b02100000000ffffffff028ee2f50500000000225120a7bb42e72c1a3757430e2b7fc0a764b08e89d1868cfeea03f6236f46acc0c1a387de940000000000225120790876d5bd7ee2f98bbf4dd86d6d77deab5213490759d78cd1910fbe2db57c0801407b876dd8fe910ae2fa102cb5cb8195eb8804f6818b83231a43fc979733e0186e4057441d48937783755af968ae482a2983ed9c48e7efe9e3859a753d50d20e370140338cc3206fc9a8d2edbc8bd0bf6891954add280a907850ab03e8bc90232cc634ce3ee518b0afcd79d3c8e9b0ccf483720163a66b8c4c83e3ec46d3fba5b7464b00000000";
    uint256 constant HEIGHT = 333586;
    uint256 constant INDEX = 7;
    uint256 constant VOUT = 1;
    uint64 constant SATS = 9756295;

    address constant ALICE = address(0xa11ce);
    address constant BOB = address(0xb0b);

    OneBlock relay;
    PraxisLocks locks;

    function setUp() public {
        relay = new OneBlock(ROOT);
        locks = new PraxisLocks(relay, 1, 0, address(0));
    }

    function path() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](8);
        p[0] = 0xcde232a08ebbac56bcf2950f62cc5b8817349e43fb2a97548b03b83eb4ecd5e2;
        p[1] = 0x3732bb1918d267bc932b1286af6b4d3dcaf764dd1851cf9d2febc6dd1814c528;
        p[2] = 0xefad66bfce6bfa83e86174c3430c78f821753e7d1536e811cd92f15a4db815c5;
        p[3] = 0x26a52e6c03be0b42703f46da713b76799a734182d8e23ac42a49ba5853366109;
        p[4] = 0x3f256f42728bd7631b6a1646172d7660f57bde3b92f6fd148f28524822e15c27;
        p[5] = 0x1408c543bd2c702e2b379b549607bdcd5c7ef544f900934fef9aa8d0d85313c2;
        p[6] = 0xb2b512766a34847f5ae3768fbc6ff3e8f8b84acc7fda9fadd5ff46a8b4df8125;
        p[7] = 0xd261ba8c14e5a6538d5c1e8773151e5d305db22eae7f43f63ab6136fdf5e61c6;
    }

    function reserve(address who, bytes32 key) internal {
        vm.prank(who);
        locks.reserve(key);
    }

    function claim(bytes32 key, bytes memory raw, uint256 index, uint256 vout) internal {
        bytes32[] memory p = path();
        vm.prank(ALICE);
        locks.claim(key, "", "", HEIGHT, raw, p, index, vout);
    }

    function state(bytes32 key) internal view returns (address holder, uint64 sats, bytes32 deposit, bytes32 redeem) {
        (holder, sats,, deposit, redeem) = locks.locks(key);
    }

    function test_the_reserver_claims() public {
        reserve(ALICE, KEY);
        claim(KEY, TX, INDEX, VOUT);
        (address holder, uint64 sats, bytes32 deposit, bytes32 redeem) = state(KEY);
        require(holder == ALICE && sats == SATS && redeem == 0, "claim");
        require(deposit == sha256(abi.encodePacked(sha256(TX))), "txid");
        require(relay.advanced() == 0, "no headers, no advance");
    }

    function test_nobody_else_claims_a_reserved_lock() public {
        reserve(ALICE, KEY);
        bytes32[] memory p = path();
        vm.prank(BOB);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.claim(KEY, "", "", HEIGHT, TX, p, INDEX, VOUT);
        claim(KEY, TX, INDEX, VOUT);
        (address holder,,,) = state(KEY);
        require(holder == ALICE, "hers");
    }

    function test_headers_extend_the_relay_first() public {
        reserve(ALICE, KEY);
        bytes32[] memory p = path();
        vm.prank(ALICE);
        locks.claim(KEY, hex"00", "", HEIGHT, TX, p, INDEX, VOUT);
        require(relay.advanced() == 1, "advance");
    }

    // ---- depth and wait, fixed at deploy ----

    /// two made-up headers: the payment's block and one on it
    function twoHeaders() internal pure returns (bytes memory) {
        return abi.encodePacked(keccak256("a"), keccak256("b"), bytes16(0), keccak256("c"), keccak256("d"), bytes16(0));
    }

    function hashOf(bytes memory h) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(sha256(h)));
    }

    function test_the_confirming_block_must_have_waited() public {
        PraxisLocks slow = new PraxisLocks(relay, 1, 10, address(0));
        bytes memory headers = twoHeaders();
        vm.prank(ALICE);
        slow.reserve(KEY);
        bytes32[] memory p = path();
        // headers the relay does not hold are not noted
        vm.expectRevert(PraxisLocks.Unknown.selector);
        slow.note(headers);
        // headers brought by the claim itself do not count yet
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, headers, headers, HEIGHT, TX, p, INDEX, VOUT);
        // advancing through the locks contract notes them
        vm.roll(100);
        slow.advance(headers);
        bytes memory confirming = new bytes(80);
        for (uint256 i; i < 80; ++i) {
            confirming[i] = headers[80 + i];
        }
        require(slow.seenAt(hashOf(confirming)) == 100, "noted at 100");
        vm.roll(109);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, "", headers, HEIGHT, TX, p, INDEX, VOUT);
        // noting again keeps the first block
        slow.note(headers);
        require(slow.seenAt(hashOf(confirming)) == 100, "first block kept");
        vm.roll(110);
        vm.prank(ALICE);
        slow.claim(KEY, "", headers, HEIGHT, TX, p, INDEX, VOUT);
        (address holder,,,) = stateOn(slow, KEY);
        require(holder == ALICE, "claimed after the wait");
    }

    function test_a_mainnet_deploy_is_deep_and_waits() public {
        vm.expectRevert(PraxisLocks.Zero.selector);
        new PraxisLocks(relay, 0, 0, address(0));
        vm.chainId(1);
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 5, 300, address(0));
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 6, 0, address(0));
        PraxisLocks deep = new PraxisLocks(relay, 6, 300, address(0));
        require(deep.CONFIRMATIONS() == 6 && deep.DELAY() == 300, "deep");
    }

    function test_a_named_reserver_is_the_only_one() public {
        PraxisLocks own = new PraxisLocks(relay, 1, 0, BOB);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        own.reserve(KEY);
        vm.prank(BOB);
        own.reserve(KEY);
        (,, address reserver,,) = own.locks(KEY);
        require(reserver == BOB, "his");
    }

    function stateOn(PraxisLocks l, bytes32 key)
        internal
        view
        returns (address holder, uint64 sats, bytes32 deposit, bytes32 redeem)
    {
        (holder, sats,, deposit, redeem) = l.locks(key);
    }

    function test_unreserved_lock_takes_no_claim() public {
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        claim(KEY, TX, INDEX, VOUT);
    }

    function test_one_claim_per_lock() public {
        reserve(ALICE, KEY);
        claim(KEY, TX, INDEX, VOUT);
        vm.expectRevert(PraxisLocks.AlreadyClaimed.selector);
        claim(KEY, TX, INDEX, VOUT);
        vm.prank(ALICE);
        locks.burn(KEY, bytes32(uint256(7)));
        // a burned lock is neither claimed nor taken again
        vm.expectRevert(PraxisLocks.AlreadyClaimed.selector);
        claim(KEY, TX, INDEX, VOUT);
        vm.warp(block.timestamp + 365 days);
        vm.expectRevert(PraxisLocks.Taken.selector);
        reserve(BOB, KEY);
    }

    function test_wrong_output_wrong_key_wrong_place() public {
        reserve(ALICE, KEY);
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        claim(KEY, TX, INDEX, 0);
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        claim(KEY, TX, INDEX, 99);
        reserve(ALICE, bytes32(uint256(KEY) ^ 1));
        vm.expectRevert(PraxisLocks.NotPaid.selector);
        claim(bytes32(uint256(KEY) ^ 1), TX, INDEX, VOUT);
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        claim(KEY, TX, INDEX ^ 1, VOUT);
        // a position past the depth of the path
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        claim(KEY, TX, INDEX + (1 << 8), VOUT);
        bytes memory changed = TX;
        changed[changed.length - 1] = 0x01;
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        claim(KEY, changed, INDEX, VOUT);
    }

    function test_witness_form_and_inner_node_are_refused() public {
        reserve(ALICE, KEY);
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        claim(KEY, WITH_WITNESS, INDEX, VOUT);
        vm.expectRevert(PraxisLocks.BadTx.selector);
        claim(KEY, new bytes(64), INDEX, VOUT);
    }

    function test_a_reservation_is_for_good() public {
        reserve(ALICE, KEY);
        vm.expectRevert(PraxisLocks.Taken.selector);
        reserve(BOB, KEY);
        vm.expectRevert(PraxisLocks.Taken.selector);
        reserve(ALICE, KEY);
        vm.warp(block.timestamp + 365 days);
        vm.expectRevert(PraxisLocks.Taken.selector);
        reserve(BOB, KEY);
        claim(KEY, TX, INDEX, VOUT);
        (address holder,,,) = state(KEY);
        require(holder == ALICE, "still hers");
    }

    function test_only_the_holder_moves_and_burns() public {
        reserve(ALICE, KEY);
        claim(KEY, TX, INDEX, VOUT);
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        locks.transfer(KEY, address(this));
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        locks.burn(KEY, bytes32(uint256(7)));
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.Zero.selector);
        locks.transfer(KEY, address(0));
        vm.prank(ALICE);
        locks.transfer(KEY, BOB);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        locks.burn(KEY, bytes32(uint256(7)));
        vm.prank(BOB);
        vm.expectRevert(PraxisLocks.Zero.selector);
        locks.burn(KEY, 0);
        vm.prank(BOB);
        locks.burn(KEY, bytes32(uint256(7)));
        (address holder,,, bytes32 redeem) = state(KEY);
        require(holder == address(0) && redeem == bytes32(uint256(7)), "burned");
        vm.prank(BOB);
        vm.expectRevert(PraxisLocks.NotHolder.selector);
        locks.burn(KEY, bytes32(uint256(8)));
    }

    function test_redeem_key_sits_where_a_storage_proof_expects_it() public {
        reserve(ALICE, KEY);
        claim(KEY, TX, INDEX, VOUT);
        vm.prank(ALICE);
        locks.burn(KEY, bytes32(uint256(7)));
        // mapping at slot 0; redeemKey is the struct's fourth word
        bytes32 slot = bytes32(uint256(keccak256(abi.encode(KEY, uint256(0)))) + 3);
        require(Loads(address(vm)).load(address(locks), slot) == bytes32(uint256(7)), "slot");
    }
}

interface Loads {
    function load(address, bytes32) external view returns (bytes32);
}
