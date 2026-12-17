// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {console2} from "forge-std/Test.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

/// Measures what a call costs from inside, so that the number is the call's execution alone (run under `forge test --isolate` for
/// storage priced as in a transaction of its own).
contract GasMeter {
    function measure(address to, bytes calldata data) external returns (uint256 used) {
        uint256 g = gasleft();
        (bool ok,) = to.call(data);
        used = g - gasleft();
        require(ok, "the call failed");
    }
}

/// The heaviest landing the queue can force on one block, measured.
contract TacitBlocksV2GasTest is TacitBlocksV2Base {
    /// EIP-7825's limit on one transaction's gas.
    uint256 constant TX_GAS_CAP = 16_777_216;
    /// What the public mempool takes in one transaction (geth's 128 KB, less room for the transaction's own fields).
    uint256 constant MEMPOOL_BYTES = 120_000;

    /// MAX_FORCED overdue entries, each as heavy as a spend gets for the landing: two notes spent against an anchor older than the
    /// recent roots (each a different one), a deposit taken in, an exit to an address no exit paid before, two outputs with their
    /// memos; and the block pays a tip in every asset to an address paid nothing before. The verifiers are stubs; SP1's Groth16
    /// check is measured apart on the Praxis ceremony's sample proof, and the two-step Ziren entry's `verify` reads one slot. Every
    /// count, and the calldata, must stay well under one transaction's limits and the public mempool's.
    function test_aLandingOfSixteenHeavyForcedEntriesFitsOneTransaction() public {
        uint256 n = chain.MAX_FORCED();
        _seed();
        // every entry escrows the least `force` asks at a 1 gwei base fee, so the landing also pays them out (the payee is paid once, at
        // the cost the measure shows)
        vm.fee(1 gwei);
        vm.deal(alice, 100 ether);
        // older roots for the spends' anchors
        bytes32[] memory anchors = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            anchors[i] = chain.noteRoot();
            _land(_still());
        }
        Blk memory b = _still();
        b.refunds = new address[](n);
        b.feeTo = address(0x7105);
        bytes32[] memory nullifiers = new bytes32[](3 * n);
        bytes memory leaves;
        bytes memory memos;
        bytes memory outputs;
        for (uint256 i; i < n; ++i) {
            uint256 a = i % 4;
            bytes32 asset = bytes32(a + 1);
            bytes32 body = bytes32(uint256(keccak256(abi.encode("heavy", i))) & BODY_MASK);
            _deposit(asset, 1e6, 1e6, body);
            uint256 least = chain.forceFeeNow();
            vm.prank(alice);
            chain.force{value: least}(abi.encodePacked(anchors[i], asset, uint8(3), uint64(1e6), uint64(1e6), body, new bytes(64)));
            b.deposits = bytes.concat(b.deposits, _dep(asset, 1e6, 1e6, body));
            b.refunds[i] = alice;
            b.exits = bytes.concat(b.exits, _exit(asset, 3e6, address(uint160(0xe000 + i))));
            b.pool[a] = b.pool[a] + 1e6 - 3e6;
            for (uint256 k; k < 3; ++k) {
                nullifiers[3 * i + k] = keccak256(abi.encode("nullifier", i, k));
            }
            for (uint256 k; k < 2; ++k) {
                bytes32 leaf = keccak256(abi.encode("leaf", i, k));
                bytes memory memo = _memo(2 * i + k);
                leaves = bytes.concat(leaves, leaf);
                memos = bytes.concat(memos, memo);
                outputs = bytes.concat(outputs, leaf, sha256(abi.encodePacked("tacit-v2-memo", memo)));
            }
        }
        for (uint256 a; a < 4; ++a) {
            b.exits = bytes.concat(b.exits, _exit(bytes32(a + 1), 1e3, b.feeTo));
            b.pool[a] -= 1e3;
        }
        vm.warp(block.timestamp + 1 days); // every entry overdue: the block must take MAX_FORCED of them

        bytes32[18] memory w = abi.decode(_words(b), (bytes32[18]));
        w[4] = _lh(1, 2 * n, outputs);
        w[5] = _lh(2, 3 * n, abi.encodePacked(nullifiers));
        w[6] = _lh(3, n, abi.encodePacked(anchors));
        TacitBlocksV2.Lists memory l = _lists(b);
        l.leaves = leaves;
        l.memos = memos;
        l.nullifiers = nullifiers;
        l.anchors = anchors;
        bytes memory words = abi.encode(w);
        bytes[] memory proofs = _proofs();
        bytes memory data = abi.encodeCall(TacitBlocksV2.land, (words, proofs, l));
        (uint256 zeros, uint256 nonzeros) = _bytes(data);

        GasMeter meter = new GasMeter();
        vm.cool(address(chain));
        vm.cool(address(v0));
        vm.cool(address(v1));
        vm.cool(address(turns));
        uint256 exec = meter.measure(address(chain), data);
        assertEq(chain.queueDone(), n, "the block took every forced entry");
        assertEq(chain.forcedEscrow(), 0, "and paid every escrow");

        // SP1's Groth16 check under the Praxis key, on the ceremony's sample proof; the two-step Ziren entry's `verify` is one read
        uint256 groth16 = _groth16(meter);
        uint256 calldataGas = 16 * nonzeros + 4 * zeros;
        uint256 floor = 21_000 + 10 * (zeros + 4 * nonzeros);
        uint256 total = 21_000 + calldataGas + exec + groth16 + 5_000;
        if (total < floor) total = floor;
        console2.log("calldata bytes", data.length, "zero", zeros);
        console2.log("calldata gas", calldataGas, "EIP-7623 floor", floor);
        console2.log("land execution, stub verifiers", exec);
        console2.log("SP1 Groth16 check (Praxis sample)", groth16);
        console2.log("transaction, both legs (two-step Ziren entry)", total);
        assertLt(data.length, MEMPOOL_BYTES, "fits the public mempool");
        assertLt(total, TX_GAS_CAP / 4, "well under the transaction gas cap");
    }

    uint256 constant BODY_MASK = 0x3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff3fffffff;

    /// A memo's worth of bytes no compressor or zero-byte discount helps: what a real ML-KEM ciphertext looks like to calldata.
    function _memo(uint256 i) internal pure returns (bytes memory m) {
        m = new bytes(1152);
        for (uint256 at; at < 1152; at += 32) {
            bytes32 x = keccak256(abi.encode("memo", i, at)) | bytes32(uint256(0x0101010101010101010101010101010101010101010101010101010101010101));
            assembly ("memory-safe") {
                mstore(add(add(m, 32), at), x)
            }
        }
    }

    function _bytes(bytes memory data) internal pure returns (uint256 zeros, uint256 nonzeros) {
        for (uint256 i; i < data.length; ++i) {
            if (data[i] == 0) ++zeros;
            else ++nonzeros;
        }
    }

    function _groth16(GasMeter meter) internal returns (uint256) {
        SP1VerifierPraxis v = new SP1VerifierPraxis();
        string memory j = vm.readFile("test/fixtures/praxis-sample-proof.json");
        string[] memory pis = vm.parseJsonStringArray(j, ".public_inputs");
        uint256[5] memory inputs;
        for (uint256 i; i < 5; ++i) {
            inputs[i] = vm.parseUint(pis[i]);
        }
        (,,, uint256[8] memory proof) =
            abi.decode(vm.parseBytes(string.concat("0x", vm.parseJsonString(j, ".encoded_proof"))), (uint256, uint256, uint256, uint256[8]));
        vm.cool(address(v));
        return meter.measure(address(v), abi.encodeWithSignature("verifyProof(uint256[8],uint256[5])", proof, inputs));
    }
}
