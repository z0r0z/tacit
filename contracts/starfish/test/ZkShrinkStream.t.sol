// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test, console} from "forge-std/Test.sol";
import {ZkShrinkStream} from "../src/zk/ZkShrinkStream.sol";
import {ZkStreamBase} from "../src/zk/ZkStreamBase.sol";
import {IZkStage} from "../src/zk/IZkStage.sol";
import {ZkStubConfig} from "./ZkStubConfig.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";

/// Streams the real fixture's packet (the leader's calls, `e2e/zk/zk-packet-encoder`) through begin + every step, each under the
/// 16,777,216-gas cap, and reports gas and bytes per transaction. Stages are stubs replaying the native dumps until they land.
contract ZkShrinkStreamTest is Test {
    uint256 constant CAP = 16_777_216;
    string constant CALLS = "test/fixtures/ziren-zk/zk-calls.jsonl";
    ZkShrinkStream v;
    bytes committed;

    function setUp() public {
        v = new ZkShrinkStream(ZkStubConfig.deploy());
        bytes memory framed = vm.readFileBinary("test/fixtures/ziren-zk/public_values.bin");
        committed = new bytes(framed.length - 8);
        for (uint256 i; i < committed.length; i++) committed[i] = framed[i + 8];
    }

    function _calls() internal returns (bytes memory beginData, bytes[] memory chunks) {
        beginData = vm.parseJsonBytes(vm.readLine(CALLS), ".data");
        uint256 n = v.STEPS();
        chunks = new bytes[](n);
        for (uint256 k; k < n; k++) {
            string memory line = vm.readLine(CALLS);
            assertEq(vm.parseJsonUint(line, ".step"), k);
            chunks[k] = vm.parseJsonBytes(line, ".chunk");
        }
        vm.closeFile(CALLS);
    }

    function _send(bytes memory data, string memory label) internal returns (bytes memory ret) {
        uint256 zeros;
        for (uint256 i; i < data.length; i++) if (data[i] == 0) zeros++;
        uint256 standard = 21_000 + 4 * zeros + 16 * (data.length - zeros);
        uint256 floor = 21_000 + 10 * (zeros + 4 * (data.length - zeros));
        uint256 g = gasleft();
        (bool ok, bytes memory out) = address(v).call{gas: CAP - standard}(data);
        uint256 exec = g - gasleft();
        if (!ok) {
            assembly { revert(add(out, 32), mload(out)) }
        }
        uint256 total = standard + exec > floor ? standard + exec : floor;
        console.log(string.concat(label, ": calldata bytes ", vm.toString(data.length), ", execution gas ", vm.toString(exec)));
        console.log(string.concat("    tx gas (intrinsic + calldata + execution) ", vm.toString(standard + exec), ", EIP-7623 floor ", vm.toString(floor), ", billed ", vm.toString(total)));
        assertLe(total, CAP, "over the transaction gas cap");
        assertLe(data.length, 131_072 - 256, "over the mempool size");
        ret = abi.decode(out, (bytes));
    }

    function test_streamsRealPacket() public {
        (bytes memory beginData, bytes[] memory chunks) = _calls();
        bytes32 digest = sha256(committed);
        bytes memory state = _send(beginData, "begin");
        for (uint256 k; k < chunks.length; k++) {
            state = _send(abi.encodeCall(ZkStreamBase.step, (k, state, chunks[k])), string.concat("step ", vm.toString(k)));
        }
        assertTrue(v.verify("", digest));
        ZirenBlockVerifier leg = new ZirenBlockVerifier(IZirenProofVerifier(address(v)));
        assertTrue(leg.verify(committed, ""));
    }

    function test_refusesFieldNotBelowP() public {
        (bytes memory beginData,) = _calls();
        // the first unit of begin's chunk is a field: set it to p
        uint256 at = 4 + 32 * 3;
        beginData[at] = 0x7f; beginData[at + 1] = 0; beginData[at + 2] = 0; beginData[at + 3] = 0x01;
        (bool ok, bytes memory out) = address(v).call(beginData);
        assertFalse(ok);
        assertEq(bytes4(out), ZkStreamBase.BadField.selector);
    }

    function test_refusesUnrecordedState() public {
        (bytes memory beginData, bytes[] memory chunks) = _calls();
        (, bytes memory out) = address(v).call(beginData);
        bytes memory state = abi.decode(out, (bytes));
        state[state.length - 1] ^= 0x01;
        vm.expectRevert(ZkStreamBase.BadState.selector);
        v.step(0, state, chunks[0]);
    }

    /// A field run that reaches past its chunk is refused, never read from what calldata holds beyond it.
    function test_refusesAFieldRunPastItsChunk() public {
        RunPastChunk bad = new RunPastChunk(ZkStubConfig.deploy());
        vm.expectRevert(ZkStreamBase.BadField.selector);
        bad.begin(new bytes(8), bytes32(uint256(1)));
    }
}

/// A plan of one step whose one field run (two units from offset 4) reaches past its 8-byte chunk's end by a unit.
contract RunPastChunk is ZkStreamBase {
    constructor(IZkStage[6] memory s) ZkStreamBase(s) {}

    function _steps() internal pure override returns (uint256) {
        return 0;
    }

    function _plan(uint256) internal pure override returns (uint256, bytes memory, bytes memory) {
        return (8, hex"", hex"0000000400000002");
    }
}
