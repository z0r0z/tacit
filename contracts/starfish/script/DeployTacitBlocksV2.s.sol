// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2, ITurns} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";
import {FixedTurns} from "../src/FixedTurns.sol";

interface IERC20Metadata {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @notice Deploys TacitBlocks v2: SP1's verifier over the Tacit Praxis ceremony's key, the two legs of the verifier set (the
///         hash-based Ziren leg first, then SP1), the chain with its four assets and caps, and its deposit boxes.
///
///         The ops multisig and TAC are read from contracts/deployments/1.json (`engineAdmin`, `tacToken`), never typed here.
///         DAI and wstETH are Ethereum's own, and on mainnet each is checked on chain (symbol and 18 decimals) before anything is
///         deployed. From the environment:
///         - ZIREN_VERIFIER: the shrink verifier the ported OPSuccinct generator built for the block program, already deployed
///           by its own tooling (it fixes the program's key);
///         - SP1_PROGRAM_VKEY: the SP1 block program's key (`sp1-block/host` prints it);
///         - RELATION_ID and EMPTY_ROOT: the spend relation's id and its empty note tree's root (a block's `block.json` carries
///           both as `relation` and `emptyRoot`);
///         - CAP_ETH, CAP_TAC, CAP_DAI, CAP_WSTETH: the most base units the chain may answer for in each asset;
///         - LEADER (one leader for every turn, `FixedTurns`) or TURNS (an `ITurns` already deployed, e.g. TacitSeats);
///         - WINDOW and FORCE_DELAY (seconds; default 600 and 3,600);
///         - DAI and WSTETH may stand in for the mainnet tokens on another chain only.
contract DeployTacitBlocksV2 is Script {
    address constant DAI_MAINNET = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant WSTETH_MAINNET = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;

    function run() external {
        string memory json = vm.readFile("../deployments/1.json");
        address ops = vm.parseJsonAddress(json, ".engineAdmin");
        address tac = vm.parseJsonAddress(json, ".tacToken");
        address dai = vm.envOr("DAI", DAI_MAINNET);
        address wsteth = vm.envOr("WSTETH", WSTETH_MAINNET);
        address shrink = vm.envAddress("ZIREN_VERIFIER");
        bytes32 sp1Program = vm.envBytes32("SP1_PROGRAM_VKEY");
        bytes32 relation = vm.envBytes32("RELATION_ID");
        bytes32 emptyRoot = vm.envBytes32("EMPTY_ROOT");
        uint256[4] memory caps = [vm.envUint("CAP_ETH"), vm.envUint("CAP_TAC"), vm.envUint("CAP_DAI"), vm.envUint("CAP_WSTETH")];
        uint256 window = vm.envOr("WINDOW", uint256(600));
        uint256 forceDelay = vm.envOr("FORCE_DELAY", uint256(1 hours));
        address turns = vm.envOr("TURNS", address(0));
        address leader = vm.envOr("LEADER", address(0));
        require((turns == address(0)) != (leader == address(0)), "set one of TURNS and LEADER");
        if (block.chainid == 1) {
            require(ops.code.length == 45, "ops multisig: not the 45-byte multisig clone");
            require(tac.code.length != 0, "TAC: no code");
            require(dai == DAI_MAINNET && wsteth == WSTETH_MAINNET, "mainnet takes Ethereum's own DAI and wstETH");
            _token(dai, "DAI");
            _token(wsteth, "wstETH");
        }
        require(shrink.code.length != 0, "Ziren verifier: no code");
        require(turns == address(0) || turns.code.length != 0, "turns: no code");

        vm.startBroadcast();
        if (turns == address(0)) turns = address(new FixedTurns(leader));
        SP1VerifierPraxis sp1 = new SP1VerifierPraxis();
        address[] memory set = new address[](2);
        set[0] = address(new ZirenBlockVerifier(IZirenProofVerifier(shrink)));
        set[1] = address(new SP1BlockVerifier(ISP1Verifier(address(sp1)), sp1Program));
        TacitBlocksV2 chain =
            new TacitBlocksV2(set, ops, relation, ITurns(turns), window, forceDelay, tac, dai, wsteth, emptyRoot, caps);
        TacitV2Boxes boxes = new TacitV2Boxes(chain);
        vm.stopBroadcast();

        console2.log("TacitBlocksV2", address(chain));
        console2.log("TacitV2Boxes", address(boxes));
        console2.log("Ziren leg", set[0], "SP1 leg", set[1]);
        console2.log("SP1 verifier (Praxis key)", address(sp1));
        console2.log("turns", turns);
        console2.log("governance (ops multisig)", ops);
    }

    function _token(address token, string memory symbol) internal view {
        require(keccak256(bytes(IERC20Metadata(token).symbol())) == keccak256(bytes(symbol)), "token: not the symbol expected");
        require(IERC20Metadata(token).decimals() == 18, "token: not 18 decimals");
    }
}
