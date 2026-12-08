// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console} from "forge-std/Script.sol";
import {TacitBlocksV2, ITurns} from "../src/TacitBlocksV2.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";
import {SP1Verifier as SP1Groth16V610} from "../test/sp1-v6.1.0/v6.1.0/SP1VerifierGroth16.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";

/// No leader: anyone may land.
contract NoTurns is ITurns {
    function turn() external pure returns (address) {
        return address(0);
    }
}

/// Accepts every proof: stands in for SP1's verifier, which this script does not exercise (named as a version's verifier is).
contract SP1AcceptsAll is ISP1Verifier {
    function VERIFIER_HASH() external pure returns (bytes32) {
        return keccak256("SP1AcceptsAll");
    }

    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {}
}

/// Stands in for TAC, DAI and wstETH (the blocks this script lands move ETH only).
contract NoToken {
    function decimals() external pure returns (uint8) {
        return 18;
    }
}

/// @notice Lands one proven block on a fresh TacitBlocksV2 on a local node, its hash leg the shrink verifier OPSuccinct generated for
///         the block program (`SHRINK_ENTRY`), the block from `ziren-block/host --prove <dir> --block deposits` (`BLOCK_DIR`, which
///         holds `block.json` and the Ziren packet `raw.bin`). `STEP=deploy` deploys the chain where the block was built for it (the
///         first contract of `LANDER_KEY`) and makes the block's deposits; set the next block's time to the block's
///         (`evm_setNextBlockTimestamp`), then `STEP=land` lands it and checks the state it moves to. With `SP1_VKEY` (the SP1 block
///         program's key) the SP1 leg is real too: SP1's v6.1.0 Groth16 verifier and the proof in `sp1-proof.bin`
///         (`sp1-block/host --groth16`), over the Tacit Praxis ceremony's key with `SP1_KEY=praxis` (`SP1VerifierPraxis`; the
///         proof made with that key in SP1's Groth16 files) or over Succinct's otherwise; without it the SP1 leg is a stand-in
///         that accepts anything. With `ZIREN_TWO_STEP=true` the Ziren entry is a two-step or streaming build that has settled the
///         proof before `STEP=land` (`begin`, then `finish` or each `step`), which then sends no Ziren packet. The chain caps no asset, as the host's blocks are
///         built on the uncapped genesis (`State::genesis`); its deposits are made, and refunded, to `DEPLOYER_KEY`'s address, which
///         the landing names for each.
contract LandBlock is Script {
    uint256 constant UNIT = 1e10;

    function run() external {
        string memory dir = vm.envString("BLOCK_DIR");
        string memory json = vm.readFile(string.concat(dir, "/block.json"));
        uint256 key = vm.envUint("DEPLOYER_KEY");
        address lander = vm.computeCreateAddress(vm.addr(vm.envUint("LANDER_KEY")), 0);
        if (keccak256(bytes(vm.envString("STEP"))) == keccak256("deploy")) {
            vm.startBroadcast(key);
            address[] memory set = new address[](2);
            set[0] = address(new ZirenBlockVerifier(IZirenProofVerifier(vm.envAddress("SHRINK_ENTRY"))));
            bytes32 sp1Key = vm.envOr("SP1_VKEY", bytes32(0));
            bool praxis = keccak256(bytes(vm.envOr("SP1_KEY", string("succinct")))) == keccak256("praxis");
            ISP1Verifier sp1 = sp1Key == bytes32(0)
                ? ISP1Verifier(address(new SP1AcceptsAll()))
                : praxis ? ISP1Verifier(address(new SP1VerifierPraxis())) : ISP1Verifier(address(new SP1Groth16V610()));
            set[1] = address(new SP1BlockVerifier(sp1, sp1Key == bytes32(0) ? bytes32(uint256(1)) : sp1Key));
            ITurns turns = new NoTurns();
            address[3] memory tokens = [address(new NoToken()), address(new NoToken()), address(new NoToken())];
            ITacitV2Hasher hasher = ITacitV2Hasher(address(new TacitV2Hasher()));
            vm.stopBroadcast();
            vm.startBroadcast(vm.envUint("LANDER_KEY"));
            uint256 none = type(uint256).max;
            TacitBlocksV2 chain = new TacitBlocksV2(
                set,
                vm.addr(key),
                vm.parseJsonBytes32(json, ".relation"),
                turns,
                600,
                10 minutes,
                tokens[0],
                tokens[1],
                tokens[2],
                vm.parseJsonBytes32(json, ".emptyRoot"),
                [none, none, none, none],
                bytes32(0),
                hasher, 0
            );
            vm.stopBroadcast();
            require(address(chain) == lander, "not the contract the block was built for");
            require(chain.state() == vm.parseJsonBytes32(json, ".prev"), "not the block's state before");
            bytes memory records = vm.parseJsonBytes(json, ".deposits");
            vm.startBroadcast(key);
            for (uint256 at; at < records.length; at += 128) {
                (bytes32 asset, uint256 shares, bytes32 body, uint256 amount) =
                    abi.decode(_slice(records, at, 128), (bytes32, uint256, bytes32, uint256));
                chain.deposit{value: amount * UNIT}(asset, shares, amount, body, vm.addr(key));
            }
            vm.stopBroadcast();
            console.log("chain", address(chain));
        } else {
            TacitBlocksV2 chain = TacitBlocksV2(lander);
            TacitBlocksV2.Lists memory l;
            l.leaves = vm.parseJsonBytes(json, ".leaves");
            l.memos = vm.parseJsonBytes(json, ".memos");
            l.nullifiers = _words(vm.parseJsonBytes(json, ".nullifiers"));
            l.anchors = _words(vm.parseJsonBytes(json, ".anchors"));
            l.deposits = vm.parseJsonBytes(json, ".deposits");
            l.exits = vm.parseJsonBytes(json, ".exits");
            if (vm.keyExistsJson(json, ".migrations")) {
                l.migrations = vm.parseJsonBytes(json, ".migrations");
                l.migrationTotals = vm.parseJsonBytes(json, ".migrationTotals");
            }
            l.refunds = new address[](l.deposits.length / 128);
            for (uint256 i; i < l.refunds.length; ++i) {
                l.refunds[i] = vm.addr(key);
            }
            bytes[] memory proofs = new bytes[](2);
            // a two-step or streaming shrink verifier has already settled the proof and reads none of it here
            proofs[0] = vm.envOr("ZIREN_TWO_STEP", false) ? bytes("") : vm.readFileBinary(string.concat(dir, "/raw.bin"));
            proofs[1] = vm.envOr("SP1_VKEY", bytes32(0)) == bytes32(0) ? bytes(hex"00") : vm.readFileBinary(string.concat(dir, "/sp1-proof.bin"));
            vm.warp(vm.parseJsonUint(json, ".time"));
            vm.startBroadcast(key);
            chain.land(vm.parseJsonBytes(json, ".publicValues"), proofs, l);
            vm.stopBroadcast();
            require(chain.state() == vm.parseJsonBytes32(json, ".next"), "not the state the block moves to");
            console.log("landed at height", chain.height());
        }
    }

    function _slice(bytes memory b, uint256 from, uint256 len) internal pure returns (bytes memory out) {
        out = new bytes(len);
        for (uint256 i; i < len; ++i) {
            out[i] = b[from + i];
        }
    }

    function _words(bytes memory b) internal pure returns (bytes32[] memory w) {
        w = new bytes32[](b.length / 32);
        for (uint256 i; i < w.length; ++i) {
            w[i] = bytes32(_slice(b, 32 * i, 32));
        }
    }
}
