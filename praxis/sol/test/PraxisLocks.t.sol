// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "../src/PraxisLocks.sol";

interface Vm {
    function warp(uint256) external;
    function roll(uint256) external;
    function chainId(uint256) external;
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
}

/// stands in for the header chain: it vouches for one block, and holds the headers it was advanced with
contract OneBlock is ISignetRelay {
    bytes32 public root;
    uint256 public advanced;
    uint256 public tipHeight;
    /// the headers the relay holds, and those of them that are not on its chain (a branch it does not follow)
    mapping(bytes32 => bool) public known;
    mapping(bytes32 => bool) public offChain;

    constructor(bytes32 root_) {
        root = root_;
    }

    function advanceTip(bytes calldata headers) external {
        advanced++;
        for (uint256 i; i + 80 <= headers.length; i += 80) {
            known[sha256(abi.encodePacked(sha256(headers[i:i + 80])))] = true;
        }
    }

    function tip() external pure returns (bytes32) {
        return bytes32(uint256(1));
    }

    function blockTimestamp(bytes32) external view returns (uint32) {
        return uint32(block.timestamp);
    }

    /// the relay moves onto a branch, or off it
    function setOffChain(bytes32 blockHash, bool off) external {
        offChain[blockHash] = off;
    }

    /// as the real relay: headers that end on its chain (a `note` asks for no confirmations), or a payment's block
    /// with its confirmations (a claim)
    function verifyBlock(bytes calldata headers, uint256 height, uint256 confirmations) external view returns (bytes32) {
        if (confirmations == 0) {
            require(headers.length >= 80, "no headers");
            bytes32 last = sha256(abi.encodePacked(sha256(headers[headers.length - 80:])));
            require(known[last] && !offChain[last], "not on the relay's chain");
            return root;
        }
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

    /// the same block's coinbase, without its witness, and its path
    bytes constant COINBASE = hex"02000000010000000000000000000000000000000000000000000000000000000000000000ffffffff0f031217050a2f7369676e65743a332ffeffffff02640c1295000000001600141ebfbc64c4d28f44c7afac95df51b1281986e6de0000000000000000776a24aa21a9ed7654546d7b6e03f666e4358fa34b0a33d595804c4703d38bc300b9d0c3f1ae844c4fecc7daa24900473044022063888861e974ad52fa55f2d4b237ef7f9dbd05048612b74c9792c2ab1e13b86c02204e5d35c0dbdf9cd1465e2fcc1f685e0c68494588806cbed60c5162954f4b045c010011170500";

    function coinbasePath() internal pure returns (bytes32[] memory p) {
        p = new bytes32[](8);
        p[0] = 0xe5fc07758e1114e3a51d44792da891fa5cda3d33cc755e442ff8fb0d987b20e6;
        p[1] = 0x284fc1a5e47e659df7f4eeb80fab73d565d999ccf56d290d1e1d0c43e7b982ea;
        p[2] = 0xde7619114b0a8dd16ce3d3c7ab99b249e1eef40857904905c330c731a4591052;
        p[3] = 0x26a52e6c03be0b42703f46da713b76799a734182d8e23ac42a49ba5853366109;
        p[4] = 0x3f256f42728bd7631b6a1646172d7660f57bde3b92f6fd148f28524822e15c27;
        p[5] = 0x1408c543bd2c702e2b379b549607bdcd5c7ef544f900934fef9aa8d0d85313c2;
        p[6] = 0xb2b512766a34847f5ae3768fbc6ff3e8f8b84acc7fda9fadd5ff46a8b4df8125;
        p[7] = 0xd261ba8c14e5a6538d5c1e8773151e5d305db22eae7f43f63ab6136fdf5e61c6;
    }

    function proof() internal pure returns (bytes memory) {
        return abi.encode(path(), COINBASE, coinbasePath());
    }

    function test_the_coinbase_must_be_the_blocks_own() public {
        reserve(ALICE, KEY);
        bytes memory other = COINBASE;
        other[other.length - 1] = 0x01;
        bytes memory bad = abi.encode(path(), other, coinbasePath());
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.NotInBlock.selector);
        locks.claim(KEY, "", "", HEIGHT, TX, bad, INDEX, VOUT);
        bad = abi.encode(path(), TX, coinbasePath());
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.BadTx.selector);
        locks.claim(KEY, "", "", HEIGHT, TX, bad, INDEX, VOUT);
    }

    function reserve(address who, bytes32 key) internal {
        vm.prank(who);
        locks.reserve(key);
    }

    function claim(bytes32 key, bytes memory raw, uint256 index, uint256 vout) internal {
        bytes memory p = proof();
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
        bytes memory p = proof();
        vm.prank(BOB);
        vm.expectRevert(PraxisLocks.NotReserver.selector);
        locks.claim(KEY, "", "", HEIGHT, TX, p, INDEX, VOUT);
        claim(KEY, TX, INDEX, VOUT);
        (address holder,,,) = state(KEY);
        require(holder == ALICE, "hers");
    }

    function test_headers_extend_the_relay_first() public {
        reserve(ALICE, KEY);
        bytes memory p = proof();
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
        bytes memory p = proof();
        // headers the relay does not hold are not noted
        vm.expectRevert();
        slow.note(headers, HEIGHT);
        // headers brought by the claim itself do not count yet
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, headers, headers, HEIGHT, TX, p, INDEX, VOUT);
        // advancing through the locks contract notes them
        vm.roll(100);
        slow.advance(headers, HEIGHT);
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
        slow.note(headers, HEIGHT);
        require(slow.seenAt(hashOf(confirming)) == 100, "first block kept");
        vm.roll(110);
        vm.prank(ALICE);
        slow.claim(KEY, "", headers, HEIGHT, TX, p, INDEX, VOUT);
        (address holder,,,) = stateOn(slow, KEY);
        require(holder == ALICE, "claimed after the wait");
    }

    /// a branch that never was the relay's chain: its headers are on the relay, and it is made the relay's chain only in
    /// the claim that then needs no wait
    function test_a_branch_the_relay_never_followed_is_not_noted_ahead() public {
        PraxisLocks slow = new PraxisLocks(relay, 1, 10, address(0));
        bytes memory fork = twoHeaders();
        vm.prank(ALICE);
        slow.reserve(KEY);
        // the relay holds the fork's headers and does not follow them
        relay.advanceTip(fork);
        relay.setOffChain(hashOf(secondOf(fork)), true);
        vm.roll(100);
        vm.expectRevert();
        slow.note(fork, HEIGHT);
        require(slow.seenAt(hashOf(secondOf(fork))) == 0, "nothing noted");
        // DELAY blocks pass; the fork then overtakes, in the claim that brings its headers
        vm.roll(110);
        relay.setOffChain(hashOf(secondOf(fork)), false);
        bytes memory p = proof();
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, "", fork, HEIGHT, TX, p, INDEX, VOUT);
    }

    function test_a_header_the_relay_left_must_wait_again() public {
        PraxisLocks slow = new PraxisLocks(relay, 1, 10, address(0));
        bytes memory fork = twoHeaders();
        vm.prank(ALICE);
        slow.reserve(KEY);
        bytes memory p = proof();
        // the relay follows the fork, and the fork's headers are noted
        vm.roll(100);
        slow.advance(fork, HEIGHT);
        bytes32 forkTip = hashOf(secondOf(fork));
        require(slow.seenAt(forkTip) == 100 && slow.notedAt(HEIGHT + 1) == forkTip, "noted");
        // the relay goes back to Bitcoin's chain, and whoever moved it notes the honest header at that height
        bytes memory honest = abi.encodePacked(keccak256("e"), keccak256("f"), bytes16(0), keccak256("g"), keccak256("h"), bytes16(0));
        relay.setOffChain(forkTip, true);
        vm.roll(105);
        slow.advance(honest, HEIGHT);
        require(slow.seenAt(forkTip) == 0 && slow.notedAt(HEIGHT + 1) == hashOf(secondOf(honest)), "the fork's note is cleared");
        // DELAY blocks after the fork's first note, the fork overtakes again, and its claim still has to wait
        vm.roll(110);
        relay.setOffChain(forkTip, false);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, "", fork, HEIGHT, TX, p, INDEX, VOUT);
        // noted afresh, it waits its own DELAY
        slow.note(fork, HEIGHT);
        require(slow.seenAt(forkTip) == 110, "a new first block");
        vm.roll(119);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, "", fork, HEIGHT, TX, p, INDEX, VOUT);
        vm.roll(120);
        vm.prank(ALICE);
        slow.claim(KEY, "", fork, HEIGHT, TX, p, INDEX, VOUT);
    }

    /// the relay's other keepers move it with `advanceTip` and note nothing: the fork's note then stays armed until
    /// somebody notes the honest headers (`praxis-gate.mjs advance` does), and noting them clears it
    function test_noting_the_chain_after_an_unnoted_return_clears_the_forks_wait() public {
        PraxisLocks slow = new PraxisLocks(relay, 1, 10, address(0));
        bytes memory fork = twoHeaders();
        vm.prank(ALICE);
        slow.reserve(KEY);
        bytes memory p = proof();
        vm.roll(100);
        slow.advance(fork, HEIGHT);
        bytes32 forkTip = hashOf(secondOf(fork));
        bytes memory honest = abi.encodePacked(keccak256("e"), keccak256("f"), bytes16(0), keccak256("g"), keccak256("h"), bytes16(0));
        relay.setOffChain(forkTip, true);
        vm.roll(105);
        // moved back by a keeper that does not note
        relay.advanceTip(honest);
        require(slow.seenAt(forkTip) == 100 && slow.notedAt(HEIGHT + 1) == forkTip, "the fork's note is still armed");
        // anyone notes the chain the relay is on
        slow.note(honest, HEIGHT);
        require(slow.seenAt(forkTip) == 0 && slow.notedAt(HEIGHT + 1) == hashOf(secondOf(honest)), "cleared");
        // the fork overtakes again after its DELAY: it has no wait behind it
        vm.roll(110);
        relay.setOffChain(forkTip, false);
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.TooSoon.selector);
        slow.claim(KEY, "", fork, HEIGHT, TX, p, INDEX, VOUT);
    }

    function secondOf(bytes memory two) internal pure returns (bytes memory h) {
        h = new bytes(80);
        for (uint256 i; i < 80; ++i) {
            h[i] = two[80 + i];
        }
    }

    function test_a_mainnet_deploy_is_deep_and_waits() public {
        vm.expectRevert(PraxisLocks.Zero.selector);
        new PraxisLocks(relay, 0, 0, address(0));
        vm.chainId(1);
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 5, 300, address(0));
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 6, 0, address(0));
        // 300 Ethereum blocks of wait, not one
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 6, 299, address(0));
        vm.expectRevert(PraxisLocks.Shallow.selector);
        new PraxisLocks(relay, 6, 1, address(0));
        PraxisLocks deep = new PraxisLocks(relay, 6, 300, address(0));
        require(deep.CONFIRMATIONS() == 6 && deep.DELAY() == 300, "deep");
    }

    function test_a_test_chain_keeps_its_smaller_values() public {
        PraxisLocks shallow = new PraxisLocks(relay, 1, 0, address(0));
        require(shallow.DELAY() == 0 && shallow.CONFIRMATIONS() == 1, "unchanged off mainnet");
    }

    function test_a_locks_contract_needs_a_relay() public {
        vm.expectRevert(PraxisLocks.Zero.selector);
        new PraxisLocks(ISignetRelay(address(0)), 1, 0, address(0));
    }

    /// the coinbase is the first transaction of a block; it pays no one a lock's coin
    function test_a_coinbase_is_not_a_payment() public {
        reserve(ALICE, KEY);
        bytes memory p = proof();
        vm.prank(ALICE);
        vm.expectRevert(PraxisLocks.BadTx.selector);
        locks.claim(KEY, "", "", HEIGHT, TX, p, 0, VOUT);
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
