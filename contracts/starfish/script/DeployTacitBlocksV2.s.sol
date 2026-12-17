// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {Vm} from "forge-std/Vm.sol";
import {TacitBlocksV2, ITurns, SwitchedTac} from "../src/TacitBlocksV2.sol";
import {TacitV2Boxes, TacitV2Box, ILiveTacitChain} from "../src/TacitV2Boxes.sol";
import {ZirenBlockVerifier, IZirenProofVerifier} from "../src/ZirenBlockVerifier.sol";
import {IZirenStream} from "../src/IZirenStream.sol";
import {SP1BlockVerifier, ISP1Verifier} from "../src/SP1BlockVerifier.sol";
import {SP1VerifierPraxis} from "../src/sp1-praxis/SP1VerifierPraxis.sol";
import {FixedTurns} from "../src/FixedTurns.sol";
import {TacitSeatsV2, IERC20Seats} from "../src/TacitSeatsV2.sol";
import {TacitV2Zap} from "../src/TacitV2Zap.sol";
import {TacitV2Hasher, ITacitV2Hasher} from "../src/TacitV2Hasher.sol";
import {TacitV2Calls, ICallsCore} from "../src/TacitV2Calls.sol";
import {TacitV2Lens} from "../src/TacitV2Lens.sol";
import {ZirenStreamGate, IZirenStream, IBlocksCheck} from "../src/ZirenStreamGate.sol";

interface IERC20Metadata {
    function symbol() external view returns (string memory);
    function decimals() external view returns (uint8);
    function balanceOf(address who) external view returns (uint256);
}

/// CreateX, at one address on every chain: a CREATE3 deployment's address depends on its salt alone, and for a salt that starts with
/// the deployer's address and a zero byte, on that deployer (no one else reaches it) and on no chain id (the same on every chain).
interface ICreateX {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address);
    function computeCreate3Address(bytes32 salt) external view returns (address);
}

/// @notice Deploys TacitBlocks v2: SP1's verifier over the Tacit Praxis ceremony's key, the two legs of the verifier set (the
///         hash-based Ziren leg first, then SP1), the exodus hashes (`TacitV2Hasher`), the chain with its four assets and caps, its
///         deposit boxes (which v1 payouts pay, and which collect the live Tacit chain's exit credits for TAC), the
///         one-transaction deposit zap, the exit-and-call router (`TacitV2Calls`), the lens that answers `check` for the chain
///         (`TacitV2Lens`) and the hash leg's streaming gate over that lens and the entry (`ZirenStreamGate`).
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
///         `code` pins the code itself: the hash of each contract's creation code as this repository's foundry.toml compiles it
///         (`TacitBlocksV2`, `TacitV2Boxes`, `TacitV2Box`, whose hash is the boxes' `BOX_CODE_HASH` every box address is derived
///         from, `TacitV2Zap`, `TacitV2Calls`, `TacitV2Lens`, `ZirenStreamGate`, both legs, `SP1VerifierPraxis`, `FixedTurns` and `TacitSeatsV2`), checked before anything is
///         deployed, and `ziren_kernels_hash`, the hash over the (address, code hash) list of the kernel contracts the Ziren entry
///         calls (`kernels(i)` for i below `kernelCount()`, each of which must be contract code that runs only itself, as the
///         Ziren leg requires of the entry). Once deployed, each contract's runtime code is checked to be the pinned creation
///         code run with its arguments at its address, and the immutables the chain, the legs, the boxes and the zap hold are
///         checked against the inputs (`verifyDeployment`). `check()` runs those post-deploy checks alone, sending nothing,
///         against the CREATE3 places, for anyone to rerun later; `codePins()` prints the hashes this repository compiles.
///
///         Each contract goes to the address its salt in `script/create3.json` gives through CreateX's CREATE3, every salt the
///         deployer's own (its address, then a zero byte), so the addresses are fixed before anything is deployed and do not depend
///         on any constructor argument. Before broadcasting, each salt is checked to be the deployer's and to give its address with
///         nothing there yet; the broadcaster is the deployer, and each contract is checked to land where its salt says. Mainnet
///         takes only CREATE3; elsewhere CREATE3=false deploys with plain CREATE from the broadcaster.
///
///         The ops multisig and TAC are read from contracts/deployments/1.json (`engineAdmin`, `tacToken`), never typed here.
///         DAI and wstETH are Ethereum's own, and on mainnet each is checked on chain (symbol and 18 decimals) before anything is
///         deployed, as are Permit2 (the canonical one, with code), which the zap takes, and the live Tacit chain (whose `TAC` must
///         be the chain's TAC), which the boxes take. From the environment:
///         - ZIREN_VERIFIER: the streaming shrink entry, already deployed by its own tooling;
///         - RELATION_ID and EMPTY_ROOT: the spend relation's id and its empty note tree's root (a real block's `block.json`
///           carries both as `relation` and `emptyRoot`; a test fixture's are a stand-in relation's). The script refuses any
///           EMPTY_ROOT but the empty tree's under the hasher, and the chain keeps it in its code (`EMPTY_NOTE_ROOT`);
///         - CAP_ETH, CAP_TAC, CAP_DAI, CAP_WSTETH: the most base units the chain holds for each asset's notes at first, counted in
///           whole value units (default the pilot's: 10 ETH, 100,000 TAC, 25,000 DAI and 10 wstETH; type(uint256).max for none),
///           which the ops multisig sets anew after (`setCaps`);
///         - one of HOUSE (deploy `TacitSeatsV2`: leaders by staked TAC seats, HOUSE holding HOUSE_SEATS standing seats, default 10;
///           a seat's stake and slot length are the live TacitSeats' terms on mainnet, else SEAT_STAKE and SLOT_BLOCKS), LEADER (one
///           leader for every turn, `FixedTurns`) or TURNS (an `ITurns` already deployed); on mainnet, with none set, HOUSE is the
///           protocol's leader (`HOUSE_LEADER`);
///         - WINDOW and FORCE_DELAY (seconds; default 1,200 and 3,600, the only values mainnet takes), MIN_FORCED_LEN (default 65,536) and
///           FORCE_FEE (default 0.001 ether), both also fixed on mainnet;
///         - TAC_SALT (default zero off mainnet; on mainnet fixed to `TAC_SALT_MAINNET`, whose address is `SWITCHED_TAC_MAINNET`; both are a
///           pair mined for the core place fixed on 14 Dec 2026, and mainnet refuses with a named message while either is zero): the
///           CREATE2 salt of the TAC `switchTac` would make, which fixes its address now (`SWITCHED_TAC`); mine it against
///           `keccak256(type(SwitchedTac).creationCode)` and the chain's own CREATE3 address for a short one;
///         - CREATE3 (default true on mainnet, false elsewhere): deploy to the addresses of the places file, `script/create3.json` or the file
///           CREATE3_PLACES names (the new deployment's places: drop its file in, no code to edit);
///         - DAI, WSTETH, PERMIT2 and LIVE_CHAIN may stand in for the mainnet ones on another chain only (LIVE_CHAIN defaults to
///           none there: no TAC box then collects a live-chain credit).
///
///         RECOVERY (by hand, with `cast`, after a run that stopped part way). Each contract is one transaction (CreateX makes the proxy
///         and the contract atomically), so a place is either empty or holds a finished contract. Nothing can be squatted meanwhile:
///         every salt starts with the deployer's address, so no one else reaches a place. To go on: (1) `cast codesize <place>` for each
///         of the eleven places in `script/create3.json`, and `cast nonce <deployer>`; (2) for each place that holds code, `cast keccak
///         $(cast code <place>)` must equal the runtime hash its creation code gives at that address (`check()` states it, and a
///         place that holds anything else is lost: a place is never made twice, so a different contract needs a different salt, and
///         every contract whose constructor names it is made again); (3) re-run `check()`'s creation checks on each finished place
///         (`checkCreationFound`, `checkCreation`); (4) send the missing ones in the script's order (turns, sp1, zirenLeg, sp1Leg, hasher,
///         chain, boxes, zap, calls, lens, gate) with `cast send <CreateX> "deployCreate3(bytes32,bytes)" <salt> <init code>` from the deployer, the
///         init code being `creationOf` for that place (the pinned creation code and its constructor arguments); (5) run `check()`.
///         `forge script --resume` over the saved broadcast file is the other way. Anyone can send ETH or tokens to a place before it
///         is made. That does not stop a deployment (only the freeze reads balances, and it pays no more than a pool's worth):
///         the checks warn, and the extra value stays with the place. Code and storage that are not the expected ones still refuse.
interface ITacitSeatsTerms {
    function SEAT() external view returns (uint256);
    function SLOT_BLOCKS() external view returns (uint256);
}

contract DeployTacitBlocksV2 is Script {
    /// The live chain's TacitSeats on Ethereum mainnet, whose seat terms TacitSeatsV2 takes.
    address internal constant TACIT_SEATS = 0x00000000001F703eAE70De3B528213E4802790Fb;
    /// The protocol's leader, which holds the live TacitSeats' house seats.
    address internal constant HOUSE_LEADER = 0x841d93ae315E3D9AF5Fd98C09299CA62148Ff65d;

    address public constant DAI_MAINNET = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address public constant WSTETH_MAINNET = 0x7f39C581F595B53c5cb19bD0b3f8dA6c935E2Ca0;
    address public constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address public constant LIVE_CHAIN_MAINNET = 0x00000000000A9147fFd8d41D152d730cA5F84E6c;
    address public constant CREATEX = 0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed;
    /// @notice The ops multisig, governance of every Tacit contract: `contracts/deployments/1.json` `engineAdmin`, which
    ///         `tools/verify-roles.mjs` checks against the live role holders (`docs/DEPLOYMENTS.md` lists it). Mainnet takes no other.
    address public constant OPS_MULTISIG = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;
    /// @notice The pilot's caps in base units, the most a mainnet deployment starts with (governance sets them anew after).
    uint256 public constant PILOT_CAP_ETH = 10 ether;
    uint256 public constant PILOT_CAP_TAC = 100_000 ether;
    uint256 public constant PILOT_CAP_DAI = 25_000 ether;
    uint256 public constant PILOT_CAP_WSTETH = 10 ether;
    /// @notice The launch values mainnet takes exactly, whatever the environment says (a deployment's timings and policy are fixed
    ///         at deploy, so a mistyped one is a different protocol, not a tuning): WINDOW (the leader's exclusive turn after a landing,
    ///         seconds), FORCE_DELAY (seconds), MIN_FORCED_LEN (bytes), FORCE_FEE (wei) and the seats the house starts with.
    uint256 public constant LAUNCH_WINDOW = 1200;
    uint256 public constant LAUNCH_FORCE_DELAY = 1 hours;
    uint256 public constant LAUNCH_MIN_FORCED_LEN = 65_536;
    uint256 public constant LAUNCH_FORCE_FEE = 0.001 ether;
    uint256 public constant LAUNCH_HOUSE_SEATS = 10;
    uint256 internal constant ENTRY_SLOTS = 80;
    /// @dev What CreateX's `deployCreate3` emits, in this order (read from its verified ABI and from the real creation transactions of this
    ///      deployment): `Create3ProxyContractCreation(address indexed newContract, bytes32 indexed salt)` for the proxy it makes (`newContract`
    ///      is the proxy, `salt` the guarded salt), then the ONE-argument `ContractCreation(address indexed newContract)` for the contract at the
    ///      place. The two-argument `ContractCreation(address,bytes32)` is `deployCreate2`'s, never `deployCreate3`'s.
    bytes32 internal constant CONTRACT_CREATION = keccak256("ContractCreation(address)");
    bytes32 internal constant CREATE3_PROXY_CREATION = keccak256("Create3ProxyContractCreation(address,bytes32)");
    /// @dev The init code of the proxy CreateX makes with CREATE2 (guarded salt) to create the contract at a CREATE3 place.
    bytes32 internal constant CREATE3_PROXY_INITCODE_HASH = keccak256(hex"67363d3d37363d34f03d5260086018f3");
    /// @notice Fixed on 14 Dec 2026 for the core place below: the CREATE2 salt of the TAC a switch would make on mainnet
    ///         (`TAC_SALT_MAINNET`) and the address it gives from the chain's own CREATE3 address in the places file (`SWITCHED_TAC_MAINNET`,
    ///         50 leading zero bits). Mined 2026-12-14 (`vanity/TAC-SALT-REPORT.txt`) for the core place
    ///         0x000000000000001a8f86d612db457d7c0252a282 (which `script/create3.json` fixes as the core's place) and this
    ///         exact `SwitchedTac` creation code (`keccak256` 0xea629bb9...b947 at solc 0.8.39 with the settings of `foundry.toml`, optimizer
    ///         runs 200). If another core place is picked, or the creation code moves (the optimizer setting, the compiler, SwitchedTac),
    ///         the pair is wrong and must be mined again: `test_theMainnetTacSaltGivesItsAddress` fails then, and mainnet `check` refuses.
    ///         While
    ///         either value is zero, mainnet `config`, `deploy` and `check` refuse with a message naming them (`requireTacMined`).
    bytes32 public constant TAC_SALT_MAINNET = 0xfa605ce73b390917ed735f9229b8ca4ad8310e20e695669e000005126501dea5;
    address public constant SWITCHED_TAC_MAINNET = 0x00000000000032A8b4B1cC7f99b5403Ae705715e;
    /// @notice An address that is never this deployment's chain place.
    address public constant ALPHA_CHAIN_MAINNET = 0x0000000000000C9e1D42cBD694a1DD3715e22D83;
    /// @notice Deployed mainnet contracts and pins of the hash leg that this deployment does not take: a shrink entry, the
    ///         `ZirenBlockVerifier` over it, the entry's code hash and its kernel list's hash. Mainnet refuses each (`checkZirenFinal`).
    address public constant EXCLUDED_ZIREN_ENTRY = 0x00000000000142412d89F92d9bB215f96Cf8741d;
    address public constant EXCLUDED_ZIREN_LEG = 0x000000000001a487b4bf52ac31F5F678F6375644;
    bytes32 public constant EXCLUDED_ZIREN_ENTRY_CODEHASH = 0xebdaade526b4991e772c34295f2174a86f067bd9519f83b7469195235abb864c;
    bytes32 public constant EXCLUDED_ZIREN_KERNELS_HASH = 0xf245a1134de12b1fcdff6abdf8dc88a84362032a045f6586846a2e80680b3e6b;
    /// @notice The final hash leg's program key, set in this file when the final guest is frozen. Mainnet refuses while it is zero, and
    ///         refuses pins whose `ziren.program_vkey` is any other.
    bytes32 public constant FINAL_ZIREN_PROGRAM_VKEY = 0x00f874bec98d06bcadc18db0b98f7f82fc618cab7302705a6b830fe8fc903b28;
    string constant PINS = "programs/pins.json";
    string constant PLACES = "script/create3.json";

    /// @notice The mined TAC salt mainnet takes (`TAC_SALT_MAINNET`); a test script may stand in for the placeholder.
    function tacSaltMainnet() public view virtual returns (bytes32) {
        return TAC_SALT_MAINNET;
    }

    /// @notice The address that salt gives from the chain's place (`SWITCHED_TAC_MAINNET`); a test script may stand in for the placeholder.
    function switchedTacMainnet() public view virtual returns (address) {
        return SWITCHED_TAC_MAINNET;
    }

    /// @notice Reverts while the mined TAC pair is still the placeholder: a mainnet deployment never goes out without the pair of its own
    ///         chain place.
    function requireTacMined() public view {
        require(
            switchedTacMainnet() != address(0),
            "TAC_SALT_MAINNET and SWITCHED_TAC_MAINNET: placeholders, set the values mined for the new chain place"
        );
    }

    /// @notice The places file this run reads: CREATE3_PLACES, else `script/create3.json`.
    function placesFile() public view returns (string memory) {
        return vm.envOr("CREATE3_PLACES", PLACES);
    }

    /// Where CREATE3 puts one contract: CreateX's salt (the deployer's address, a zero byte, then the mined bytes) and the address
    /// it gives.
    struct Place {
        bytes32 salt;
        address addr;
    }

    /// Each contract's place (`script/create3.json`) and the deployer whose salts they are.
    struct Places {
        address deployer;
        Place turns;
        Place sp1;
        Place zirenLeg;
        Place sp1Leg;
        Place hasher;
        Place chain;
        Place boxes;
        Place zap;
        // the exit-and-call router's place: all zero while none is assigned (mainnet refuses that; elsewhere none is made)
        Place calls;
        // the lens's and the stream gate's places: all zero while none is assigned (mainnet refuses that; elsewhere neither is made
        // until both are)
        Place lens;
        Place gate;
        // the Ziren streaming entry and every contract it is built over: its WHIR tail and closing module, whose addresses are
        // immutables in its code, and its kernels in the order of its list (`kernels(i)`)
        Place zirenEntry;
        Place zirenTail;
        Place zirenClosing;
        Place[] zirenKernels;
    }

    /// What `programs/pins.json` fixes: each leg's program (its ELF's SHA-256 and its key), the Ziren shrink entry's code hash and
    /// the exodus hasher's.
    struct Pins {
        bytes32 sp1Elf;
        bytes32 sp1Vkey;
        bytes32 zirenElf;
        bytes32 zirenVkey;
        bytes32 zirenEntry;
        bytes32 hasher;
        /// The spend relation's id the `pin` binaries print (`relation_id`, the same in both legs): mainnet's `RELATION_ID` must be it. Zero
        /// until the pins record it.
        bytes32 relationId;
        /// The root of the empty note tree (32 levels), the chain's genesis root: written in the pins as a value of its own, so the
        /// hasher's code and the root it computes are each checked against a number that does not depend on the other.
        bytes32 emptyNoteRoot;
    }

    /// What `programs/pins.json` fixes of the contracts' own code (`code`): each one's creation code hash, and the Ziren entry's
    /// kernel list's hash.
    struct CodePins {
        bytes32 chain;
        bytes32 boxes;
        bytes32 box;
        bytes32 zap;
        bytes32 zirenLeg;
        bytes32 sp1Leg;
        bytes32 sp1;
        bytes32 fixedTurns;
        bytes32 seats;
        bytes32 zirenKernels;
        /// `TacitV2Calls`' creation code hash; zero while the pins do not record it, which `checkCallsCode` refuses.
        bytes32 calls;
        /// `TacitV2Lens`' and `ZirenStreamGate`'s creation code hashes; zero while the pins do not record them, which `checkLensCode` refuses.
        bytes32 lens;
        bytes32 gate;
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
        CodePins code;
        address shrink;
        bytes32 relation;
        bytes32 emptyRoot;
        uint256[4] caps;
        bytes32 tacSalt;
        uint256 window;
        uint256 forceDelay;
        uint256 minForcedLen;
        uint256 forceFee;
        address turns;
        address leader;
        address house;
        uint256 houseSeats;
        uint256 seatStake;
        uint256 slotBlocks;
        bool create3;
        Places places;
        /// The chain the seats take their stake token from (`TacitSeatsV2.CHAIN`): its CREATE3 place, so the seats and the chain
        /// can each name the other before either exists; zero (TAC alone) for a deployment that is not CREATE3.
        address seatsChain;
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
        /// Zero when no router is made (CREATE3 off mainnet with no place assigned).
        TacitV2Calls calls;
        /// Zero when neither is made (CREATE3 off mainnet with no place assigned for either). The gate's `BLOCKS` is the lens.
        TacitV2Lens lens;
        ZirenStreamGate gate;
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
        c.code = readCodePins(vm.readFile(PINS));
        c.shrink = vm.envAddress("ZIREN_VERIFIER");
        c.relation = vm.envBytes32("RELATION_ID");
        c.emptyRoot = vm.envBytes32("EMPTY_ROOT");
        c.caps = [
            vm.envOr("CAP_ETH", PILOT_CAP_ETH),
            vm.envOr("CAP_TAC", PILOT_CAP_TAC),
            vm.envOr("CAP_DAI", PILOT_CAP_DAI),
            vm.envOr("CAP_WSTETH", PILOT_CAP_WSTETH)
        ];
        c.tacSalt = vm.envOr("TAC_SALT", block.chainid == 1 ? tacSaltMainnet() : bytes32(0));
        c.window = vm.envOr("WINDOW", LAUNCH_WINDOW);
        c.forceDelay = vm.envOr("FORCE_DELAY", LAUNCH_FORCE_DELAY);
        c.minForcedLen = vm.envOr("MIN_FORCED_LEN", LAUNCH_MIN_FORCED_LEN);
        // what a forced entry escrows for the leader that must land it (a deploy-time constant, a whole number of 1e10 wei)
        c.forceFee = vm.envOr("FORCE_FEE", LAUNCH_FORCE_FEE);
        c.leader = vm.envOr("LEADER", address(0));
        c.turns = vm.envOr("TURNS", address(0));
        // on mainnet the turns default to a TacitSeatsV2 with the protocol's leader as HOUSE: leaders hold staked TAC seats
        bool none = c.leader == address(0) && c.turns == address(0);
        c.house = vm.envOr("HOUSE", block.chainid == 1 && none ? HOUSE_LEADER : address(0));
        c.houseSeats = vm.envOr("HOUSE_SEATS", LAUNCH_HOUSE_SEATS);
        if (block.chainid == 1) {
            c.seatStake = ITacitSeatsTerms(TACIT_SEATS).SEAT();
            c.slotBlocks = ITacitSeatsTerms(TACIT_SEATS).SLOT_BLOCKS();
        } else {
            c.seatStake = vm.envOr("SEAT_STAKE", uint256(1000 ether));
            c.slotBlocks = vm.envOr("SLOT_BLOCKS", uint256(50));
        }
        c.create3 = vm.envOr("CREATE3", block.chainid == 1);
        if (c.create3) c.places = readPlaces(vm.readFile(placesFile()));
        c.seatsChain = c.create3 ? c.places.chain.addr : address(0);
        // whatever the environment says, mainnet takes the canonical inputs only (`run`, `check` and `checkCreation` all read them here)
        if (block.chainid == 1) {
            requireTacMined();
            checkMainnetConfig(c);
        }
    }

    /// @notice The root of the empty note tree (32 levels, each node the hasher's `compress` of the two below, the empty leaf zero).
    function emptyNoteRoot(address hasher) public view returns (bytes32 z) {
        for (uint256 i; i < 32; ++i) {
            z = ITacitV2Hasher(hasher).compress(z, z);
        }
    }

    /// @notice Checks `c` (on mainnet against the chain's own contracts), deploys, and checks what it deployed against the pins.
    function deploy(Config memory c) public returns (Deployed memory d) {
        uint256 modes = (c.turns != address(0) ? 1 : 0) + (c.leader != address(0) ? 1 : 0) + (c.house != address(0) ? 1 : 0);
        require(modes == 1, "set one of HOUSE, LEADER and TURNS");
        // an entry posted after a block's time is never overdue while that block may still land (FORCE_DELAY + OVERDUE_SLACK at
        // least TIME_WINDOW), so no one can make a block late by posting while it is proven
        require(c.forceDelay + 10 minutes >= 1 hours, "FORCE_DELAY: under TIME_WINDOW - OVERDUE_SLACK");
        require(c.minForcedLen >= 32_768 && c.minForcedLen <= 98_304, "MIN_FORCED_LEN: a junk entry must pay for its bytes, a real spend (112 KB and up) must fit");
        // what a forced entry escrows for the leader that must take it is fixed for good: low enough that forcing a spend stays within
        // a user's reach (the chain's constructor refuses a fee that is not whole value units)
        // the chain's FORCE_FEE_CAP is 0.01 ether too (its constructor refuses a floor above it): the escrow `force` asks follows the base fee between the two
        require(c.forceFee <= 0.01 ether, "FORCE_FEE: above what forcing a spend should cost");
        if (block.chainid == 1) {
            // the places file must be this deployment's own
            require(!c.create3 || c.places.chain.addr != ALPHA_CHAIN_MAINNET, "places: the chain's place is the live alpha's, give CREATE3_PLACES the new deployment's file");
            // `config()` is not the only way in: a direct `deploy(c)` takes the same canonical inputs, pins and code pins
            checkCanonical(c);
            require(c.create3, "mainnet deploys to the CREATE3 addresses");
            require(c.tacSalt == tacSaltMainnet(), "mainnet takes the mined TAC salt");

            require(c.ops.code.length == 45, "ops multisig: not the 45-byte multisig clone");
            require(c.tac.code.length != 0, "TAC: no code");
            require(IERC20Metadata(c.tac).decimals() == 18, "TAC: not 18 decimals");
            require(c.dai == DAI_MAINNET && c.wsteth == WSTETH_MAINNET, "mainnet takes Ethereum's own DAI and wstETH");
            _token(c.dai, "DAI");
            _token(c.wsteth, "wstETH");
            require(c.permit2 == PERMIT2, "mainnet takes the canonical Permit2");
            checkEntryBinding(vm.readFile(PINS));
            require(
                c.live == LIVE_CHAIN_MAINNET && ILiveTacitChain(c.live).TAC() == c.tac, "live chain: not the one whose TAC is the chain's"
            );
        }
        require(c.permit2.code.length != 0, "Permit2: no code");
        require(c.live == address(0) || c.live.code.length != 0, "live chain: no code");
        checkZirenEntry(c.shrink, c.pins.zirenEntry);
        require(zirenKernels(c.shrink) == c.code.zirenKernels, "Ziren entry: not the pinned kernels");
        checkCode(c.code, _turnsKind(c));
        if (_makesCalls(c)) checkCallsCode(c.code);
        if (_makesLens(c)) checkLensCode(c.code);
        // the chain begins from the empty note tree under the hasher (whose deployed code must match the pin): any other root could
        // hold notes of the deployer's
        require(c.emptyRoot == emptyNoteRoot(address(new TacitV2Hasher())), "EMPTY_ROOT: not the empty note tree's root");
        require(c.turns == address(0) || c.turns.code.length != 0, "turns: no code");
        if (c.create3) {
            checkPlaces(c.places, c.turns == address(0));
            if (_makesCalls(c)) _checkPlace(c.places.deployer, c.places.calls);
            if (_makesLens(c)) {
                _checkPlace(c.places.deployer, c.places.lens);
                _checkPlace(c.places.deployer, c.places.gate);
            }
            checkZirenPlaces(c.places, false);
            checkZirenKernelPlaces(c.shrink, c.places);
            checkZirenParts(c.shrink, c.places);
        }

        if (c.create3) vm.startBroadcast(c.places.deployer);
        else vm.startBroadcast();
        d.turns = c.turns != address(0) ? c.turns : _make(c, c.places.turns, turnsInit(c));
        d.sp1 = SP1VerifierPraxis(_make(c, c.places.sp1, type(SP1VerifierPraxis).creationCode));
        d.zirenLeg = ZirenBlockVerifier(_make(c, c.places.zirenLeg, zirenLegInit(c)));
        d.sp1Leg = SP1BlockVerifier(_make(c, c.places.sp1Leg, sp1LegInit(c, d)));
        d.hasher = TacitV2Hasher(_make(c, c.places.hasher, type(TacitV2Hasher).creationCode));
        require(address(d.hasher).codehash == c.pins.hasher, "exodus hasher: not the pinned code");
        d.chain = TacitBlocksV2(payable(_make(c, c.places.chain, chainInit(c, d))));
        d.boxes = TacitV2Boxes(payable(_make(c, c.places.boxes, boxesInit(c, d))));
        d.zap = TacitV2Zap(_make(c, c.places.zap, zapInit(c, d)));
        if (_makesCalls(c)) d.calls = TacitV2Calls(_make(c, c.places.calls, callsInit(c, d)));
        if (_makesLens(c)) {
            d.lens = TacitV2Lens(_make(c, c.places.lens, lensInit(d)));
            d.gate = ZirenStreamGate(_make(c, c.places.gate, gateInit(c, d)));
        }
        vm.stopBroadcast();

        verifyDeployment(c, d);
        checkGenesis(c, d);
        console2.log("canonical config hash (the runbook publishes it; compare before trusting a deployment):");
        console2.logBytes32(configHash(c));
        console2.log("TacitBlocksV2", address(d.chain));
        console2.log("the TAC a switch would make (SWITCHED_TAC)", d.chain.SWITCHED_TAC());
        console2.log("TacitV2Boxes", address(d.boxes), "live chain", c.live);
        console2.log("box code hash (each wallet's Lander takes it):");
        console2.logBytes32(d.boxes.BOX_CODE_HASH());
        console2.log("TacitV2Zap", address(d.zap));
        console2.log("TacitV2Calls", address(d.calls));
        console2.log("TacitV2Lens", address(d.lens), "ZirenStreamGate", address(d.gate));
        console2.log("Ziren leg", address(d.zirenLeg), "SP1 leg", address(d.sp1Leg));
        console2.log("SP1 verifier (Praxis key)", address(d.sp1));
        console2.log("exodus hasher", address(d.hasher));
        console2.log("turns", d.turns);
        console2.log("governance (ops multisig)", c.ops);
        console2.log("pinned SP1 program key, Ziren program key, Ziren entry code hash:");
        console2.logBytes32(c.pins.sp1Vkey);
        console2.logBytes32(c.pins.zirenVkey);
        console2.logBytes32(c.pins.zirenEntry);
        console2.log("caps in value units (ETH, TAC, DAI, wstETH), which the ops multisig may set anew:");
        console2.log(d.chain.capOf(d.chain.ETH_ASSET()), d.chain.capOf(d.chain.TAC_ASSET()), d.chain.capOf(d.chain.DAI_ASSET()), d.chain.capOf(d.chain.WSTETH_ASSET()));
        console2.log("genesis state:");
        console2.logBytes32(d.chain.state());
    }

    /// @notice The post-deploy checks alone (`verifyDeployment`), sending nothing, against the CREATE3 places of
    ///         `script/create3.json`, with the same inputs as the deployment (`config()`; TURNS when the turns were not made here).
    function check() external {
        Config memory c = config();
        require(c.create3, "check: reads the CREATE3 places");
        console2.log("canonical config hash:");
        console2.logBytes32(configHash(c));
        Deployed memory d;
        d.turns = c.turns != address(0) ? c.turns : c.places.turns.addr;
        d.sp1 = SP1VerifierPraxis(c.places.sp1.addr);
        d.zirenLeg = ZirenBlockVerifier(c.places.zirenLeg.addr);
        d.sp1Leg = SP1BlockVerifier(c.places.sp1Leg.addr);
        d.hasher = TacitV2Hasher(c.places.hasher.addr);
        d.chain = TacitBlocksV2(payable(c.places.chain.addr));
        d.boxes = TacitV2Boxes(payable(c.places.boxes.addr));
        d.zap = TacitV2Zap(c.places.zap.addr);
        if (_makesCalls(c)) d.calls = TacitV2Calls(c.places.calls.addr);
        if (_makesLens(c)) {
            d.lens = TacitV2Lens(c.places.lens.addr);
            d.gate = ZirenStreamGate(c.places.gate.addr);
        }
        checkCode(c.code, _turnsKind(c));
        if (_makesCalls(c)) checkCallsCode(c.code);
        if (_makesLens(c)) checkLensCode(c.code);
        require(zirenKernels(c.shrink) == c.code.zirenKernels, "Ziren entry: not the pinned kernels");
        checkZirenPlaces(c.places, false);
        checkZirenKernelPlaces(c.shrink, c.places);
        checkZirenParts(c.shrink, c.places);
        verifyDeployment(c, d);
        console2.log("every contract is the pinned code run with the inputs given, and holds them (genesis storage is checked only by deploy, at genesis, and only in part: read the creation transaction)");
    }

    /// @notice That the deployment's inputs are mainnet's canonical ones, whatever the environment says: governance is the ops
    ///         multisig literal (`OPS_MULTISIG`), the starting caps are the pilot's exactly, the turns are the house's TacitSeatsV2 (no
    ///         `LEADER`, no `TURNS`) with its ten seats, WINDOW, FORCE_DELAY, MIN_FORCED_LEN and FORCE_FEE are the launch values
    ///         exactly (a range check would let a mistyped value deploy a different protocol, which is fixed for good), `RELATION_ID` is
    ///         the relation id the pins record and `EMPTY_ROOT` is the empty note root the pins record. Run by `config()` on chain id 1,
    ///         so `run`, `check` and `checkCreation` all take it.
    function checkMainnetConfig(Config memory c) public pure {
        require(c.ops == OPS_MULTISIG, "ops: not the ops multisig of deployments/1.json");
        require(
            c.caps[0] == PILOT_CAP_ETH && c.caps[1] == PILOT_CAP_TAC && c.caps[2] == PILOT_CAP_DAI && c.caps[3] == PILOT_CAP_WSTETH,
            "CAP: not the pilot's starting caps"
        );
        require(c.leader == address(0) && c.turns == address(0) && c.house == HOUSE_LEADER, "turns: mainnet takes the house's seats only");
        require(c.houseSeats == LAUNCH_HOUSE_SEATS, "HOUSE_SEATS: not the launch value");
        require(c.window == LAUNCH_WINDOW, "WINDOW: not the launch value");
        require(c.forceDelay == LAUNCH_FORCE_DELAY, "FORCE_DELAY: not the launch value");
        require(c.minForcedLen == LAUNCH_MIN_FORCED_LEN, "MIN_FORCED_LEN: not the launch value");
        require(c.forceFee == LAUNCH_FORCE_FEE, "FORCE_FEE: not the launch value");
        require(c.pins.emptyNoteRoot != 0 && c.emptyRoot == c.pins.emptyNoteRoot, "EMPTY_ROOT: not the empty note root the pins record");
        require(c.pins.relationId != 0 && c.relation == c.pins.relationId, "RELATION_ID: not the relation id the pins record");
    }

    /// @notice On chain id 1: that `c` is the canonical deployment, whoever built it (`config()` or a direct caller): the canonical
    ///         policy (`checkMainnetConfig`) and the very pins and code pins of `programs/pins.json` (compared whole, so a different
    ///         program's self-consistent entry cannot pass beside a correct pin file). Elsewhere nothing is checked. `deploy`,
    ///         `verifyDeployment` and `requireCreation` all run it.
    function checkCanonical(Config memory c) public view virtual {
        if (block.chainid != 1) return;
        requireTacMined();
        checkMainnetConfig(c);
        string memory json = vm.readFile(PINS);
        require(keccak256(abi.encode(c.pins)) == keccak256(abi.encode(readPins(json))), "pins: not those of programs/pins.json");
        require(keccak256(abi.encode(c.code)) == keccak256(abi.encode(readCodePins(json))), "code pins: not those of programs/pins.json");
        checkZirenFinal(c, json);
        requireCallsPlace(c.places);
        requireLensPlaces(c.places);
    }

    /// @notice That the hash leg's inputs are a final build's: neither the entry nor the leg is one of the excluded deployed
    ///         contracts (as `ZIREN_VERIFIER`, as the entry's place or as the leg's place), the entry's code hash and kernel list's hash
    ///         are not the excluded pins, and `json` (`programs/pins.json`) records the commit of the guest's runtime
    ///         (`ziren.guest_runtime_commit`, 40 lowercase hex characters). Part of `checkCanonical`; a test script may stand in.
    function checkZirenFinal(Config memory c, string memory json) public view virtual {
        require(
            c.shrink != EXCLUDED_ZIREN_ENTRY && c.shrink != EXCLUDED_ZIREN_LEG && c.places.zirenEntry.addr != EXCLUDED_ZIREN_ENTRY,
            "Ziren entry: an excluded deployed contract"
        );
        require(c.places.zirenLeg.addr != EXCLUDED_ZIREN_LEG, "Ziren leg: its place is an excluded deployed contract");
        require(c.pins.zirenEntry != EXCLUDED_ZIREN_ENTRY_CODEHASH, "Ziren entry: an excluded code hash");
        require(c.code.zirenKernels != EXCLUDED_ZIREN_KERNELS_HASH, "Ziren entry: an excluded kernel list");
        require(
            vm.keyExistsJson(json, ".ziren.guest_runtime_commit") && _isCommit(vm.parseJsonString(json, ".ziren.guest_runtime_commit")),
            "pins: ziren.guest_runtime_commit is not a 40-hex commit"
        );
        bytes32 key = finalZirenProgramVkey();
        require(key != bytes32(0), "Ziren: the final program key is not set");
        require(c.pins.zirenVkey == key, "Ziren: not the final program key");
    }

    function finalZirenProgramVkey() public view virtual returns (bytes32) {
        return FINAL_ZIREN_PROGRAM_VKEY;
    }

    /// @dev The pins file the entry's binding is read from; a test script may stand in.
    function pinsJson() public view virtual returns (string memory) {
        return vm.readFile(PINS);
    }

    function _isCommit(string memory s) internal pure returns (bool) {
        bytes memory b = bytes(s);
        if (b.length != 40) return false;
        for (uint256 i; i < 40; ++i) {
            if (!((b[i] >= "0" && b[i] <= "9") || (b[i] >= "a" && b[i] <= "f"))) return false;
        }
        return true;
    }

    /// @notice That `p` assigns the exit-and-call router a place. Mainnet deploys, checks and verifies nothing until it does.
    function requireCallsPlace(Places memory p) public pure {
        require(p.calls.salt != bytes32(0) && p.calls.addr != address(0), "TacitV2Calls: its place is unset in the places file");
    }

    /// @notice That `p` assigns the lens and the stream gate their places. Mainnet deploys, checks and verifies nothing until it does.
    function requireLensPlaces(Places memory p) public pure {
        require(p.lens.salt != bytes32(0) && p.lens.addr != address(0), "TacitV2Lens: its place is unset in the places file");
        require(p.gate.salt != bytes32(0) && p.gate.addr != address(0), "ZirenStreamGate: its place is unset in the places file");
    }

    /// @dev Whether this deployment makes the lens and the gate over it: always with plain CREATE and on mainnet, with CREATE3 elsewhere
    ///      once either place is set (and then both must be, `_checkPlace`).
    function _makesLens(Config memory c) internal view returns (bool) {
        return !c.create3 || block.chainid == 1 || c.places.lens.addr != address(0) || c.places.gate.addr != address(0);
    }

    /// @notice That this compile's `TacitV2Lens` and `ZirenStreamGate` are the pinned code.
    function checkLensCode(CodePins memory p) public pure {
        require(keccak256(type(TacitV2Lens).creationCode) == p.lens, "TacitV2Lens: not the pinned code");
        require(keccak256(type(ZirenStreamGate).creationCode) == p.gate, "ZirenStreamGate: not the pinned code");
    }

    /// @dev Whether this deployment makes the router: always with plain CREATE and on mainnet, with CREATE3 elsewhere once its place is set.
    function _makesCalls(Config memory c) internal view returns (bool) {
        return !c.create3 || block.chainid == 1 || c.places.calls.addr != address(0);
    }

    /// @notice That this compile's `TacitV2Calls` is the pinned code.
    function checkCallsCode(CodePins memory p) public pure {
        require(keccak256(type(TacitV2Calls).creationCode) == p.calls, "TacitV2Calls: not the pinned code");
    }

    /// @notice The hash of every input of a deployment (`Config`, the chain id first): the pins, the code hashes, the places, the
    ///         tokens, the caps, the timings, the relation and the turns. `docs/V2-DEPLOY-RUNBOOK.md` publishes the one mainnet is
    ///         to be deployed with; `deploy` and `check` print this one.
    function configHash(Config memory c) public view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, c));
    }

    /// @notice That the creation of `which` is the deployer's: its transaction (`txJson`, the JSON `eth_getTransactionByHash` returns)
    ///         is sent by the deployer to CreateX, no value, with an input exactly `deployCreate3(salt, initCode)` for the contract's
    ///         place and init code (`creationOf`: the pinned creation code followed by its constructor's arguments, as `deploy`
    ///         makes them), and its receipt (`receiptJson`, `eth_getTransactionReceipt`'s) shows that transaction SUCCEEDED (status 1)
    ///         with CreateX's own two logs for the place: `Create3ProxyContractCreation` for the guarded salt (and the proxy it gives)
    ///         and the one-argument `ContractCreation` for the place's address. `which` is "turns", "sp1", "zirenLeg", "sp1Leg",
    ///         "hasher", "chain", "boxes", "zap", "calls", "lens" or "gate", or, from the Ziren build directory (`ZIREN_BUILD`), "zirenEntry", "zirenTail",
    ///         "zirenClosing" or "zirenKernel<i>". A CREATE3 address depends on the salt alone, so it commits to no init code: this
    ///         check is what shows no one deployed other code (one that seeds storage, balances or allowances) at the place. Send
    ///         nothing; anyone may run it. Needs CREATE3 inputs and, in the environment, the deployment's own.
    ///         The two JSON texts are given as arguments (`"$(cast rpc eth_getTransactionByHash <hash> --rpc-url $RPC)"` and
    ///         `"$(cast rpc eth_getTransactionReceipt <hash> --rpc-url $RPC)"`), not read by the script: `vm.rpc` hands a script
    ///         an ABI-encoded copy of the answer, not its JSON.
    function checkCreation(string calldata which, string calldata txJson, string calldata receiptJson) external {
        Config memory c = config();
        require(c.create3, "checkCreation: reads the CREATE3 places");
        requireCreationJson(c, which, txJson, receiptJson);
        console2.log("creation transaction is the deployer's successful deployCreate3 of the pinned code with its arguments:", which);
    }

    /// @notice The transaction that created `which`, found from CreateX's one-argument `ContractCreation` logs for the place's address
    ///         (`eth_getLogs` through the cheatcode: topics are the event and the address), of which there must be exactly one (a place is
    ///         created once): its hash is printed, for `checkCreation` with that transaction's JSON and its receipt's. The log query
    ///         runs from block `CREATION_FROM_BLOCK` (default 0) to `CREATION_TO_BLOCK` (default the latest); some public RPCs refuse a
    ///         query over the whole chain: use an archive node, or the deploy block for both.
    function checkCreationFound(string calldata which) external {
        Config memory c = config();
        require(c.create3, "checkCreationFound: reads the CREATE3 places");
        (Place memory place,) = creationOf(c, which);
        bytes32[] memory topics = new bytes32[](2);
        topics[0] = CONTRACT_CREATION;
        topics[1] = bytes32(uint256(uint160(place.addr)));
        Vm.EthGetLogs[] memory found = vm.eth_getLogs(vm.envOr("CREATION_FROM_BLOCK", uint256(0)), vm.envOr("CREATION_TO_BLOCK", block.number), CREATEX, topics);
        require(found.length == 1, "creation: not exactly one creation log for the place");
        console2.log("creation transaction of the place (check it with checkCreation):");
        console2.logBytes32(found[0].transactionHash);
    }

    /// @notice `checkCreation`'s whole check on the transaction's and the receipt's JSON as an RPC gives them (the transaction's
    ///         `from`, `to`, `value` and `input`; the receipt's status, sender, target and logs; and that the receipt is the
    ///         transaction's).
    function requireCreationJson(Config memory c, string memory which, string memory txJson, string memory receiptJson) public view {
        requireCreation(c, which, vm.parseJsonAddress(txJson, ".from"), vm.parseJsonAddress(txJson, ".to"), vm.parseJsonUint(txJson, ".value"), vm.parseJsonBytes(txJson, ".input"));
        requireReceipt(c, which, vm.parseJsonBytes32(txJson, ".hash"), receiptJson);
    }

    /// @notice The creation's check on a transaction already read: `from`, `to`, `value` and `input` as the chain has them.
    function requireCreation(Config memory c, string memory which, address from, address to, uint256 value, bytes memory input) public view {
        checkCanonical(c);
        (Place memory place, bytes memory initCode) = creationOf(c, which);
        require(from == c.places.deployer, "creation: not sent by the deployer");
        require(to == CREATEX, "creation: not sent to CreateX");
        require(value == 0, "creation: sent with value");
        require(
            keccak256(input) == keccak256(abi.encodeCall(ICreateX.deployCreate3, (place.salt, initCode))),
            "creation: the input is not the pinned creation code with its arguments"
        );
    }

    /// @notice The creation's check on a receipt (`eth_getTransactionReceipt`'s JSON) of the transaction `txHash`: it is that
    ///         transaction, it succeeded (a reverted transaction has the right input and creates nothing), it was the deployer's
    ///         to CreateX, and its logs hold, from CreateX, exactly one `Create3ProxyContractCreation(proxy, guardedSalt)` (the salt
    ///         guarded as CreateX guards the deployer's own, `keccak256(deployer, salt)`, and the proxy CREATE2 gives it) and exactly one
    ///         `ContractCreation(newContract)` for this place's address.
    function requireReceipt(Config memory c, string memory which, bytes32 txHash, string memory receipt) public view {
        (Place memory place,) = creationOf(c, which);
        require(vm.parseJsonBytes32(receipt, ".transactionHash") == txHash, "creation: not the transaction's receipt");
        require(vm.parseJsonUint(receipt, ".status") == 1, "creation: the transaction failed");
        require(vm.parseJsonAddress(receipt, ".from") == c.places.deployer && vm.parseJsonAddress(receipt, ".to") == CREATEX, "creation: the receipt is not the deployer's to CreateX");
        bytes32 guarded = keccak256(abi.encode(bytes32(uint256(uint160(c.places.deployer))), place.salt));
        // the proxy CreateX makes with CREATE2 under the guarded salt, which creates the contract at the place
        address proxy = address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), CREATEX, guarded, CREATE3_PROXY_INITCODE_HASH)))));
        // log by log (a wildcard read returns a bare value, not an array, when the receipt has exactly one log). One CreateX
        // `deployCreate3` for a place emits exactly one `Create3ProxyContractCreation(proxy, guardedSalt)` and then exactly one
        // `ContractCreation(newContract)` for it (a second creation at the same address reverts), so a receipt with two matching
        // logs of either is not that transaction.
        uint256 proxies;
        uint256 created;
        for (uint256 i; vm.keyExistsJson(receipt, string.concat(".logs[", vm.toString(i), "]")); ++i) {
            if (vm.parseJsonAddress(receipt, string.concat(".logs[", vm.toString(i), "].address")) != CREATEX) continue;
            bytes32[] memory topics = vm.parseJsonBytes32Array(receipt, string.concat(".logs[", vm.toString(i), "].topics"));
            if (topics.length == 3 && topics[0] == CREATE3_PROXY_CREATION && address(uint160(uint256(topics[1]))) == proxy && topics[2] == guarded) ++proxies;
            if (topics.length == 2 && topics[0] == CONTRACT_CREATION && address(uint160(uint256(topics[1]))) == place.addr) ++created;
        }
        require(proxies == 1, "creation: not exactly one Create3ProxyContractCreation log of CreateX for the guarded salt");
        require(created == 1, "creation: not exactly one ContractCreation log of CreateX for the place");
    }

    /// @notice A contract's place and its init code (creation code with the constructor's arguments) as `deploy` makes them, the
    ///         other contracts being at their places. The Ziren contracts' init code is the build directory's (`ZIREN_BUILD`,
    ///         default `ziren-build`, the files `deployZiren` reads, each checked against the build's manifest): the kernels' from
    ///         `native.json`, the tail's and the closing module's from their creation files, and the entry's the entry creation
    ///         code with its constructor arguments (kernels, tail, closing).
    function creationOf(Config memory c, string memory which) public view returns (Place memory place, bytes memory initCode) {
        Deployed memory d;
        d.turns = c.turns != address(0) ? c.turns : c.places.turns.addr;
        d.sp1 = SP1VerifierPraxis(c.places.sp1.addr);
        d.zirenLeg = ZirenBlockVerifier(c.places.zirenLeg.addr);
        d.sp1Leg = SP1BlockVerifier(c.places.sp1Leg.addr);
        d.hasher = TacitV2Hasher(c.places.hasher.addr);
        d.chain = TacitBlocksV2(payable(c.places.chain.addr));
        d.boxes = TacitV2Boxes(payable(c.places.boxes.addr));
        d.zap = TacitV2Zap(c.places.zap.addr);
        d.lens = TacitV2Lens(c.places.lens.addr);
        bytes32 k = keccak256(bytes(which));
        if (k == keccak256("turns")) return (c.places.turns, turnsInit(c));
        if (k == keccak256("sp1")) return (c.places.sp1, type(SP1VerifierPraxis).creationCode);
        if (k == keccak256("zirenLeg")) return (c.places.zirenLeg, zirenLegInit(c));
        if (k == keccak256("sp1Leg")) return (c.places.sp1Leg, sp1LegInit(c, d));
        if (k == keccak256("hasher")) return (c.places.hasher, type(TacitV2Hasher).creationCode);
        if (k == keccak256("chain")) return (c.places.chain, chainInit(c, d));
        if (k == keccak256("boxes")) return (c.places.boxes, boxesInit(c, d));
        if (k == keccak256("zap")) return (c.places.zap, zapInit(c, d));
        if (k == keccak256("calls")) return (c.places.calls, callsInit(c, d));
        if (k == keccak256("lens")) return (c.places.lens, lensInit(d));
        if (k == keccak256("gate")) return (c.places.gate, gateInit(c, d));
        if (_startsWith(which, "ziren") && !_startsWith(which, "zirenLeg")) return _zirenCreationOf(c, which);
        revert("creation: not a contract of the deployment");
    }

    /// @dev The Ziren contracts' place and init code, from `ZIREN_BUILD`.
    function _zirenCreationOf(Config memory c, string memory which) internal view returns (Place memory place, bytes memory initCode) {
        string memory dir = vm.envOr("ZIREN_BUILD", string("ziren-build"));
        string memory native = vm.readFile(string.concat(dir, "/native.json"));
        uint256 n = c.places.zirenKernels.length;
        require(vm.parseJsonUint(native, ".kernel_count") == n, "build: not the kernels of the places");
        bytes32 k = keccak256(bytes(which));
        if (k == keccak256("zirenTail")) {
            initCode = vm.readFileBinary(string.concat(dir, "/whir-creation.bin"));
            return (c.places.zirenTail, initCode);
        }
        if (k == keccak256("zirenClosing")) {
            initCode = vm.readFileBinary(string.concat(dir, "/closing-creation.bin"));
            return (c.places.zirenClosing, initCode);
        }
        if (k == keccak256("zirenEntry")) {
            address[] memory ks = new address[](n);
            for (uint256 i; i < n; ++i) {
                ks[i] = c.places.zirenKernels[i].addr;
            }
            bytes memory entryInit = vm.readFileBinary(string.concat(dir, "/entry-creation.bin"));
            require(keccak256(entryInit) == vm.parseJsonBytes32(native, ".entry_creation_hash"), "build: not the entry creation code of its manifest");
            return (c.places.zirenEntry, bytes.concat(entryInit, abi.encode(ks, c.places.zirenTail.addr, c.places.zirenClosing.addr)));
        }
        require(_startsWith(which, "zirenKernel"), "creation: not a contract of the deployment");
        uint256 i = vm.parseUint(_after(which, bytes("zirenKernel").length));
        require(i < n, "creation: no such Ziren kernel");
        string memory at = string.concat(".kernels[", vm.toString(i), "]");
        initCode = vm.parseBytes(string.concat("0x", vm.parseJsonString(native, string.concat(at, ".bytecode"))));
        return (c.places.zirenKernels[i], initCode);
    }

    function _after(string memory s, uint256 from) internal pure returns (string memory) {
        bytes memory a = bytes(s);
        bytes memory r = new bytes(a.length - from);
        for (uint256 i; i < r.length; ++i) {
            r[i] = a[from + i];
        }
        return string(r);
    }

    /// @notice That what `d` names is what `c` deploys: each contract's runtime code is what its creation code (checked against
    ///         the pins by `checkCode`) leaves when run with its arguments at its address, and the immutables each holds are the
    ///         inputs: the legs' entry, program key and SP1 verifier, the chain's verifier set, governance, relation, turns,
    ///         window, forced delay and size, tokens, TAC salt, empty root and hasher, the boxes' chain, live chain and box code,
    ///         and the zap's chain and Permit2. Each constructor is run again in a snapshot that is then dropped.
    function verifyDeployment(Config memory c, Deployed memory d) public {
        checkCanonical(c);
        require(address(d.hasher).codehash == c.pins.hasher, "exodus hasher: not the pinned code");
        checkZirenEntry(c.shrink, c.pins.zirenEntry);
        if (block.chainid == 1) checkEntryBinding(pinsJson());
        if (c.turns == address(0)) _sameRuntime(d.turns, turnsInit(c), "turns");
        _sameRuntime(address(d.sp1), type(SP1VerifierPraxis).creationCode, "SP1 verifier");
        _sameRuntime(address(d.zirenLeg), zirenLegInit(c), "Ziren leg");
        _sameRuntime(address(d.sp1Leg), sp1LegInit(c, d), "SP1 leg");
        _sameRuntime(address(d.chain), chainInit(c, d), "chain");
        _sameRuntime(address(d.boxes), boxesInit(c, d), "boxes");
        _sameRuntime(address(d.zap), zapInit(c, d), "zap");
        if (_makesCalls(c)) _sameCalls(c, d);
        if (_makesLens(c)) _sameLens(c, d);

        require(address(d.zirenLeg.SHRINK()) == c.shrink, "Ziren leg: not the entry given");
        require(d.zirenLeg.SHRINK_CODEHASH() == c.pins.zirenEntry, "Ziren leg: not the pinned entry");
        require(address(d.sp1Leg.SP1()) == address(d.sp1), "SP1 leg: not the Praxis verifier");
        require(d.sp1Leg.PROGRAM_VKEY() == c.pins.sp1Vkey, "SP1 leg: not the pinned program");
        require(d.sp1Leg.SP1_CODEHASH() == address(d.sp1).codehash, "SP1 leg: not the verifier's code");
        TacitBlocksV2 ch = d.chain;
        require(
            ch.VERIFIER_COUNT() == 2 && ch.verifierAt(0) == address(d.zirenLeg) && ch.verifierAt(1) == address(d.sp1Leg),
            "chain: not the two legs, the hash leg first"
        );
        require(ch.GOVERNANCE() == c.ops, "chain: not the ops multisig's");
        require(ch.SPEND_VK() == c.relation, "chain: not the relation given");
        require(address(ch.TURNS()) == d.turns, "chain: not the turns");
        require(
            ch.WINDOW() == c.window && ch.FORCE_DELAY() == c.forceDelay && ch.MIN_FORCED_LEN() == c.minForcedLen && ch.FORCE_FEE() == c.forceFee,
            "chain: not the timings given"
        );
        require(ch.TAC() == c.tac && ch.DAI() == c.dai && ch.WSTETH() == c.wsteth, "chain: not the tokens given");
        require(ch.TAC_SALT() == c.tacSalt, "chain: not the TAC salt given");
        if (block.chainid == 1) {
            requireTacMined();
            require(ch.SWITCHED_TAC() == switchedTacMainnet(), "chain: not the mined TAC address");
        }
        require(
            ch.EMPTY_NOTE_ROOT() == c.emptyRoot && c.emptyRoot == emptyNoteRoot(address(d.hasher)), "chain: not the empty note tree's root"
        );
        require(address(ch.HASHER()) == address(d.hasher), "chain: not the hasher");
        if (_turnsKind(c) == 2) require(TacitSeatsV2(d.turns).CHAIN() == c.seatsChain && (!c.create3 || c.seatsChain == address(ch)), "seats: not the chain's");
        require(address(d.boxes.CHAIN()) == address(ch) && address(d.boxes.LIVE()) == c.live, "boxes: not the chain and live chain given");
        require(d.boxes.BOX_CODE_HASH() == c.code.box, "boxes: not the pinned box code");
        require(address(d.zap.CHAIN()) == address(ch) && address(d.zap.PERMIT2()) == c.permit2, "zap: not the chain and Permit2 given");
    }

    /// @dev The lens reads this chain, and the gate asks this lens and streams to the entry given.
    function _sameLens(Config memory c, Deployed memory d) internal {
        _sameRuntime(address(d.lens), lensInit(d), "lens");
        _sameRuntime(address(d.gate), gateInit(c, d), "gate");
        require(address(d.lens.CORE()) == address(d.chain), "lens: not the chain given");
        require(address(d.gate.BLOCKS()) == address(d.lens) && address(d.gate.SHRINK()) == c.shrink, "gate: not the lens and entry given");
    }

    /// @dev `_sameRuntime` for the router, whose constructor makes its escrows' code with CREATE (its first creation) and holds that
    ///      address: in the snapshot the router's nonce is set back and that address cleared, so the constructor makes it again there,
    ///      and the code it makes is compared too. The core's TAC is answered as it was at deployment (`c.tac`), which the
    ///      constructor keeps, so the check also holds after a `switchTac`.
    function _sameCalls(Config memory c, Deployed memory d) internal {
        address at = address(d.calls);
        require(at.code.length != 0, "calls: no code");
        bytes32 have = at.codehash;
        address impl = vm.computeCreateAddress(at, 1);
        bytes32 haveImpl = impl.codehash;
        uint256 snap = vm.snapshotState();
        vm.etch(impl, "");
        vm.resetNonce(impl);
        vm.setNonceUnsafe(at, 1);
        // (only after a switch: `clearMockedCalls` clears every mock)
        bytes memory tacCall = abi.encodeCall(ICallsCore.tokenOf, (bytes32(uint256(2))));
        bool switched = d.chain.tacToken() != c.tac;
        if (switched) vm.mockCall(address(d.chain), tacCall, abi.encode(c.tac));
        vm.etch(at, callsInit(c, d));
        (bool ok, bytes memory runtime) = at.call("");
        bool same = ok && keccak256(runtime) == have && impl.codehash == haveImpl;
        if (switched) vm.clearMockedCalls();
        vm.revertToState(snap);
        require(same, "calls: not the pinned code run with the inputs given");
        require(d.calls.BOX_IMPL() == impl && address(d.calls.CORE()) == address(d.chain), "calls: not the chain given");
    }

    /// @notice That the chain just deployed holds the storage its constructor writes, as far as this reads it: its first 80 storage
    ///         slots are what they are after its constructor ran from empty (so no init code of a deployer's wrote more, as a CREATE3
    ///         address, which depends on the salt and not the init code, would not show), it stands at genesis (no block, entry,
    ///         deposit, credit, successor, drop or caps change), holds the caps given (ETH, TAC, DAI or wstETH sent to the place beforehand is warned of, not refused),
    ///         and the seats made here have the house given, no proposal and no retirement (the house is storage, not code).
    ///         The creation code the chain kept for `switchTac` (`tacCode`) is checked whole against this compile's `SwitchedTac`, its data
    ///         past the slots included. Mapping entries are NOT checked (only the slots, these getters and the caps): outsiders who need more
    ///         must read the creation transaction itself. Run by `deploy`, which
    ///         can say what the creation was; later the chain has moved on and `check` cannot.
    function checkGenesis(Config memory c, Deployed memory d) public {
        TacitBlocksV2 ch = d.chain;
        require(
            ch.height() == 0 && ch.queued() == 0 && ch.queueDone() == 0 && ch.lastTime() == 0 && ch.capsFrom() == 0 && !ch.frozen()
                && ch.successor() == address(0) && ch.disabled() == 0 && ch.dropping() == 0 && ch.tacToken() == c.tac
                && ch.noteRoot() == c.emptyRoot && ch.caps() == ch.capsBefore(),
            "chain: not at genesis"
        );
        for (uint256 a = 1; a <= 4; ++a) {
            bytes32 asset = bytes32(a);
            uint256 cap = c.caps[a - 1] / ch.UNIT();
            require(uint256(ch.capOf(asset)) == (cap > type(uint64).max ? type(uint64).max : cap), "chain: not the caps given");
            require(ch.inChain(asset) == 0 && ch.pendingIn(asset) == 0 && ch.totalOwed(asset) == 0, "chain: holds value at genesis");
        }
        if (address(ch).balance != 0) console2.log("WARNING: the chain's place was sent ETH before it was made (wei):", address(ch).balance);
        // the tokens' balances where they are the real ones (a test's stand-ins may not answer)
        if (block.chainid == 1) {
            if (
                IERC20Metadata(c.tac).balanceOf(address(ch)) != 0 || IERC20Metadata(c.dai).balanceOf(address(ch)) != 0
                    || IERC20Metadata(c.wsteth).balanceOf(address(ch)) != 0
            ) console2.log("WARNING: the chain's place was sent tokens before it was made");
        }
        // seats made here: the house the deployment gave (it can change hands later, only by its own proposal, so the code check
        // cannot see it), with no proposal made and no retirement
        if (_turnsKind(c) == 2) {
            TacitSeatsV2 st = TacitSeatsV2(d.turns);
            require(st.house() == c.house && st.proposedHouse() == address(0) && st.houseGoneFrom() == 0, "seats: not at genesis");
        }
        _sameGenesisSlots(address(ch), chainInit(c, d), 80);
    }

    /// @dev That the first `n` storage slots at `at` are what the constructor in `initCode` writes when it runs there from empty
    ///      storage: in a snapshot the slots are read, cleared, and the constructor run, then they are compared; the snapshot is
    ///      then dropped.
    function _sameGenesisSlots(address at, bytes memory initCode, uint256 n) internal {
        bytes32[] memory have = new bytes32[](n);
        for (uint256 i; i < n; ++i) {
            have[i] = vm.load(at, bytes32(i));
        }
        uint256 snap = vm.snapshotState();
        for (uint256 i; i < n; ++i) {
            vm.store(at, bytes32(i), bytes32(0));
        }
        vm.etch(at, initCode);
        (bool ok,) = at.call("");
        bool same = ok;
        for (uint256 i; i < n && same; ++i) {
            same = vm.load(at, bytes32(i)) == have[i];
        }
        vm.revertToState(snap);
        require(same, "chain: genesis storage is not what its constructor writes");
        _sameTacCode(at, n);
    }

    /// @dev That the `SwitchedTac` creation code the chain stored (`tacCode`, a long `bytes`, which `switchTac` makes the token from) is
    ///      this compile's, byte for byte. The slots compared above hold such a `bytes`' length word only; its data lies at
    ///      `keccak256(slot)` onward, past them. The slot is the one among the first `n` that holds this code's length word
    ///      (`2 * length + 1`), and there must be exactly one.
    function _sameTacCode(address at, uint256 n) internal view {
        bytes memory code = type(SwitchedTac).creationCode;
        bytes32 header = bytes32(code.length * 2 + 1);
        uint256 found = n;
        for (uint256 i; i < n; ++i) {
            if (vm.load(at, bytes32(i)) == header) {
                require(found == n, "chain: stored token code: more than one slot holds its length");
                found = i;
            }
        }
        require(found != n, "chain: stored token code: no slot holds its length");
        uint256 data = uint256(keccak256(abi.encode(found)));
        for (uint256 j; j * 32 < code.length; ++j) {
            bytes32 want;
            assembly ("memory-safe") {
                want := mload(add(add(code, 32), shl(5, j)))
            }
            bytes32 have = vm.load(at, bytes32(data + j));
            // the last word holds only the bytes the code has: the rest is not compared
            uint256 left = code.length - j * 32;
            if (left < 32) {
                bytes32 keep = ~bytes32(type(uint256).max >> (8 * left));
                want &= keep;
                have &= keep;
            }
            require(have == want, "chain: stored token code is not this compile's SwitchedTac creation code");
        }
    }

    /// @notice That this compile's creation code is the pinned code (`code` in `programs/pins.json`) for every contract the
    ///         script deploys. `turns`: 0 none deployed here, 1 FixedTurns, 2 TacitSeatsV2.
    function checkCode(CodePins memory p, uint256 turns) public pure {
        CodePins memory have = compiledCode();
        require(have.chain == p.chain, "TacitBlocksV2: not the pinned code");
        require(have.boxes == p.boxes, "TacitV2Boxes: not the pinned code");
        require(have.box == p.box, "TacitV2Box: not the pinned code");
        require(have.zap == p.zap, "TacitV2Zap: not the pinned code");
        require(have.zirenLeg == p.zirenLeg, "ZirenBlockVerifier: not the pinned code");
        require(have.sp1Leg == p.sp1Leg, "SP1BlockVerifier: not the pinned code");
        require(have.sp1 == p.sp1, "SP1VerifierPraxis: not the pinned code");
        if (turns == 1) require(have.fixedTurns == p.fixedTurns, "FixedTurns: not the pinned code");
        if (turns == 2) require(have.seats == p.seats, "TacitSeatsV2: not the pinned code");
    }

    /// @notice The creation code hashes this compile gives (`zirenKernels` left zero).
    function compiledCode() public pure returns (CodePins memory p) {
        p.chain = keccak256(type(TacitBlocksV2).creationCode);
        p.boxes = keccak256(type(TacitV2Boxes).creationCode);
        p.box = keccak256(type(TacitV2Box).creationCode);
        p.zap = keccak256(type(TacitV2Zap).creationCode);
        p.zirenLeg = keccak256(type(ZirenBlockVerifier).creationCode);
        p.sp1Leg = keccak256(type(SP1BlockVerifier).creationCode);
        p.sp1 = keccak256(type(SP1VerifierPraxis).creationCode);
        p.fixedTurns = keccak256(type(FixedTurns).creationCode);
        p.seats = keccak256(type(TacitSeatsV2).creationCode);
        p.calls = keccak256(type(TacitV2Calls).creationCode);
        p.lens = keccak256(type(TacitV2Lens).creationCode);
        p.gate = keccak256(type(ZirenStreamGate).creationCode);
    }

    /// @notice Prints the code pins this compile gives, and with ZIREN_VERIFIER set the entry's kernel list's hash, for
    ///         `programs/pins.json` (`forge script script/DeployTacitBlocksV2.s.sol --sig 'codePins()'`).
    function codePins() external view {
        CodePins memory p = compiledCode();
        console2.log("TacitBlocksV2, TacitV2Boxes, TacitV2Box, TacitV2Zap, ZirenBlockVerifier, SP1BlockVerifier, SP1VerifierPraxis,");
        console2.log("FixedTurns, TacitSeatsV2:");
        console2.logBytes32(p.chain);
        console2.logBytes32(p.boxes);
        console2.logBytes32(p.box);
        console2.logBytes32(p.zap);
        console2.logBytes32(p.zirenLeg);
        console2.logBytes32(p.sp1Leg);
        console2.logBytes32(p.sp1);
        console2.logBytes32(p.fixedTurns);
        console2.logBytes32(p.seats);
        console2.log("TacitV2Calls:");
        console2.logBytes32(p.calls);
        console2.log("TacitV2Lens, ZirenStreamGate:");
        console2.logBytes32(p.lens);
        console2.logBytes32(p.gate);
        address entry = vm.envOr("ZIREN_VERIFIER", address(0));
        if (entry != address(0)) {
            console2.log("ziren_kernels_hash of", entry);
            console2.logBytes32(zirenKernels(entry));
        }
    }

    /// @notice The Ziren entry's kernel contracts (`kernels(i)` for i below `kernelCount()`), each checked to be contract code
    ///         (not an EIP-7702 delegation) in which no DELEGATECALL, CALLCODE or SELFDESTRUCT can run, as the Ziren leg checks the
    ///         entry: → the hash over their (address, code hash) list, which `ziren_kernels_hash` pins. The entry's code hash fixes
    ///         the kernels' addresses; this fixes the code at them.
    function zirenKernels(address entry) public view virtual returns (bytes32) {
        uint256 n = abi.decode(_view(entry, abi.encodeWithSignature("kernelCount()")), (uint256));
        require(n != 0 && n <= 256, "Ziren entry: no kernel list");
        bytes memory list;
        for (uint256 i; i < n; ++i) {
            address k = abi.decode(_view(entry, abi.encodeWithSignature("kernels(uint256)", i)), (address));
            bytes memory code = k.code;
            require(
                code.length != 0 && code[0] != 0xef && _runsOnlyItself(code), "Ziren entry: a kernel not plain code that runs only itself"
            );
            list = bytes.concat(list, abi.encode(k, k.codehash));
        }
        return keccak256(list);
    }

    /// @notice The code pins `json` holds (`programs/pins.json`'s `code`): every one there, none zero.
    function readCodePins(string memory json) public view returns (CodePins memory p) {
        p.chain = vm.parseJsonBytes32(json, ".code.TacitBlocksV2");
        p.boxes = vm.parseJsonBytes32(json, ".code.TacitV2Boxes");
        p.box = vm.parseJsonBytes32(json, ".code.TacitV2Box");
        p.zap = vm.parseJsonBytes32(json, ".code.TacitV2Zap");
        p.zirenLeg = vm.parseJsonBytes32(json, ".code.ZirenBlockVerifier");
        p.sp1Leg = vm.parseJsonBytes32(json, ".code.SP1BlockVerifier");
        p.sp1 = vm.parseJsonBytes32(json, ".code.SP1VerifierPraxis");
        p.fixedTurns = vm.parseJsonBytes32(json, ".code.FixedTurns");
        p.seats = vm.parseJsonBytes32(json, ".code.TacitSeatsV2");
        p.zirenKernels = vm.parseJsonBytes32(json, ".code.ziren_kernels_hash");
        require(
            p.chain != 0 && p.boxes != 0 && p.box != 0 && p.zap != 0 && p.zirenLeg != 0 && p.sp1Leg != 0 && p.sp1 != 0
                && p.fixedTurns != 0 && p.seats != 0 && p.zirenKernels != 0,
            "pins: a code pin is zero"
        );
        // read apart: a file that does not record it yet reads as zero, which no compile matches (`checkCallsCode`)
        if (vm.keyExistsJson(json, ".code.TacitV2Calls")) p.calls = vm.parseJsonBytes32(json, ".code.TacitV2Calls");
        if (vm.keyExistsJson(json, ".code.TacitV2Lens")) p.lens = vm.parseJsonBytes32(json, ".code.TacitV2Lens");
        if (vm.keyExistsJson(json, ".code.ZirenStreamGate")) p.gate = vm.parseJsonBytes32(json, ".code.ZirenStreamGate");
    }

    /// @notice Each contract's creation code with its constructor's arguments, as the deployment makes it.
    function turnsInit(Config memory c) public pure returns (bytes memory) {
        if (c.leader != address(0)) return abi.encodePacked(type(FixedTurns).creationCode, abi.encode(c.leader));
        return abi.encodePacked(
            type(TacitSeatsV2).creationCode, abi.encode(IERC20Seats(c.tac), c.seatStake, c.slotBlocks, c.house, c.houseSeats, c.seatsChain)
        );
    }

    function zirenLegInit(Config memory c) public pure returns (bytes memory) {
        return abi.encodePacked(type(ZirenBlockVerifier).creationCode, abi.encode(c.shrink));
    }

    function sp1LegInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        return abi.encodePacked(type(SP1BlockVerifier).creationCode, abi.encode(address(d.sp1), c.pins.sp1Vkey));
    }

    function chainInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        address[] memory set = new address[](2);
        set[0] = address(d.zirenLeg);
        set[1] = address(d.sp1Leg);
        return abi.encodePacked(
            type(TacitBlocksV2).creationCode,
            abi.encode(
                set,
                c.ops,
                c.relation,
                d.turns,
                c.window,
                c.forceDelay,
                c.tac,
                c.dai,
                c.wsteth,
                c.emptyRoot,
                c.caps,
                c.tacSalt,
                address(d.hasher),
                c.minForcedLen,
                c.forceFee
            )
        );
    }

    function boxesInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        return abi.encodePacked(type(TacitV2Boxes).creationCode, abi.encode(address(d.chain), c.live));
    }

    function zapInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        return abi.encodePacked(type(TacitV2Zap).creationCode, abi.encode(address(d.chain), c.permit2));
    }

    function lensInit(Deployed memory d) public pure returns (bytes memory) {
        return abi.encodePacked(type(TacitV2Lens).creationCode, abi.encode(address(d.chain)));
    }

    function gateInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        return abi.encodePacked(type(ZirenStreamGate).creationCode, abi.encode(address(d.lens), c.shrink));
    }

    function callsInit(Config memory c, Deployed memory d) public pure returns (bytes memory) {
        c;
        return abi.encodePacked(type(TacitV2Calls).creationCode, abi.encode(address(d.chain), address(d.boxes), address(d.zap)));
    }

    /// @dev Which turns contract the deployment makes: 0 none (TURNS given), 1 FixedTurns, 2 TacitSeatsV2.
    function _turnsKind(Config memory c) internal pure returns (uint256) {
        return c.turns != address(0) ? 0 : c.leader != address(0) ? 1 : 2;
    }

    /// @dev That the runtime code at `at` is what `initCode` leaves when its constructor runs at `at`: in a snapshot, `at` is given
    ///      `initCode` and called, which runs the constructor there and returns the runtime code it leaves; the snapshot is then
    ///      dropped. (No constructor here keeps its caller.)
    function _sameRuntime(address at, bytes memory initCode, string memory name) internal {
        require(at.code.length != 0, string.concat(name, ": no code"));
        bytes32 have = at.codehash;
        uint256 snap = vm.snapshotState();
        vm.etch(at, initCode);
        (bool ok, bytes memory runtime) = at.call("");
        vm.revertToState(snap);
        require(ok && keccak256(runtime) == have, string.concat(name, ": not the pinned code run with the inputs given"));
    }

    function _view(address to, bytes memory data) internal view returns (bytes memory r) {
        bool ok;
        (ok, r) = to.staticcall(data);
        require(ok && r.length >= 32, "Ziren entry: no kernel list");
    }

    /// @dev Whether no DELEGATECALL, CALLCODE or SELFDESTRUCT in `code` can run: ZirenBlockVerifier's scan, read the same way.
    function _runsOnlyItself(bytes memory code) internal pure returns (bool ok) {
        assembly ("memory-safe") {
            ok := 1
            let live := 1
            let end := add(add(code, 32), mload(code))
            for { let p := add(code, 32) } lt(p, end) { p := add(p, 1) } {
                let op := byte(0, mload(p))
                if eq(op, 0x5b) { live := 1 }
                if live {
                    if or(or(eq(op, 0xf4), eq(op, 0xf2)), eq(op, 0xff)) {
                        ok := 0
                        break
                    }
                    if or(or(iszero(op), eq(op, 0x56)), or(eq(op, 0xf3), or(eq(op, 0xfd), eq(op, 0xfe)))) { live := 0 }
                }
                if and(gt(op, 0x5f), lt(op, 0x80)) { p := add(p, sub(op, 0x5f)) }
            }
        }
    }

    /// @notice The places `json` holds (`script/create3.json`), for CreateX at `CREATEX`.
    function readPlaces(string memory json) public view returns (Places memory p) {
        require(vm.parseJsonAddress(json, ".createx") == CREATEX, "create3.json: not CreateX");
        p.deployer = vm.parseJsonAddress(json, ".deployer");
        p.turns = _readPlace(json, ".FixedTurns");
        p.sp1 = _readPlace(json, ".SP1VerifierPraxis");
        p.zirenLeg = _readPlace(json, ".ZirenBlockVerifier");
        p.sp1Leg = _readPlace(json, ".SP1BlockVerifier");
        p.hasher = _readPlace(json, ".TacitV2Hasher");
        p.chain = _readPlace(json, ".TacitBlocksV2");
        p.boxes = _readPlace(json, ".TacitV2Boxes");
        p.zap = _readPlace(json, ".TacitV2Zap");
        if (vm.keyExistsJson(json, ".TacitV2Calls")) p.calls = _readPlace(json, ".TacitV2Calls");
        if (vm.keyExistsJson(json, ".TacitV2Lens")) p.lens = _readPlace(json, ".TacitV2Lens");
        if (vm.keyExistsJson(json, ".ZirenStreamGate")) p.gate = _readPlace(json, ".ZirenStreamGate");
        p.zirenEntry = _readPlace(json, ".ZirenShrinkVerifier");
        p.zirenTail = _readPlace(json, ".ZirenWhirTail");
        p.zirenClosing = _readPlace(json, ".ZirenClosing");
        // the kernels: ZirenKernel00, ZirenKernel01, ... with no gap. A build's entry calls as many as it has (the build's
        // `kernel_count`), which need not be the places' count: the places file may hold more slots than a build uses (the R33
        // candidate has 38 kernels where the file holds 40), and then `ZirenKernelCount` names how many of the first are in use.
        // The entry's kernel count and each kernel's address are checked against these places on deploy and on verify, so a count
        // that is not the build's is refused there, as it was.
        string[] memory keys = vm.parseJsonKeys(json, "$");
        uint256 n;
        bool counted;
        for (uint256 i; i < keys.length; ++i) {
            if (_isKernelKey(keys[i])) ++n;
            else if (keccak256(bytes(keys[i])) == keccak256("ZirenKernelCount")) counted = true;
        }
        if (counted) {
            uint256 used = vm.parseJsonUint(json, ".ZirenKernelCount");
            require(used != 0 && used <= n, "create3.json: ZirenKernelCount is not within the kernel places");
            n = used;
        }
        require(n != 0 && n <= 256, "create3.json: no Ziren kernels");
        p.zirenKernels = new Place[](n);
        for (uint256 i; i < n; ++i) {
            p.zirenKernels[i] = _readPlace(json, string.concat(".ZirenKernel", i < 10 ? "0" : "", vm.toString(i)));
        }
    }

    /// @dev Whether `key` names a kernel place: "ZirenKernel" and two digits.
    function _isKernelKey(string memory key) internal pure returns (bool) {
        bytes memory k = bytes(key);
        return k.length == 13 && _startsWith(key, "ZirenKernel") && k[11] >= "0" && k[11] <= "9" && k[12] >= "0" && k[12] <= "9";
    }

    function _startsWith(string memory s, string memory prefix) internal pure returns (bool) {
        bytes memory a = bytes(s);
        bytes memory b = bytes(prefix);
        if (a.length < b.length) return false;
        for (uint256 i; i < b.length; ++i) {
            if (a[i] != b[i]) return false;
        }
        return true;
    }

    /// @notice That each place of `p` is the deployer's (its salt starts with the deployer's address and a zero byte), is where
    ///         CreateX's CREATE3 puts that salt for the deployer, and holds no code yet. `withTurns`: FixedTurns is deployed too.
    function checkPlaces(Places memory p, bool withTurns) public view {
        require(CREATEX.code.length != 0, "CreateX: no code");
        if (withTurns) _checkPlace(p.deployer, p.turns);
        _checkPlace(p.deployer, p.sp1);
        _checkPlace(p.deployer, p.zirenLeg);
        _checkPlace(p.deployer, p.sp1Leg);
        _checkPlace(p.deployer, p.hasher);
        _checkPlace(p.deployer, p.chain);
        _checkPlace(p.deployer, p.boxes);
        _checkPlace(p.deployer, p.zap);
    }

    /// @notice That each Ziren place of `p` (the entry, its WHIR tail and closing module, every kernel) is the deployer's, is where
    ///         CreateX's CREATE3 puts its salt, no two are alike (nor like the other places), and: `free` they hold no code yet (before
    ///         `deployZiren`), not `free` each holds code (before the chain is deployed over them).
    function checkZirenPlaces(Places memory p, bool free) public view {
        require(CREATEX.code.length != 0, "CreateX: no code");
        Place[] memory all = new Place[](3 + p.zirenKernels.length);
        all[0] = p.zirenEntry;
        all[1] = p.zirenTail;
        all[2] = p.zirenClosing;
        for (uint256 i; i < p.zirenKernels.length; ++i) {
            all[3 + i] = p.zirenKernels[i];
        }
        Place[8] memory core = [p.chain, p.zap, p.boxes, p.turns, p.sp1, p.zirenLeg, p.sp1Leg, p.hasher];
        Place[3] memory later = [p.calls, p.lens, p.gate];
        for (uint256 k; k < 3; ++k) {
            if (later[k].addr == address(0)) continue;
            for (uint256 j; j < 8; ++j) {
                require(later[k].addr != core[j].addr && later[k].salt != core[j].salt, "CREATE3: two places alike");
            }
            for (uint256 j; j < k; ++j) {
                require(later[k].addr != later[j].addr && later[k].salt != later[j].salt, "CREATE3: two places alike");
            }
        }
        for (uint256 i; i < all.length; ++i) {
            for (uint256 k; k < 3; ++k) {
                require(later[k].addr == address(0) || (all[i].addr != later[k].addr && all[i].salt != later[k].salt), "CREATE3: two places alike");
            }
            _checkPlace(p.deployer, all[i], free);
            for (uint256 j; j < i; ++j) {
                require(all[i].addr != all[j].addr && all[i].salt != all[j].salt, "CREATE3: two places alike");
            }
            for (uint256 j; j < 8; ++j) {
                require(all[i].addr != core[j].addr && all[i].salt != core[j].salt, "CREATE3: two places alike");
            }
        }
    }

    /// @notice That `entry` is the Ziren place's and lists the kernel places in their order: its kernel count is the places', and
    ///         `kernels(i)` is the i-th place's address. (The entry's code hash, pinned, fixes its WHIR tail and closing module.)
    function checkZirenKernelPlaces(address entry, Places memory p) public view {
        require(entry == p.zirenEntry.addr, "Ziren entry: not its CREATE3 place");
        uint256 n = abi.decode(_view(entry, abi.encodeWithSignature("kernelCount()")), (uint256));
        require(n == p.zirenKernels.length, "Ziren entry: not the kernels of the places");
        for (uint256 i; i < n; ++i) {
            address k = abi.decode(_view(entry, abi.encodeWithSignature("kernels(uint256)", i)), (address));
            require(k == p.zirenKernels[i].addr, "Ziren entry: a kernel not at its place");
        }
    }

    /// @notice The rest of what the Ziren entry runs: its WHIR tail and closing module (at their places), the proof cache module it
    ///         made and the closing driver the closing module made are plain code that runs only itself (the scan the kernels get),
    ///         and its kernel table holds exactly a STOP and the kernel places' addresses in order. (Each of these is also fixed by
    ///         a code hash in the code that made it, and the entry's code hash fixes the addresses it holds.)
    function checkZirenParts(address entry, Places memory p) public view {
        address cache = abi.decode(_view(entry, abi.encodeWithSignature("proofCacheModule()")), (address));
        address driver = abi.decode(_view(p.zirenClosing.addr, abi.encodeWithSignature("closingDriver()")), (address));
        address[4] memory parts = [p.zirenTail.addr, p.zirenClosing.addr, cache, driver];
        for (uint256 i; i < 4; ++i) {
            bytes memory code = parts[i].code;
            require(code.length != 0 && code[0] != 0xef && _runsOnlyItself(code), "Ziren entry: a part not plain code that runs only itself");
        }
        address table = abi.decode(_view(entry, abi.encodeWithSignature("kernelTable()")), (address));
        bytes memory want = hex"00";
        for (uint256 i; i < p.zirenKernels.length; ++i) {
            want = bytes.concat(want, bytes20(p.zirenKernels[i].addr));
        }
        require(keccak256(table.code) == keccak256(want), "Ziren entry: the kernel table is not the places'");
    }

    /// @notice Deploys the Ziren streaming entry's contracts at their CREATE3 places (`script/create3.json`), in this order: each
    ///         kernel, the WHIR tail, the closing module, then the entry with those addresses as its constructor arguments, so its
    ///         runtime code (immutables included) is the same on every chain. They come from the generator's build directory
    ///         (`ZIREN_BUILD`, default `ziren-build`: `native.json`, `whir-creation.bin`, `closing-creation.bin`,
    ///         `entry-creation.bin`), each checked against the build's manifest. With `CHECK_PINS` (default on mainnet) the entry's
    ///         code hash and the kernel list's hash must be those of `programs/pins.json`; the hashes are logged either way.
    function deployZiren() external {
        string memory dir = vm.envOr("ZIREN_BUILD", string("ziren-build"));
        Places memory p = readPlaces(vm.readFile(placesFile()));
        checkZirenPlaces(p, true);
        string memory native = vm.readFile(string.concat(dir, "/native.json"));
        uint256 n = p.zirenKernels.length;
        require(vm.parseJsonUint(native, ".kernel_count") == n, "build: not the kernels of the places");
        bytes memory entryInit = vm.readFileBinary(string.concat(dir, "/entry-creation.bin"));
        require(keccak256(entryInit) == vm.parseJsonBytes32(native, ".entry_creation_hash"), "build: not the entry creation code of its manifest");

        vm.startBroadcast(p.deployer);
        address[] memory ks = new address[](n);
        for (uint256 i; i < n; ++i) {
            string memory at = string.concat(".kernels[", vm.toString(i), "]");
            bytes memory init = vm.parseBytes(string.concat("0x", vm.parseJsonString(native, string.concat(at, ".bytecode"))));
            ks[i] = _makeAt(p.zirenKernels[i], init);
            require(ks[i].codehash == vm.parseJsonBytes32(native, string.concat(at, ".code_hash")), "build: a kernel not its manifest's code");
        }
        address tail = _makeAt(p.zirenTail, vm.readFileBinary(string.concat(dir, "/whir-creation.bin")));
        require(tail.codehash == vm.parseJsonBytes32(native, ".approved_whir_runtime_hash"), "build: the WHIR tail not its manifest's code");
        address closing = _makeAt(p.zirenClosing, vm.readFileBinary(string.concat(dir, "/closing-creation.bin")));
        require(closing.codehash == vm.parseJsonBytes32(native, ".closing_module_runtime_hash"), "build: the closing module not its manifest's code");
        address entry = _makeAt(p.zirenEntry, bytes.concat(entryInit, abi.encode(ks, tail, closing)));
        vm.stopBroadcast();

        checkZirenKernelPlaces(entry, p);
        checkZirenParts(entry, p);
        checkZirenEntryEmpty(entry);
        bytes32 kernelsHash = zirenKernels(entry);
        console2.log("Ziren entry", entry);
        console2.log("entry code hash:");
        console2.logBytes32(entry.codehash);
        console2.log("ziren_kernels_hash:");
        console2.logBytes32(kernelsHash);
        if (vm.envOr("CHECK_PINS", block.chainid == 1)) {
            require(entry.codehash == readPins(vm.readFile(PINS)).zirenEntry, "Ziren entry: not the pinned code");
            require(kernelsHash == readCodePins(vm.readFile(PINS)).zirenKernels, "Ziren entry: not the pinned kernels");
        }
    }

    /// @notice That the Ziren entry's first `ENTRY_SLOTS` storage slots are zero (a balance is only warned of: anyone can send one) (`vm.load`, `eth_getStorageAt`): a CREATE3 address commits to
    ///         no init code, and the entry is native code whose constructor takes only addresses, so a constructor that wrote storage is
    ///         what this finds. It holds only before the entry's first use (`begin` and `verify` write the streaming state and
    ///         `verified[digest]`): `deployZiren` runs it right after the creation, and anyone may rerun it (`checkZirenEntryUnused()`)
    ///         against a block before the first landing; after that the slots are the verifier's own and mapping entries are never
    ///         enumerable, so the creation transaction (`checkCreation zirenEntry <hash>`) is the check that stays true.
    function checkZirenEntryEmpty(address entry) public view {
        for (uint256 i; i < ENTRY_SLOTS; ++i) {
            require(vm.load(entry, bytes32(i)) == bytes32(0), "Ziren entry: a storage slot is not empty");
        }
        if (entry.balance != 0) console2.log("WARNING: the Ziren entry's place was sent ETH before it was made (wei):", entry.balance);
    }

    /// @notice `checkZirenEntryEmpty` on the entry of `script/create3.json`, for use before its first `begin`.
    function checkZirenEntryUnused() external view {
        checkZirenEntryEmpty(readPlaces(vm.readFile(placesFile())).zirenEntry.addr);
        console2.log("the Ziren entry's first storage slots are empty (valid before its first use only)");
    }

    /// @notice The pins `json` holds (`programs/pins.json`): every one there, none zero.
    function readPins(string memory json) public view returns (Pins memory p) {
        p.sp1Elf = vm.parseJsonBytes32(json, ".sp1.elf_sha256");
        p.sp1Vkey = vm.parseJsonBytes32(json, ".sp1.vkey");
        p.zirenElf = vm.parseJsonBytes32(json, ".ziren.elf_sha256");
        p.zirenVkey = vm.parseJsonBytes32(json, ".ziren.program_vkey");
        p.zirenEntry = vm.parseJsonBytes32(json, ".ziren.entry_codehash");
        p.hasher = vm.parseJsonBytes32(json, ".exodus.hasher_codehash");
        p.emptyNoteRoot = vm.parseJsonBytes32(json, ".exodus.empty_note_root");
        require(
            p.sp1Elf != 0 && p.sp1Vkey != 0 && p.zirenElf != 0 && p.zirenVkey != 0 && p.zirenEntry != 0 && p.hasher != 0
                && p.emptyNoteRoot != 0,
            "pins: a pin is zero"
        );
        // the relation id, printed by both legs' `pin` binaries: the two agree, and a pin file that names one leg's and not the other's
        // is refused (a file that names neither reads as zero, which `checkMainnetConfig` refuses)
        bool sp1Id = vm.keyExistsJson(json, ".sp1.relation_id");
        bool zirenId = vm.keyExistsJson(json, ".ziren.relation_id");
        require(sp1Id == zirenId, "pins: the relation id is pinned for one leg only");
        if (sp1Id) {
            p.relationId = vm.parseJsonBytes32(json, ".sp1.relation_id");
            require(p.relationId != 0 && p.relationId == vm.parseJsonBytes32(json, ".ziren.relation_id"), "pins: the legs disagree on the relation id");
        }
    }

    /// @notice That `json` (`programs/pins.json`) records the Ziren entry as built over the pinned block program: the application key
    ///         its generator baked in (`ziren.entry_application`, written by `pins.sh ziren-entry` only after `check-binding.py`
    ///         compared it with the generator's compiled program) is the pinned `ziren.program_vkey`, and its baked recursion root
    ///         (`ziren.entry_recursion_root`) is the pinned `ziren_zk.vk_root`. The entry exposes no key on chain, so its code hash
    ///         (`ziren.entry_codehash`) is what carries this; a file that does not say it is refused.
    function checkEntryBinding(string memory json) public view {
        require(vm.keyExistsJson(json, ".ziren.entry_application") && vm.keyExistsJson(json, ".ziren.entry_recursion_root"), "pins: the entry's baked keys are not recorded");
        bytes32 app = vm.parseJsonBytes32(json, ".ziren.entry_application");
        bytes32 root = vm.parseJsonBytes32(json, ".ziren.entry_recursion_root");
        require(app != 0 && app == vm.parseJsonBytes32(json, ".ziren.program_vkey"), "Ziren entry: not built over the pinned program key");
        require(root != 0 && vm.keyExistsJson(json, ".ziren_zk.vk_root") && root == vm.parseJsonBytes32(json, ".ziren_zk.vk_root"), "Ziren entry: not built over the pinned recursion root");
    }

    /// @notice That `entry` is the pinned shrink entry (`codehash`) and the streaming build with the first step merged into `begin`
    ///         (`--merge-first-step`): `begin(bytes,bytes32,bytes)`, `step(uint256,bytes,bytes)` and `verify(bytes,bytes32)` are in
    ///         its dispatch, read from `IZirenStream` (the one place that fixes them). The build without the merge (`begin(bytes,bytes32)`
    ///         and a step 0) is refused: the gate and the leader would call its `begin` wrongly.
    function checkZirenEntry(address entry, bytes32 codehash) public view {
        require(entry.code.length != 0, "Ziren entry: no code");
        require(entry.codehash == codehash, "Ziren entry: not the pinned code");
        bytes memory code = entry.code;
        require(
            _dispatches(code, IZirenStream.begin.selector) && _dispatches(code, IZirenStream.step.selector)
                && _dispatches(code, IZirenStream.verify.selector),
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

    function _readPlace(string memory json, string memory key) internal pure returns (Place memory) {
        return Place(vm.parseJsonBytes32(json, string.concat(key, ".salt")), vm.parseJsonAddress(json, string.concat(key, ".address")));
    }

    /// @dev CreateX guards a salt that starts with its caller's address and a zero byte as keccak256(caller, salt).
    function _checkPlace(address deployer, Place memory p) internal view {
        _checkPlace(deployer, p, true);
    }

    function _checkPlace(address deployer, Place memory p, bool free) internal view {
        require(bytes20(p.salt) == bytes20(deployer) && p.salt[20] == 0, "CREATE3: a salt not the deployer's");
        bytes32 guarded = keccak256(abi.encode(bytes32(uint256(uint160(deployer))), p.salt));
        require(ICreateX(CREATEX).computeCreate3Address(guarded) == p.addr, "CREATE3: a place not its salt's");
        if (free) require(p.addr.code.length == 0, "CREATE3: a place already taken");
        else require(p.addr.code.length != 0, "CREATE3: a place holds no code");
    }

    /// @dev Deploys `initCode` with CREATE3 through CreateX to `p` and nowhere else.
    function _makeAt(Place memory p, bytes memory initCode) internal returns (address a) {
        a = ICreateX(CREATEX).deployCreate3(p.salt, initCode);
        require(a == p.addr, "CREATE3: not where its salt says");
    }

    /// @dev Deploys `initCode`: with CREATE3 through CreateX, to `p` and nowhere else, or with plain CREATE.
    function _make(Config memory c, Place memory p, bytes memory initCode) internal returns (address a) {
        if (c.create3) {
            a = ICreateX(CREATEX).deployCreate3(p.salt, initCode);
            require(a == p.addr, "CREATE3: not where its salt says");
        } else {
            assembly ("memory-safe") {
                a := create(0, add(initCode, 0x20), mload(initCode))
            }
            require(a != address(0), "CREATE: failed");
        }
    }

    function _token(address token, string memory symbol) internal view {
        require(keccak256(bytes(IERC20Metadata(token).symbol())) == keccak256(bytes(symbol)), "token: not the symbol expected");
        require(IERC20Metadata(token).decimals() == 18, "token: not 18 decimals");
    }
}
