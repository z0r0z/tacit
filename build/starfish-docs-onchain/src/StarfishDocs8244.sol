// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

/// @title Starfish docs (snapshot): an onchain copy of the Tacit V2 Starfish beta docs
/// @notice Serves one self-contained HTML document, the Starfish beta docs page with its For researchers section, how it works and
///         privacy, as an ERC-8244 page (`html()`) and for web3:// gateways (ERC-5219 `request()`, ERC-4804). The document loads nothing.
/// @dev The page is the runtime bytecode of data contracts (a STOP byte, then a slice of the page), deployed first and passed to the
///      constructor, which checks them and keeps their addresses. `html()` reassembles them with EXTCODECOPY. The page's keccak256 is checked
///      against `pageHash` in the constructor, so a chunk out of order, missing, from another build or not a data contract reverts the
///      deployment. There is no owner, no steward and no upgrade: this contract serves its own bytes forever. A newer snapshot is a new
///      contract, and the docs on tacit.finance or a newer record of the tacit.wei line may point to it.
contract StarfishDocs8244 {
    string public constant NAME = "Tacit V2 docs: Starfish (snapshot)";

    /// @notice keccak256 of the page, committed to at construction.
    bytes32 public immutable PAGE_HASH;

    /// @notice The page's byte length, summed from the chunks at construction.
    uint256 public immutable PAGE_LENGTH;

    /// @dev The ordered chunk addresses, written once in the constructor.
    address[] private _chunks;

    /// @dev No chunks, an empty chunk, a chunk whose first byte is not STOP, or the same chunk twice.
    error InvalidData();

    /// @dev The chunks do not reassemble to the document being committed to.
    error PageHashMismatch(bytes32 expected, bytes32 actual);

    struct KeyValue {
        string key;
        string value;
    }

    /// @param chunks   Ordered STOP-prefixed data contracts holding the page.
    /// @param pageHash keccak256 of the document they must reassemble to.
    constructor(address[] memory chunks, bytes32 pageHash) {
        uint256 n = chunks.length;
        if (n == 0) revert InvalidData();

        uint256 total;
        for (uint256 i; i != n; ++i) {
            address chunk = chunks[i];
            // One byte is the STOP prefix, so a chunk that holds only its prefix carries no page.
            uint256 size = chunk.code.length;
            if (size < 2) revert InvalidData();
            // The prefix is a STOP, so a call to a chunk does nothing; an account whose code is a delegation its owner can change is not a chunk.
            uint256 first;
            assembly ("memory-safe") {
                extcodecopy(chunk, 0, 0, 1)
                first := byte(0, mload(0))
            }
            if (first != 0) revert InvalidData();
            for (uint256 j = i + 1; j != n; ++j) {
                if (chunk == chunks[j]) revert InvalidData();
            }
            total += size - 1;
        }

        bytes32 actual = keccak256(bytes(_assemble(chunks, total)));
        if (actual != pageHash) revert PageHashMismatch(pageHash, actual);

        _chunks = chunks;
        PAGE_HASH = pageHash;
        PAGE_LENGTH = total;
    }

    /// @notice The page, as ERC-8244 asks: the whole HTML document.
    function html() external view returns (string memory) {
        return _assemble(_chunks, PAGE_LENGTH);
    }

    /// @notice ERC-5219 request handler. Every path returns the page, byte-identical forever, with a permanent cache hint.
    function request(string[] memory, /*resource*/ KeyValue[] memory /*params*/ )
        external
        view
        returns (uint16 statusCode, string memory body, KeyValue[] memory headers)
    {
        statusCode = 200;
        body = _assemble(_chunks, PAGE_LENGTH);
        headers = new KeyValue[](2);
        headers[0] = KeyValue("Content-Type", "text/html");
        headers[1] = KeyValue("Cache-Control", "public, max-age=31536000, immutable");
    }

    /// @notice ERC-4804/5219: gateways should call `request()`.
    function resolveMode() external pure returns (bytes32) {
        return "5219";
    }

    /// @notice How many data contracts hold the page, and where each is, for anyone who wants to check a chunk's code hash against `00 || slice`.
    function chunkCount() external view returns (uint256) {
        return _chunks.length;
    }

    function chunkAt(uint256 i) external view returns (address) {
        return _chunks[i];
    }

    /// @dev Reassembles the page in one pass: each chunk is copied after the previous one, from offset one (byte zero is the STOP prefix).
    function _assemble(address[] memory chunks, uint256 total) private view returns (string memory s) {
        assembly ("memory-safe") {
            s := mload(0x40)
            mstore(s, total)
            let at := add(s, 0x20)
            let n := mload(chunks)
            let item := add(chunks, 0x20)
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let a := mload(add(item, shl(5, i)))
                let size := sub(extcodesize(a), 1)
                extcodecopy(a, at, 1, size)
                at := add(at, size)
            }
            mstore(0x40, add(add(s, 0x20), and(add(total, 0x1f), not(0x1f))))
        }
    }
}
