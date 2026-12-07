// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2, ITurns} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";
import {FixedTurns} from "../src/FixedTurns.sol";
import {TacitV2Zap} from "../src/TacitV2Zap.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";

interface IERC20Metadata {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
}

/// @notice Deploys TacitBlocks v2: SP1's verifier over the Tacit Praxis ceremony's key, the two legs of the verifier set (the
///         hash-based Ziren leg first, then SP1), the exodus hashes (`TacitV2Hasher`), the chain with its four assets and caps, its
///         deposit boxes (which v1 payouts pay, and which collect the live Tacit chain's exit credits for TAC), and the
///         one-transaction deposit zap.
///
///         Which block programs the legs check is read from the committed `programs/pins.json`, never from the environment:
///         `sp1.vkey`, the SP1 block program's key, which the SP1 leg pins (checked once it is made), and `ziren.entry_codehash`,
///         the code hash of the shrink entry OPSuccinct's generator built for the Ziren block program (`ziren.program_vkey`), which
///         `ZIREN_VERIFIER` must have before anything is deployed and which the Ziren leg records. That entry must be the streaming
///         build (its dispatch has `begin`, `step` and `verify`): the pinned Ziren's one-transaction verifier is past the
///         16,777,216-gas transaction cap, and the two-step build's `finish` carries about 280 KB, over the public mempool's limit
///         (and over the cap under EIP-7976's calldata floor), while each streaming transaction carries at most about 115 KB. And
///         `exodus.hasher_codehash`, the runtime code hash of `TacitV2Hasher` as this repository's foundry.toml compiles it, which
///         the hasher deployed here must have before the chain that takes it is deployed. Every pin is a 0x-prefixed 32-byte hex
///         string.
///
///         The ops multisig and TAC are read from contracts/deployments/1.json (`engineAdmin`, `tacToken`), never typed here.
///         DAI and wstETH are Ethereum's own, and on mainnet each is checked on chain (symbol and 18 decimals) before anything is
///         deployed, as are Permit2 (the canonical one, with code), which the zap takes, and the live Tacit chain (whose `TAC` must
///         be the chain's TAC), which the boxes take. From the environment:
///         - ZIREN_VERIFIER: the streaming shrink entry, already deployed by its own tooling;
///         - RELATION_ID and EMPTY_ROOT: the spend relation's id and its empty note tree's root (a block's `block.json` carries
///           both as `relation` and `emptyRoot`);
///         - CAP_ETH, CAP_TAC, CAP_DAI, CAP_WSTETH: the most base units the chain holds for each asset's notes, counted in whole
///           value units (the genesis state commits them: a leader's genesis is `State::genesis_capped` with the caps logged here);
///         - LEADER (one leader for every turn, `FixedTurns`) or TURNS (an `ITurns` already deployed, e.g. TacitSeats);
///         - WINDOW and FORCE_DELAY (seconds; default 600 and 3,600);
///         - DAI, WSTETH, PERMIT2 and LIVE_CHAIN may stand in for the mainnet ones on another chain only (LIVE_CHAIN defaults to
///           none there: no TAC box then collects a live-chain credit).
contract DeployTacitBlocksV2 is Script {
    address public constant DAI_MAINNET = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address public constant WSTETH_MAINNET = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address public constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address public constant LIVE_CHAIN_MAINNET = 0x00000000000A9147fFd8d41D152d730cA5F84E6c;
    string constant PINS = "programs/pins.json";

    /// What `programs/pins.json` fixes: each leg's program (its ELF's SHA-256 and its key), the Ziren shrink entry's code hash and
    /// the exodus hasher's.
    struct Pins {
        bytes32 sp1Elf;
        bytes32 sp1Vkey;
        bytes32 zirenElf;
        bytes32 zirenVkey;
        bytes32 zirenEntry;
        bytes32 hasher;
    }

    /// Every input of a deployment.
    struct Config {
        address ops;
        address tac;
        address dai;
        address wsteth;
        address permit2;
        address live;
        Pins pins;
        address shrink;
        bytes32 relation;
        bytes32 emptyRoot;
        uint256[4] caps;
        uint256 window;
        uint256 forceDelay;
        address turns;
        address leader;
    }

    /// What a deployment made.
    struct Deployed {
        TacitBlocksV2 chain;
        TacitV2Boxes boxes;
        TacitV2Zap zap;
        ZirenBlockVerifier zirenLeg;
        SP1BlockVerifier sp1Leg;
        SP1VerifierPraxis sp1;
        TacitV2Hasher hasher;
        address turns;
    }

    function run() external {
        deploy(config());
    }

    /// @notice The inputs, from `../deployments/1.json`, `programs/pins.json` and the environment (see above).
    function config() public view returns (Config memory c) {
        string memory json = vm.readFile("../deployments/1.json");
        c.ops = vm.parseJsonAddress(json, ".engineAdmin");
        c.tac = vm.parseJsonAddress(json, ".tacToken");
        c.dai = vm.envOr("DAI", DAI_MAINNET);
        c.wsteth = vm.envOr("WSTETH", WSTETH_MAINNET);
        c.permit2 = vm.envOr("PERMIT2", PERMIT2);
        c.live = vm.envOr("LIVE_CHAIN", block.chainid == 1 ? LIVE_CHAIN_MAINNET : address(0));
        c.pins = readPins(vm.readFile(PINS));
        c.shrink = vm.envAddress("ZIREN_VERIFIER");
        c.relation = vm.envBytes32("RELATION_ID");
        c.emptyRoot = vm.envBytes32("EMPTY_ROOT");
        c.caps = [vm.envUint("CAP_ETH"), vm.envUint("CAP_TAC"), vm.envUint("CAP_DAI"), vm.envUint("CAP_WSTETH")];
        c.window = vm.envOr("WINDOW", uint256(600));
        c.forceDelay = vm.envOr("FORCE_DELAY", uint256(1 hours));
        c.turns = vm.envOr("TURNS", address(0));
        c.leader = vm.envOr("LEADER", address(0));
    }

    /// @notice Checks `c` (on mainnet against the chain's own contracts), deploys, and checks what it deployed against the pins.
    function deploy(Config memory c) public returns (Deployed memory d) {
        require((c.turns == address(0)) != (c.leader == address(0)), "set one of TURNS and LEADER");
        if (block.chainid == 1) {
            require(c.ops.code.length == 45, "ops multisig: not the 45-byte multisig clone");
            require(c.tac.code.length != 0, "TAC: no code");
            require(c.dai == DAI_MAINNET && c.wsteth == WSTETH_MAINNET, "mainnet takes Ethereum's own DAI and wstETH");
            _token(c.dai, "DAI");
            _token(c.wsteth, "wstETH");
            require(c.permit2 == PERMIT2, "mainnet takes the canonical Permit2");
            require(
                c.live == LIVE_CHAIN_MAINNET && ILiveTacitChain(c.live).TAC() == c.tac, "live chain: not the one whose TAC is the chain's"
            );
        }
        require(c.permit2.code.length != 0, "Permit2: no code");
        require(c.live == address(0) || c.live.code.length != 0, "live chain: no code");
        checkZirenEntry(c.shrink, c.pins.zirenEntry);
        require(c.turns == address(0) || c.turns.code.length != 0, "turns: no code");

        vm.startBroadcast();
        d.turns = c.turns == address(0) ? address(new FixedTurns(c.leader)) : c.turns;
        d.sp1 = new SP1VerifierPraxis();
        d.zirenLeg = new ZirenBlockVerifier(IZirenProofVerifier(c.shrink));
        d.sp1Leg = new SP1BlockVerifier(ISP1Verifier(address(d.sp1)), c.pins.sp1Vkey);
        address[] memory set = new address[](2);
        set[0] = address(d.zirenLeg);
        set[1] = address(d.sp1Leg);
        d.hasher = new TacitV2Hasher();
        require(address(d.hasher).codehash == c.pins.hasher, "exodus hasher: not the pinned code");
        d.chain = new TacitBlocksV2(
            set,
            c.ops,
            c.relation,
            ITurns(d.turns),
            c.window,
            c.forceDelay,
            c.tac,
            c.dai,
            c.wsteth,
            c.emptyRoot,
            c.caps,
            ITacitV2Hasher(address(d.hasher))
        );
        d.boxes = new TacitV2Boxes(d.chain, ILiveTacitChain(c.live));
        d.zap = new TacitV2Zap(d.chain, c.permit2);
        vm.stopBroadcast();

        require(d.zirenLeg.SHRINK_CODEHASH() == c.pins.zirenEntry, "Ziren leg: not the pinned entry");
        require(d.sp1Leg.PROGRAM_VKEY() == c.pins.sp1Vkey, "SP1 leg: not the pinned program");
        console2.log("TacitBlocksV2", address(d.chain));
        console2.log("TacitV2Boxes", address(d.boxes), "live chain", c.live);
        console2.log("box code hash (each wallet's Lander takes it):");
        console2.logBytes32(d.boxes.BOX_CODE_HASH());
        console2.log("TacitV2Zap", address(d.zap));
        console2.log("Ziren leg", set[0], "SP1 leg", set[1]);
        console2.log("SP1 verifier (Praxis key)", address(d.sp1));
        console2.log("exodus hasher", address(d.hasher));
        console2.log("turns", d.turns);
        console2.log("governance (ops multisig)", c.ops);
        console2.log("pinned SP1 program key, Ziren program key, Ziren entry code hash:");
        console2.logBytes32(c.pins.sp1Vkey);
        console2.logBytes32(c.pins.zirenVkey);
        console2.logBytes32(c.pins.zirenEntry);
        console2.log("caps in value units (ETH, TAC, DAI, wstETH), which the genesis state commits:");
        console2.log(d.chain.ETH_CAP(), d.chain.TAC_CAP(), d.chain.DAI_CAP(), d.chain.WSTETH_CAP());
        console2.log("genesis state:");
        console2.logBytes32(d.chain.state());
    }

    /// @notice The pins `json` holds (`programs/pins.json`): every one there, none zero.
    function readPins(string memory json) public pure returns (Pins memory p) {
        p.sp1Elf = vm.parseJsonBytes32(json, ".sp1.elf_sha256");
        p.sp1Vkey = vm.parseJsonBytes32(json, ".sp1.vkey");
        p.zirenElf = vm.parseJsonBytes32(json, ".ziren.elf_sha256");
        p.zirenVkey = vm.parseJsonBytes32(json, ".ziren.program_vkey");
        p.zirenEntry = vm.parseJsonBytes32(json, ".ziren.entry_codehash");
        p.hasher = vm.parseJsonBytes32(json, ".exodus.hasher_codehash");
        require(
            p.sp1Elf != 0 && p.sp1Vkey != 0 && p.zirenElf != 0 && p.zirenVkey != 0 && p.zirenEntry != 0 && p.hasher != 0,
            "pins: a pin is zero"
        );
    }

    /// @notice That `entry` is the pinned shrink entry (`codehash`) and the streaming build: `begin(bytes,bytes32)`,
    ///         `step(uint256,bytes,bytes)` and `verify(bytes,bytes32)` are in its dispatch.
    function checkZirenEntry(address entry, bytes32 codehash) public view {
        require(entry.code.length != 0, "Ziren entry: no code");
        require(entry.codehash == codehash, "Ziren entry: not the pinned code");
        bytes memory code = entry.code;
        require(
            _dispatches(code, bytes4(keccak256("begin(bytes,bytes32)")))
                && _dispatches(code, bytes4(keccak256("step(uint256,bytes,bytes)")))
                && _dispatches(code, bytes4(keccak256("verify(bytes,bytes32)"))),
            "Ziren entry: not the streaming build"
        );
    }

    /// @dev Whether `code` pushes `selector` with a PUSH4, as a function dispatch does, reading its instructions from the start (a
    ///      PUSH's data is no instruction).
    function _dispatches(bytes memory code, bytes4 selector) internal pure returns (bool) {
        for (uint256 i; i < code.length; ++i) {
            uint8 op = uint8(code[i]);
            if (op == 0x63 && i + 4 < code.length && bytes4(bytes.concat(code[i + 1], code[i + 2], code[i + 3], code[i + 4])) == selector) {
                return true;
            }
            if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
        }
        return false;
    }

    function _token(address token, string memory symbol) internal view {
        require(keccak256(bytes(IERC20Metadata(token).symbol())) == keccak256(bytes(symbol)), "token: not the symbol expected");
        require(IERC20Metadata(token).decimals() == 18, "token: not 18 decimals");
    }
}
