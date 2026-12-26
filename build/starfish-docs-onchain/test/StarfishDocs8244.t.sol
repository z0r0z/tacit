// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {StarfishDocs8244} from "../src/StarfishDocs8244.sol";

interface Vm {
    function readFile(string calldata path) external view returns (string memory);
    function expectRevert(bytes calldata) external;
    function expectRevert(bytes4) external;
}

/// @notice The page the contract serves is `dist/starfish-docs.html` byte for byte, split the way `build.mjs` plans it (a STOP byte, then at
///         most 24,575 bytes), and the constructor refuses every chunk list that is not that page. No forge-std: only the file read and
///         expectRevert cheatcodes, declared above.
/// @dev Run from build/starfish-docs-onchain: `forge test --use <solc 0.8.37> -vv` (the gas of each step is printed).
contract StarfishDocs8244Test {
    Vm constant vm = Vm(0x7109709ECfa91a80626fF3989D68f67F5b1DD12D);
    uint256 constant MAX = 24575;

    function _page() internal view returns (bytes memory) {
        return bytes(vm.readFile("dist/starfish-docs.html"));
    }

    /// @dev The same data-contract stub `build.mjs` writes: PUSH2 len, DUP1, PUSH1 0x0a, PUSH0, CODECOPY, PUSH0, RETURN, then the runtime.
    function _deployChunk(bytes memory runtime) internal returns (address a) {
        bytes memory init = abi.encodePacked(hex"61", uint16(runtime.length), hex"80600a5f395ff3", runtime);
        assembly ("memory-safe") {
            a := create(0, add(init, 0x20), mload(init))
        }
        require(a != address(0), "chunk create failed");
    }

    function _chunks(bytes memory page) internal returns (address[] memory out) {
        uint256 n = (page.length + MAX - 1) / MAX;
        out = new address[](n);
        for (uint256 i; i != n; ++i) {
            uint256 from = i * MAX;
            uint256 len = page.length - from > MAX ? MAX : page.length - from;
            bytes memory slice = new bytes(len);
            for (uint256 k; k != len; ++k) slice[k] = page[from + k];
            out[i] = _deployChunk(abi.encodePacked(hex"00", slice));
        }
    }

    function _same(bytes memory a, bytes memory b) internal pure returns (bool) {
        return a.length == b.length && keccak256(a) == keccak256(b);
    }

    function test_servesThePageByteForByte() public {
        bytes memory page = _page();
        address[] memory chunks = _chunks(page);
        uint256 g0 = gasleft();
        StarfishDocs8244 d = new StarfishDocs8244(chunks, keccak256(page));
        uint256 gWrapper = g0 - gasleft();
        require(_same(bytes(d.html()), page), "html() differs from the page");
        require(d.PAGE_LENGTH() == page.length && d.PAGE_HASH() == keccak256(page), "length or hash");
        require(d.chunkCount() == chunks.length && d.chunkAt(0) == chunks[0], "chunk list");
        (uint16 status, string memory body, StarfishDocs8244.KeyValue[] memory headers) = d.request(new string[](0), new StarfishDocs8244.KeyValue[](0));
        require(status == 200 && _same(bytes(body), page) && keccak256(bytes(headers[0].value)) == keccak256("text/html"), "request()");
        require(d.resolveMode() == "5219", "resolveMode");
        // a call to a chunk does nothing: its first byte is STOP
        (bool ok, bytes memory ret) = chunks[0].call("");
        require(ok && ret.length == 0, "a chunk must be inert");
        // printed with -vv
        emit log_named_uint("page bytes", page.length);
        emit log_named_uint("chunks", chunks.length);
        emit log_named_uint("gas: wrapper constructor (with its code deposit)", gWrapper);
        g0 = gasleft();
        d.html();
        emit log_named_uint("gas: html() as an eth_call", g0 - gasleft());
    }

    event log_named_uint(string key, uint256 val);

    function test_refusesAMissingChunk() public {
        bytes memory page = _page();
        address[] memory chunks = _chunks(page);
        address[] memory fewer = new address[](chunks.length - 1);
        for (uint256 i; i != fewer.length; ++i) fewer[i] = chunks[i];
        bytes32 h = keccak256(page);
        bytes32 got = keccak256(bytes(_join(fewer)));
        vm.expectRevert(abi.encodeWithSelector(StarfishDocs8244.PageHashMismatch.selector, h, got));
        new StarfishDocs8244(fewer, h);
    }

    function test_refusesChunksOutOfOrder() public {
        bytes memory page = _page();
        address[] memory chunks = _chunks(page);
        (chunks[0], chunks[1]) = (chunks[1], chunks[0]);
        bytes32 h = keccak256(page);
        bytes32 got = keccak256(bytes(_join(chunks)));
        vm.expectRevert(abi.encodeWithSelector(StarfishDocs8244.PageHashMismatch.selector, h, got));
        new StarfishDocs8244(chunks, h);
    }

    function test_refusesAWrongHash() public {
        bytes memory page = _page();
        address[] memory chunks = _chunks(page);
        bytes32 wrong = keccak256(abi.encodePacked(page, "x"));
        vm.expectRevert(abi.encodeWithSelector(StarfishDocs8244.PageHashMismatch.selector, wrong, keccak256(page)));
        new StarfishDocs8244(chunks, wrong);
    }

    function test_refusesNoChunksADuplicateAndANonDataContract() public {
        bytes memory page = _page();
        address[] memory none = new address[](0);
        vm.expectRevert(StarfishDocs8244.InvalidData.selector);
        new StarfishDocs8244(none, keccak256(page));

        address[] memory chunks = _chunks(page);
        address[] memory dup = new address[](2);
        dup[0] = chunks[0];
        dup[1] = chunks[0];
        vm.expectRevert(StarfishDocs8244.InvalidData.selector);
        new StarfishDocs8244(dup, keccak256(page));

        // code that does not start with STOP is not a chunk (0x5b = JUMPDEST)
        address[] memory live = new address[](1);
        live[0] = _deployChunk(hex"5b6161");
        vm.expectRevert(StarfishDocs8244.InvalidData.selector);
        new StarfishDocs8244(live, keccak256(page));

        // a chunk that holds only its STOP byte carries no page
        live[0] = _deployChunk(hex"00");
        vm.expectRevert(StarfishDocs8244.InvalidData.selector);
        new StarfishDocs8244(live, keccak256(page));
    }

    /// @dev What the constructor would reassemble, for the expected-revert arguments.
    function _join(address[] memory chunks) internal view returns (bytes memory out) {
        for (uint256 i; i != chunks.length; ++i) {
            bytes memory c = chunks[i].code;
            bytes memory slice = new bytes(c.length - 1);
            for (uint256 k; k != slice.length; ++k) slice[k] = c[k + 1];
            out = abi.encodePacked(out, slice);
        }
    }
}
