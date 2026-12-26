// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console} from "forge-std/Script.sol";
import {TidePool} from "../src/TidePool.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {ScaledToken} from "../src/ScaledToken.sol";
import {LpZap, IBlocksChain} from "../src/LpZap.sol";
import {LpExitBoxes} from "../src/LpExitBoxes.sol";
import {AcceptingVerifier, NoTurns, PermitToken} from "../test/TacitV2PeripheryMocks.sol";

/// Publishes a block's record as the chain does, for tests/tide-exit-recover-fork.mjs: the same `Published` event and `Lists` struct as TidePool,
/// so the log's bytes are what the contract's own ABI makes, and keeps the `owed` credit a landed exit leaves. It lands no block and holds no money: the stub
/// verifier cannot land a real block on a fork, so this stands in for the chain's address in the recovery's two reads of it (the log and `owed`).
contract PublishedEmitter {
    struct Lists {
        bytes leaves;
        bytes memos;
        bytes32[] nullifiers;
        bytes32[] anchors;
        bytes deposits;
        bytes exits;
        address[] refunds;
        bytes migrations;
        bytes migrationTotals;
    }
    event Published(uint256 indexed height, bytes publicValues, Lists lists);

    /// What a landed exit credits its address in the chain's `owed` (TidePool.owed(asset, to)), in the slot token's base units: a value unit is 1e10 of them.
    mapping(bytes32 => mapping(address => uint256)) public owed;

    function emitExit(uint256 height, uint256 asset, uint256 paid, address to) external {
        owed[bytes32(asset)][to] += paid * 1e10;
        Lists memory l;
        l.exits = abi.encodePacked(asset, paid, uint256(uint160(to)));
        emit Published(height, new bytes(18 * 32), l);
    }
}

/// The Tide Pool's SPX slot with its LP exit boxes on a local mainnet fork (anvil): the chain (stub verifier), the slot's LpZap and LpExitBoxes, and the emitter above.
contract TideExitRecoverFork is Script {
    address constant PAIR = 0x52c77b0CB827aFbAD022E6d6CAF2C44452eDbc39;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant PEPE_PAIR = 0xA43fe16908251ee70EF74718545e4FE6C5cCEc9f;
    address constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;

    function run() external {
        require(block.chainid == 1, "a mainnet fork only");
        vm.startBroadcast();
        ScaledToken wrapper = new ScaledToken("Tide Pool SPX/WETH LP", "tSPXLP", PAIR, 4);
        address[] memory set = new address[](1);
        set[0] = address(new AcceptingVerifier());
        TidePool chain = new TidePool(
            set, address(0), bytes32(uint256(0x5bd)), new NoTurns(), 600, 10 minutes,
            [address(wrapper), PEPE_PAIR, BOLD, address(new PermitToken("Placeholder", "P4"))], bytes32(uint256(0xe0)),
            ITacitV2Hasher(address(new TacitV2Hasher())), 0, 0
        );
        LpZap zap = new LpZap(IBlocksChain(address(chain)), bytes32(uint256(1)), PAIR, WETH, PERMIT2);
        LpExitBoxes boxes = new LpExitBoxes(zap);
        PublishedEmitter emitter = new PublishedEmitter();
        vm.stopBroadcast();
        console.log("CHAIN", address(chain));
        console.log("ZAP", address(zap));
        console.log("WRAPPER", address(wrapper));
        console.log("EXITBOXES", address(boxes));
        console.log("EMITTER", address(emitter));
    }
}
