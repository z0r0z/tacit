// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ITacitV2Hasher} from "./TacitV2Hasher.sol";
// the beta's verifier and turns interfaces: the same verifiers check this chain's blocks, and a seat market of the same code
// leads its turns
import {IBlockVerifier, ITurns} from "./TacitBlocksV2.sol";

/// @title TidePool
/// @notice TacitBlocksV2 for four ERC-20 tokens: a proven chain of private notes in assets 1 to 4, each an ERC-20 fixed at
///         deployment. It runs the block program TacitBlocksV2 runs, unchanged (`contracts/starfish/block`), so the same deployed
///         verifiers check its blocks; the block program binds each block to its chain (`CHAIN`), so a block of one chain never
///         lands on another. It holds every deposited token and pays every exit. It trusts its block verifiers (every one not
///         dropped must accept a block) and, after a freeze, its `HASHER` for the exodus. Spend relation: `contracts/starfish/spend`.
///
///         Differences from TacitBlocksV2, and nothing else:
///         - No native ETH asset: assets 1 to 4 are ERC-20s (`TOKEN1` to `TOKEN4`). ETH enters the contract only through `force`'s
///           escrow (below); `deposit` is not payable and there is no `receive` or `fallback`.
///         - No caps: every block names word 17 = `NO_CAPS` (no `setCaps`, `capsAt`, `capOf`); what the chain holds of an asset is
///           bounded only by the block program's u64 counts.
///         - No TAC switch (`switchTac`, `SwitchedTac`, `tacToken`).
///         - Governance is minimal: `GOVERNANCE` (address(0) for none) may `scheduleDrop` / `cancelDrop` a verifier and `retire` the
///           chain once (stops new deposits only), and nothing else: it cannot pause, move a note, change a cap or touch a token.
///           A drop is made by anyone (`drop`) after DROP_DELAY and within DROP_GRACE; the first verifier (the hash-based leg) only
///           from a retired chain that is `stuck`, any other one while at least one remains.
///         - The forced entry's ETH escrow is the beta's (`FORCE_FEE`, `forceFeeNow`, `forcedFee`, `forcedBy`, `refundForced`),
///           paid to whoever lands the block that takes the entry, but, there being no ETH asset, a payout that cannot be pushed
///           (PUSH_GAS) is credited in `ethOwed` and pulled with `withdrawEth` (the beta credits `owed[ETH]`). Escrow ETH is no
///           asset's balance, so `freeze` counts only each token's own balance, and `refundForced` works after a freeze.
///
///         Constructor order: the beta's, with its TAC, DAI and wstETH replaced by the four tokens, and without its caps and TAC
///         salt: (verifiers_, governance, spendVk, turns, window, forceDelay, tokens, emptyNoteRoot, hasher, minForcedLen,
///         forceFee).
///
///         - Share pools: a note counts shares of its asset's pool. A deposit buys shares at the pool's rate (what it paid above
///           their cost goes back to its refund address as the block lands); an exit sells them at it less 10 bps. A spend pays a
///           fee in shares worth at least the asset's least fee, which stays in the pool; any excess is a tip, paid as an exit to
///           the address the block names beside its time (word 12), or left in the pool.
///         - Deposits: named by their spend's body hash and kept by their record and refund address; unclaimed ones go back to
///           the refund address (`reclaim`).
///         - Forced queue: anyone may post a spend (`force`, with its ETH escrow); blocks must reach overdue entries in order. Once
///           the chain has been stuck for `skipWait` a block may pass the next overdue entries over unread; the escrow of an entry
///           passed over is paid to no one and stays in the contract. An entry also pays for itself in its bytes (`MIN_FORCED_LEN`).
///         - Moves: a spend may exit to a successor chain; a block publishes only each move's item and the successor's total per
///           asset (`migrationsOf`, `migrated`), which the successor makes the notes from. `retire` records the successor
///           governance names; wallets move wherever a spend says.
///         - Exodus: once the oldest queued entry no block has reached has been overdue for EXODUS_AFTER and either the queue has
///           been served slower than the service clock allows it, or nothing has landed for STUCK_AFTER, or a pass-over run is on,
///           anyone may `freeze` the chain, and every note leaves with no proof system (`commit`, `bind`, `exit`).
///
///         Every token must be a plain ERC-20: what arrives is what was sent (`deposit` checks it), and a transfer from the chain
///         moves exactly what it says. A token whose issuer can freeze the chain's balance can freeze its asset's exits, the exodus
///         included; the other assets are untouched (each asset's payouts come only from its own token).
contract TidePool {
    bytes internal constant LIST_DOMAIN = "tacit-v2-list";
    bytes internal constant MEMO_DOMAIN = "tacit-v2-memo";
    bytes internal constant STATE_DOMAIN = "tacit-v2-state";
    bytes internal constant CHAIN_DOMAIN = "tacit-v2-chain";
    bytes internal constant QUEUE_DOMAIN = "tacit-v2-queue";

    uint256 internal constant NOTE_TREE_DEPTH = 32;
    uint256 internal constant RECENT = 32;
    uint256 internal constant PUBLIC_WORDS = 18;
    uint256 internal constant DEPOSIT_LEN = 128; // asset ‖ shares ‖ body ‖ amount
    uint256 internal constant EXIT_LEN = 96; // asset ‖ amount ‖ address
    uint256 internal constant MIGRATION_LEN = 52; // successor ‖ item
    uint256 internal constant MIGRATION_TOTAL_LEN = 96; // successor (left-padded) ‖ asset ‖ amount
    uint256 internal constant FORCED_HEADER = 32 + 32 + 1; // anchor ‖ asset ‖ flags
    uint256 internal constant FORCED_DEPOSIT = 8 + 8 + 32; // shares ‖ amount ‖ body
    /// @dev The two top bits of each 4-byte word of a 32-byte word, which a body hash (the block program's `body_hash`: SHA-256 with
    ///      them cleared, eight values of the spend relation's 31-bit field) never sets.
    uint256 internal constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    /// @dev The nullifier tree before any spend (the block program's `nf_genesis_root`, the live chain's too).
    bytes32 internal constant NF_GENESIS_ROOT = 0xf17b0f821760732c27b2f8e967a3e18c976a57e176de5164378fdaf3e1796f0c;

    /// @notice Word 17 of every block: no cap on any asset (the block program's `NO_CAP`, u64::MAX, for each of the four).
    bytes32 public constant NO_CAPS = bytes32(type(uint256).max);
    /// @notice How many assets the chain holds.
    uint256 public constant ASSETS = 4;
    /// @notice One value unit of any asset: 1e10 base units (1e-8 of a token with 18 decimals). The block program's least fees and
    ///         virtual units are counted in value units, so each token is chosen (or wrapped: `ScaledToken`, `CoarseToken`) for a
    ///         value unit near its slot's: about 1e-8 dollars in assets 2 and 3, about 2e-5 dollars in assets 1 and 4 (`_virtual`).
    uint256 public constant UNIT = 1e10;
    /// @notice How long after the time a block names it may land.
    uint256 public constant TIME_WINDOW = 1 hours;
    /// @notice Bytes of each output's memo.
    uint256 internal constant MEMO_LEN = 1152;
    /// @notice How long a deposit stays pending before its refund address may take it back.
    uint256 public constant RECLAIM_AFTER = 7 days;
    /// @notice The longest WINDOW a deployment may set.
    uint256 internal constant MAX_WINDOW = 1 days;
    /// @notice The most queue entries a block must read before it may stop short of an overdue one. Design rule: this floor is what the
    ///         weakest landing the design counts on can prove (a leader reads about three spends a block in the time one landing has): a
    ///         valid forced spend costs the prover the work of an own spend. It is only a floor: a stronger prover reads more per landing,
    ///         and a queue deeper than the floor is read over several landings.
    uint256 public constant MAX_FORCED = 4;
    /// @notice The most keys a landed block may publish into the nullifier tree, fixed at deployment. The unit is keys, not spends: a
    ///         spend carries one to three keys (up to two note inputs, plus its deposit's key), and the keys of the queue entries the
    ///         block takes count too, so the cap is on `lists.nullifiers`, and every accepted spend carries at least one key, so
    ///         spends are at most this many as well. The guest commits that list's hash as a public value (`_listHash(2, ...)` against
    ///         word 5), so the count is exactly what the block's proof attests to, not a claim `land` takes on faith. It bounds what a
    ///         block publishes and the key count the proof was sized and tested for (an operator's own batching choice, which nothing
    ///         else on chain limits); it does not bound all prover work: an entry read and not taken, or a candidate whose proof is bad
    ///         (one verification, no key), adds no key. A design rule ties it to MAX_FORCED: a landing may have to take MAX_FORCED
    ///         overdue entries of three keys each, so 3 * MAX_FORCED must stay at most MAX_SPENDS (a test holds it).
    uint256 internal constant MAX_SPENDS = 45;
    /// @notice The bounds of FORCE_DELAY. The contract takes a short one (a test chain); a
    ///         deployment that serves real blocks sets FORCE_DELAY + OVERDUE_SLACK at least TIME_WINDOW, so that an entry posted while a
    ///         block is proven is not overdue at its landing (see OVERDUE_SLACK): the deploy script takes only the launch value.
    uint256 internal constant MIN_FORCE_DELAY = 10 minutes;
    uint256 internal constant MAX_FORCE_DELAY = 1 days;
    /// @notice How long past FORCE_DELAY, by the clock, an entry may wait before every landing must reach it: a block names its own
    ///         time (up to TIME_WINDOW before it lands), and an entry is overdue once it has waited FORCE_DELAY by that time or
    ///         FORCE_DELAY + OVERDUE_SLACK by the clock, so an entry posted while a block is proven makes it late only if proving and
    ///         landing take longer than FORCE_DELAY + OVERDUE_SLACK (so a block must be proven and landed within that of the entry's
    ///         posting: 70 minutes at the launch FORCE_DELAY of 1 hour). A landing reaches every overdue entry or reads MAX_FORCED of
    ///         them. An entry unreached FORCE_DELAY + EXODUS_AFTER + its lag (at most MAX_LAG) after it was posted makes the chain
    ///         freezable (`freeze`), whatever landed meanwhile.
    uint256 public constant OVERDUE_SLACK = 10 minutes;
    /// @notice A forced spend's size limit: 124 KiB, so it is one transaction the public mempool takes (128 KB in all, framing
    ///         included).
    uint256 public constant MAX_FORCED_LEN = 126_976;
    /// @notice A forced entry's least size, fixed at deployment (at most MAX_FORCED_LEN): every entry a block can take carries a
    ///         spend proof (119 to 123 KB), so a floor well under that costs a real spend nothing and makes each junk entry pay for
    ///         its bytes, where whoever proves blocks reads at least MAX_FORCED of them a block.
    uint256 public immutable MIN_FORCED_LEN;
    /// @notice The least ETH (wei, a whole number of value units) a forced entry escrows (`force`): paid to whoever lands the block
    ///         that takes the entry, so a spend nobody wants to serve still pays the leader that must. The escrow of an entry a block
    ///         passes over unread is paid to no one and stays in the chain for good (counted in `forcedEscrow`, never distributed): a
    ///         stalled round costs the entries' poster its escrow, where paying it back to the lander (who may be the poster) would
    ///         price the stall at nothing. Fixed at deployment; zero for none.
    uint256 public immutable FORCE_FEE;
    /// @notice The gas `force` prices an entry's escrow at: what posting a forced spend of the largest size costs its poster (MAX_FORCED_LEN
    ///         bytes of calldata at 35.4 gas a byte: the EIP-7623 floor's 40 for a nonzero byte, about 37 for a real mix, less a margin for
    ///         the zero bytes a payload has). A landing carries a forced entry's hash and output lists, not its payload, so this is a policy
    ///         price (the emergency door costs about what it costs to post, and a junk entry pays for the work it makes a prover do),
    ///         not a recovery of the landing's gas; it follows the base fee so the price follows the cost of posting. A constant, not governed.
    uint256 internal constant FORCE_FEE_GAS = 4_500_000;
    /// @notice The most `force` asks to escrow however high the base fee goes (0.01 ether, a multiple of UNIT): the emergency door
    ///         is never priced out of reach by a gas spike. At least FORCE_FEE (the constructor checks). A constant, not governed.
    uint256 internal constant FORCE_FEE_CAP = 0.01 ether;
    /// @notice The most gas a payout of escrow made as a block lands may spend in the receiver (`land`): a receiver that needs more
    ///         is credited instead (`ethOwed`, `withdrawEth`).
    uint256 internal constant PUSH_GAS = 10_000;
    /// @notice How long a scheduled verifier drop waits (and, as STUCK_AFTER, how long a first stall must have lasted to drop the first
    ///         verifier, `stuck`).
    uint256 internal constant DROP_DELAY = 7 days;
    /// @notice How long past its time a scheduled verifier drop stays good: one that is not made within DROP_GRACE lapses, and
    ///         governance schedules it anew (so a drop scheduled long ago and forgotten can never be made by anyone later).
    uint256 internal constant DROP_GRACE = 30 days;
    /// @notice How long nothing must have landed for the freeze's stall clause (`_exodusDue`): a day past SKIP_AFTER, so a block that
    ///         passes the stalling entry over always comes first.
    uint256 internal constant STUCK_AFTER = 8 days;
    /// @notice How long, by a block's time, the chain must have landed nothing and the first entry no block has reached have waited
    ///         overdue before that block may pass over the queue's next entries unread (`land`): an entry no block can read (one that
    ///         stops the block program, or that one verifier's program refuses and the other's takes) holds the chain for this long,
    ///         not for good, and whoever proves blocks can pass an entry over only after a week in which the chain moved not at all.
    ///         This is the first stall's wait; each further one in a run waits twice as long as the one before (`skipWait`).
    uint256 public constant SKIP_AFTER = 7 days;
    /// @dev The longest run `skipWait` counts: its wait (SKIP_AFTER << 3, 56 days) is past EXODUS_AFTER already.
    uint256 internal constant MAX_SKIP_RUN = 3;
    /// @notice Exodus: how long the chain's oldest queued entry no block has reached must have been overdue before anyone may
    ///         freeze it, whatever has landed meanwhile (a landing that reads past other entries but not this one does not reset
    ///         it); how old a commitment must be before it binds; and how old a binding must be before it pays. A block that passes
    ///         entries over is a landing, but the fourth stall of a run would wait 56 days to pass them over (`skipWait`), so
    ///         EXODUS_AFTER of it comes first: whoever proves blocks holds an entry out at most three times in a row.
    uint256 internal constant EXODUS_AFTER = 30 days;
    /// @dev The exodus's service clock: the time one queued entry is allowed. An entry's deadline moves back by the time the entries
    ///      ahead of it take at this rate (192 a day, half what four a landing every 15 minutes reads), see `_lag` and `_exodusDue`.
    uint256 internal constant SERVICE_TIME = 450;
    /// @dev The most an entry's deadline moves back, so no queue however deep holds the exodus past EXODUS_AFTER + MAX_LAG.
    uint256 internal constant MAX_LAG = 335 days;
    /// @dev `forcedAt`'s fields between the posting time (40 bits) and the poster (160): the escrow in value units (31 bits, about
    ///      21.47 ETH) and the entry's lag in seconds (25 bits, more than MAX_LAG).
    uint256 internal constant FEE_MASK = 0x7fffffff;
    uint256 internal constant LAG_SHIFT = 71;
    uint256 internal constant LAG_MASK = 0x1ffffff;
    /// @notice How old a commitment must be before `bind` may reveal it.
    uint256 internal constant REVEAL_DELAY = 1 hours;
    /// @notice How old a binding must be before `exit` pays to it.
    uint256 internal constant BIND_SETTLE = 1 days;
    /// @dev The block program's state bytes (`State::to_bytes`) and where the freeze reads them: the note root and count, the
    ///      nullifier tree's root and record count, and each asset's pool and shares (u64 each, big-endian, in asset order).
    uint256 internal constant STATE_LEN = 2264;
    uint256 internal constant STATE_NF = 1064;
    uint256 internal constant STATE_POOLS = 2200;

    address internal immutable V0;
    address internal immutable V1;
    address internal immutable V2;
    address internal immutable V3;
    /// @notice How many verifiers the chain started with; every one not dropped must accept a block.
    uint256 public immutable VERIFIER_COUNT;
    /// @notice The ops multisig; address(0) for none.
    address public immutable GOVERNANCE;
    /// @notice The spend relation's id, which the block program commits to (public word 9).
    bytes32 public immutable SPEND_VK;
    /// @notice Who leads each turn.
    ITurns public immutable TURNS;
    /// @notice How long after the last landing only the turn's leader may land (unless the queue is `backlogged`).
    uint256 public immutable WINDOW;
    /// @notice How long a queued entry waits before blocks must reach it.
    uint256 public immutable FORCE_DELAY;
    /// @notice This chain's id in the block program: SHA-256(CHAIN_DOMAIN ‖ chain id ‖ this address).
    bytes32 public immutable CHAIN;
    /// @notice The empty note tree's root the chain began from (its genesis state's), part of the runtime code: a deployment whose
    ///         code hash matches the published one began from the root published with it. Its other genesis storage (balances,
    ///         pending entries) is not part of the code, and a CREATE3 address commits to no init code: the deploy script checks
    ///         part of it at genesis (`checkGenesis`: the first slots, getters and zero balances, not mapping entries), and a
    ///         later `check` cannot: outsiders must read the creation transaction.
    bytes32 public immutable EMPTY_NOTE_ROOT;
    /// @notice The token of each asset, 1 to 4, fixed at deployment: four different ERC-20 contracts.
    address public immutable TOKEN1;
    address public immutable TOKEN2;
    address public immutable TOKEN3;
    address public immutable TOKEN4;
    /// @notice The exodus hashes (`TacitV2Hasher`): the spend relation's Poseidon2 and the nullifier tree's SHA-256 compression.
    ITacitV2Hasher public immutable HASHER;

    /// @notice The block program's state digest after the last block.
    bytes32 public state;
    /// @notice The note tree root after the last block (the frozen root after `freeze`).
    bytes32 public noteRoot;
    /// @notice Blocks landed.
    uint64 public height;
    /// @notice When the last block landed (deployment time before any).
    uint64 public lastLanded;
    /// @notice Queue entries posted, and the first no block has reached.
    uint64 public queued;
    uint64 public queueDone;
    /// @notice The time the last block named (word 12): no block names an earlier one.
    uint64 public lastTime;
    /// @notice When the last block that passed entries over landed, and how many such blocks ran (`skipWait`).
    uint64 internal lastSkipped;
    uint8 internal skipRun;
    /// @notice ETH escrowed by forced entries no block has taken yet, in value units (`force`).
    uint64 public forcedEscrow;
    /// @notice Note roots a landed block produced, which a forced spend may anchor to.
    mapping(bytes32 => bool) public knownRoot;

    /// A deposit waiting for its spend: who gets it back on a reclaim, when it was made, and the queue entry (+1) that takes it.
    struct Pending {
        address refund;
        uint40 madeAt;
        uint56 forced;
    }

    /// @notice Pending deposits by `depositKey`: their record, as the block program publishes it, and their refund address, so one
    ///         who copies a pending deposit's record makes a deposit of its own and keeps no one out.
    mapping(bytes32 => Pending) public pending;
    /// @notice The queue's running hash before entry i, and when entry i was posted.
    mapping(uint256 => bytes32) public queueHash;
    /// @dev Entry i: when it was posted (low 40 bits), its escrow in value units (31 bits from bit 40), its lag in seconds (25 bits
    ///      from LAG_SHIFT: how far its exodus deadline is moved back for the queue it was posted behind, `_lag`) and its poster (the
    ///      top 160 bits).
    mapping(uint256 => uint256) internal forcedAt;
    /// @notice What exits have credited, by asset and address, in base units; `withdraw` pays it out.
    mapping(bytes32 => mapping(address => uint256)) public owed;
    /// @notice Every asset's `owed`, summed: what exits have credited and `withdraw` has not paid, in base units.
    mapping(bytes32 => uint256) public totalOwed;
    /// @notice What the exodus's exits have taken out of each asset's pool, in value units: zero until the freeze (and after it, for a
    ///         state whose pool is the one the chain counted, as every honest one is, until the first exit).
    mapping(bytes32 => uint256) public exodusTaken;
    /// @notice Value units behind each asset's notes: its share pool's worth, which is the pool the last block named (words 13 and 14;
    ///         a landing holds them to the contract's own count of what came in and went out), less what the exodus has taken.
    function inChain(bytes32 asset) public view returns (uint256) {
        return _pool(asset).pool - exodusTaken[asset];
    }

    /// @notice Value units of each asset in deposits no block has taken in yet.
    mapping(bytes32 => uint256) public pendingIn;
    /// @notice The hash of each landed block's moves to successors (the block program's list 6, `SHA-256("tacit-v2-list" ‖ 6 ‖
    ///         count ‖ (successor ‖ item) …)`, word 15), by height, zero for a block that moved nothing: a successor makes the notes
    ///         of the moves naming it once shown a list with this hash, each item once, each item binding the note there, the asset
    ///         and the value (`SHA-256("tacit-v2-migrate" ‖ successor ‖ asset ‖ note ‖ value)`).
    mapping(uint256 => bytes32) public migrationsOf;
    /// @notice What each landed block moved to each successor in each asset, in value units: its total, credited to it in `owed`
    ///         as the block landed. A successor makes notes worth no more than this from a block.
    mapping(uint256 => mapping(address => mapping(bytes32 => uint256))) public migrated;

    /// One asset's share pool as the last block left it: the value units behind its notes and the shares they count.
    struct Pool {
        uint64 pool;
        uint64 shares;
    }

    /// Each asset's share pool as the last block left it, two assets a word as words 13 and 14 hold them (assets 1 and 2 at 0,
    /// 3 and 4 at 1; each asset pool ‖ shares, u64 each, the first asset's in the top half): read by `pools`.
    mapping(uint256 => bytes32) internal poolWords;
    /// @notice Bit i set: verifier i is dropped for good.
    uint8 public disabled;
    /// @notice A scheduled drop: the verifier's index + 1 (0 for none), and when it may take effect.
    uint8 public dropping;
    uint64 public dropAt;
    /// @notice The successor this chain was retired to; address(0) while deposits are open.
    address public successor;
    /// @notice Whether the chain is frozen for its exodus (`freeze`): no block lands and nothing comes in, ever again.
    bool public frozen;

    /// @notice The frozen state's note count, nullifier tree root and nullifier record count, which every exit is checked against
    ///         (with `noteRoot`, set from the same state).
    uint64 internal exodusNotes;
    uint64 internal exodusNfSize;
    bytes32 internal exodusNfRoot;
    /// @notice What the freeze set aside for each asset's notes, in base units: its pool's worth, or what the chain held beyond its
    ///         pending deposits and credits where that was less. Every exit of the asset pays this share of the pool's worth.
    mapping(bytes32 => uint256) public exodusHeld;
    /// @notice When each commitment (`commit`) was first made.
    mapping(bytes32 => uint256) public commits;

    /// Where an owner's notes exit to: the address, when the commitment it was revealed from was made, and when it was bound.
    struct Binding {
        address to;
        uint40 committedAt;
        uint40 boundAt;
    }

    /// @notice Each owner key's binding, and the nullifier key its binding revealed (what names its notes' nullifiers; it spends
    ///         nothing, which takes the spend key it hashes).
    mapping(bytes32 => Binding) public bindings;
    mapping(bytes32 => bytes32) internal nullifierKeyOf;
    /// @notice ETH a payout of forced-entry escrow could not push (a receiver that refuses it or needs more than PUSH_GAS, or a dead
    ///         end), and a refund after a freeze, by address, in wei; `withdrawEth` pays it. The only ETH account: no asset is ETH.
    mapping(address => uint256) public ethOwed;
    /// @notice What `ethOwed` holds in all, in wei.
    uint256 public totalEthOwed;
    /// @notice Nullifiers of the notes that have exited.
    mapping(bytes32 => bool) public exited;
    /// @dev The first queue entry posted after the current pass-over run began (`land`): only it and the entries after it are
    ///      under the run's clause of `_exodusDue`. Last in the layout, so the slots before it do not move.
    uint64 internal runFrom;

    bool private transient locked;

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from);
    /// @notice `words` is SHA-256 of the block's public values as landed: with it, anyone reading the landing's calldata can check
    ///         the words and, through the list hashes inside them, every list it published, from logs and calldata alone.
    event Landed(uint256 indexed height, bytes32 state, bytes32 noteRoot, address indexed by, bytes32 words);
    /// @notice Block `height` as landed: its public values and the lists it published, so a landing is read from logs alone, whoever
    ///         sent it and through whatever contract.
    event Published(uint256 indexed height, bytes publicValues, Lists lists);
    /// @notice A block passed over `count` queue entries unread, the first being entry `from` (`land`).
    event Skipped(uint256 indexed height, uint256 from, uint256 count);
    event Withdrawn(bytes32 indexed asset, address indexed to, uint256 amount);
    event Reclaimed(bytes32 indexed asset, address indexed to, uint256 amount);
    event Forced(uint256 indexed index, address indexed by, bytes payload);
    /// @notice The escrow of the entries a block took, paid to `to` (or credited, if `to` could not take it in PUSH_GAS).
    event ForcedPaid(uint256 indexed height, address indexed to, uint256 amount);
    event ForcedRefunded(uint256 indexed index, address indexed to, uint256 amount);
    event EthWithdrawn(address indexed to, uint256 amount);
    event DropScheduled(uint8 indexed index, uint256 when);
    event DropCancelled(uint8 indexed index);
    event VerifierDropped(uint8 indexed index, address verifier);
    event Retired(address indexed successor);
    /// @notice A block's moves to the successor `to` in `asset`, `value` units in all, credited to it as the block landed.
    event Migrated(uint256 indexed height, address indexed to, bytes32 indexed asset, uint256 value);
    event ExodusBegun(uint256 indexed height, bytes32 noteRoot, bytes32 nfRoot);
    event Committed(bytes32 indexed commitment);
    event Bound(bytes32 indexed owner, address indexed to, uint256 committedAt);
    event Exited(bytes32 indexed owner, bytes32 indexed nullifier, bytes32 indexed asset, uint256 units, uint256 amount);

    error Reentered();
    error BadVerifierSet();
    error BadVerifierIndex();
    error BadTurns();
    error BadWindow();
    error BadToken();
    error BadRoot();
    error BadAsset(bytes32 asset);
    error BadValue();
    error BadBody();
    error OverCap();
    error WrongCaps();
    error DepositPending();
    error NotPending();
    error TooSoon();
    error NotStuck();
    error NotYourTurn();
    error BadPublicValues();
    error BadProof(uint256 verifier);
    /// @dev More keys than MAX_SPENDS in the nullifier list: the count is keys (a spend has one to three), whatever the name says.
    error TooManySpends(uint256 nullifiers);
    error NotOnTop();
    error WrongRelation();
    error BadList(uint8 list);
    error UnknownAnchor(bytes32 anchor);
    error NoSuchDeposit(uint256 deposit);
    error BadAddress(uint256 entry);
    error BadForceDelay();
    error BadPayload();
    error NotDepositor();
    error DepositQueued();
    error BadQueue();
    error QueueOverdue();
    error BadTime();
    error BadSkip();
    error Insolvent();
    error NotGovernance();
    error Retired_();
    error DropExpired();
    error BadFeeTo();
    error BadHasher();
    error Frozen();
    error NotFrozen();
    error BadState();
    error AlreadyBound();
    error NotBound();
    error AlreadyExited();
    error BalanceUnread(address token);
    error BadNote();
    error BadWitness();

    /// @notice The lists a block publishes, in the block program's committed order: the new notes' leaves (32 bytes each) and
    ///         their memos (MEMO_LEN bytes each), nullifiers, anchors, deposits (128 bytes each) and exits (96); and, which the block
    ///         does not commit, for each deposit in order the refund address of the pending deposit the landing takes in for it (a
    ///         deposit is kept by its record and its refund address, and two kept for one record are one spend's: whichever is taken,
    ///         the other goes back to its refund address).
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

    /// One note's exit (`exit`): its opening (asset, rho, value in shares) and position, its 32 siblings in the frozen note tree
    /// (bottom up), and the frozen nullifier tree's record just below its nullifier (value, next value, index, 32-level path),
    /// which shows the nullifier never entered: the note was never spent.
    struct ExodusNote {
        bytes32 asset;
        uint256[6] rho;
        uint256 value;
        uint256 position;
        bytes32[32] siblings;
        bytes32 lowValue;
        bytes32 lowNext;
        uint256 lowIndex;
        bytes32[32] lowPath;
    }

    modifier nonReentrant() {
        _lock();
        _;
        _unlock();
    }

    /// @dev The lock as two functions and not inline in the modifier, which every guarded entry would copy: the core must fit EIP-170's
    ///      limit (24,576 bytes) with the lock on every entry that moves value or state (`test_theCodeFitsTheContractSizeLimit`).
    function _lock() private {
        if (locked) revert Reentered();
        locked = true;
    }

    function _unlock() private {
        locked = false;
    }

    modifier onlyGovernance() {
        if (msg.sender != GOVERNANCE || GOVERNANCE == address(0)) revert NotGovernance();
        _;
    }

    /// @param verifiers_ The verifier set (one to four), the hash-based leg first: the beta's deployed legs.
    /// @param governance The ops multisig (`GOVERNANCE`); address(0) for none.
    /// @param spendVk The spend relation's id (`SPEND_VK`).
    /// @param turns Who leads each turn (`TURNS`).
    /// @param window How long a turn's leader has alone after the last landing (`WINDOW`), at most MAX_WINDOW.
    /// @param forceDelay How long a queued entry waits before it is overdue (`FORCE_DELAY`).
    /// @param tokens The token of each asset, 1 to 4: four different contracts.
    /// @param emptyNoteRoot The empty note tree's root under the relation's hash, which the block program's genesis state uses.
    /// @param hasher The exodus hashes (`TacitV2Hasher`), whose code hash the deploy script checks against programs/pins.json.
    /// @param minForcedLen A forced entry's least size (`MIN_FORCED_LEN`), at most MAX_FORCED_LEN.
    /// @param forceFee A forced entry's least escrow in wei (`FORCE_FEE`), a multiple of UNIT, at most FORCE_FEE_CAP.
    constructor(
        address[] memory verifiers_,
        address governance,
        bytes32 spendVk,
        ITurns turns,
        uint256 window,
        uint256 forceDelay,
        address[4] memory tokens,
        bytes32 emptyNoteRoot,
        ITacitV2Hasher hasher,
        uint256 minForcedLen,
        uint256 forceFee
    ) {
        if (forceFee % UNIT != 0 || forceFee > FORCE_FEE_CAP) revert BadValue();
        FORCE_FEE = forceFee;
        uint256 n = verifiers_.length;
        if (n == 0 || n > 4) revert BadVerifierSet();
        for (uint256 i; i < n; ++i) {
            if (verifiers_[i].code.length == 0) revert BadVerifierSet();
            for (uint256 j; j < i; ++j) {
                if (verifiers_[j] == verifiers_[i]) revert BadVerifierSet();
            }
        }
        if (address(turns).code.length == 0) revert BadTurns();
        if (window > MAX_WINDOW) revert BadWindow();
        if (forceDelay < MIN_FORCE_DELAY || forceDelay > MAX_FORCE_DELAY) revert BadForceDelay();
        // each asset's token is its own contract, so no asset's payouts can reach what another holds
        for (uint256 i; i < ASSETS; ++i) {
            if (tokens[i].code.length == 0) revert BadToken();
            for (uint256 j; j < i; ++j) {
                if (tokens[j] == tokens[i]) revert BadToken();
            }
        }
        if (emptyNoteRoot == bytes32(0)) revert BadRoot();
        if (address(hasher).code.length == 0) revert BadHasher();
        if (minForcedLen > MAX_FORCED_LEN) revert BadPayload();
        MIN_FORCED_LEN = minForcedLen;
        HASHER = hasher;
        V0 = verifiers_[0];
        V1 = n > 1 ? verifiers_[1] : address(0);
        V2 = n > 2 ? verifiers_[2] : address(0);
        V3 = n > 3 ? verifiers_[3] : address(0);
        VERIFIER_COUNT = n;
        GOVERNANCE = governance;
        SPEND_VK = spendVk;
        TURNS = turns;
        WINDOW = window;
        FORCE_DELAY = forceDelay;
        TOKEN1 = tokens[0];
        TOKEN2 = tokens[1];
        TOKEN3 = tokens[2];
        TOKEN4 = tokens[3];
        bytes32 chain = sha256(abi.encodePacked(CHAIN_DOMAIN, block.chainid, address(this)));
        CHAIN = chain;
        // the block program's genesis state digest: the empty note tree, the nullifier tree holding its head record, the
        // recent roots with the empty root newest, the binding, the queue's start, and every asset's share pool empty
        state = sha256(
            abi.encodePacked(
                STATE_DOMAIN,
                emptyNoteRoot,
                uint64(0),
                new bytes(32 * NOTE_TREE_DEPTH),
                NF_GENESIS_ROOT,
                uint64(1),
                new bytes(32 * (RECENT - 1)),
                emptyNoteRoot,
                chain,
                uint64(0),
                bytes32(0),
                new bytes(16 * ASSETS)
            )
        );
        noteRoot = emptyNoteRoot;
        EMPTY_NOTE_ROOT = emptyNoteRoot;
        lastLanded = uint64(block.timestamp);
    }

    // ──────────────────── verifiers and governance ────────────────────

    /// @notice Verifier `i` of the fixed set.
    function verifierAt(uint256 i) public view returns (address) {
        if (i >= VERIFIER_COUNT) revert BadVerifierIndex();
        return i == 0 ? V0 : i == 1 ? V1 : i == 2 ? V2 : V3;
    }

    function _enabledCount() internal view returns (uint256 n) {
        for (uint256 i; i < VERIFIER_COUNT; ++i) {
            if (disabled & (1 << i) == 0) ++n;
        }
    }

    /// @notice Governance: schedule dropping verifier `i`, DROP_DELAY from now (cancelling any drop not yet made).
    function scheduleDrop(uint8 i) external onlyGovernance {
        if (i >= VERIFIER_COUNT || disabled & (1 << i) != 0) revert BadVerifierIndex();
        if (_enabledCount() < 2) revert BadVerifierSet();
        _cancelDrop();
        dropping = i + 1;
        dropAt = uint64(block.timestamp + DROP_DELAY);
        emit DropScheduled(i, dropAt);
    }

    /// @notice Governance: cancel a scheduled drop.
    function cancelDrop() external onlyGovernance {
        _cancelDrop();
    }

    function _cancelDrop() internal {
        uint8 d = dropping;
        if (d == 0) return;
        dropping = 0;
        dropAt = 0;
        emit DropCancelled(d - 1);
    }

    /// @notice Makes a scheduled drop once its time has come; anyone may call it. The first verifier drops only while the chain is
    ///         `stuck`, and one verifier always stays. A block landing cancels a scheduled drop of the first verifier (the chain is
    ///         not stuck), so dropping it always takes a fresh schedule while it is.
    function drop() external {
        uint8 d = dropping;
        if (d == 0 || block.timestamp < dropAt) revert TooSoon();
        if (block.timestamp > uint256(dropAt) + DROP_GRACE) revert DropExpired();
        uint8 i = d - 1;
        if (_enabledCount() < 2) revert BadVerifierSet();
        if (i == 0 && !stuck()) revert NotStuck();
        disabled |= uint8(1 << i);
        dropping = 0;
        dropAt = 0;
        emit VerifierDropped(i, verifierAt(i));
    }

    /// @notice Whether the first verifier, the hash-based leg, may be dropped: the chain is retired, no block has landed for a day
    ///         past `skipWait` (STUCK_AFTER on a first stall), and the oldest entry still in the queue has been overdue (FORCE_DELAY
    ///         old) for all of it, so a block that passes the entry over may always land first. So the
    ///         leg goes only when there was demand the chain left unserved, which an idle chain never shows (no landing alone is not
    ///         enough), and only from a chain that takes no deposits: a way out on the other legs for those already in, never a quiet
    ///         downgrade of a chain still taking them. Anyone with both legs' provers can serve the entry and keep the leg.
    function stuck() public view returns (bool) {
        if (successor == address(0) || queueDone >= queued) return false;
        uint256 wait = skipWait() + (STUCK_AFTER - SKIP_AFTER);
        return block.timestamp >= uint256(lastLanded) + wait && block.timestamp >= queuedAt(queueDone) + FORCE_DELAY + wait;
    }

    /// @notice Governance, once: name the successor and stop taking deposits. Blocks, exits and moves go on. Users move privately by
    ///         moving their notes to it (a spend whose exit is a move to the successor: the block shows only the move's item and the
    ///         successor's total in each asset, which the successor makes the notes from), or by exiting into its deposit boxes,
    ///         each of whose addresses fixes the deposit made there. The chain sends a move wherever its spend says: wallets name the
    ///         successor this records.
    function retire(address next) external onlyGovernance {
        if (successor != address(0)) revert Retired_();
        // a successor with code that is no dead end for credits (this contract or a token it holds) and no EIP-7702 delegation (an
        // account whose code its owner points elsewhere at will): the call ends deposits for good, so it is not made to a dead end
        if (next.code.length == 0 || _deadEnd(next) || _delegated(next)) revert BadAddress(0);
        successor = next;
        emit Retired(next);
    }

    /// @notice How long, by a block's time, the chain must have landed nothing and the first entry no block has reached have waited
    ///         overdue before a block may pass entries over (`land`): SKIP_AFTER, doubled for each block in a run that passed
    ///         entries over. A stall continues the run when its first entry fell overdue within EXODUS_AFTER of the last such
    ///         landing, so the run's waits are 7, 14 and 28 days and the fourth would be 56: EXODUS_AFTER of that stall comes first
    ///         and anyone may freeze the chain. An entry posted again after each pass keeps the run going; only a month in which
    ///         no entry fell overdue ends it.
    function skipWait() public view returns (uint256) {
        return SKIP_AFTER << _skipRun();
    }

    /// @dev The blocks that passed entries over in the run the queue's first entry continues (none once it fell overdue
    ///      EXODUS_AFTER or more after the last of them landed), at most MAX_SKIP_RUN.
    function _skipRun() internal view returns (uint256) {
        if (queueDone < queued && queuedAt(queueDone) + FORCE_DELAY < uint256(lastSkipped) + EXODUS_AFTER) return skipRun;
        return 0;
    }

    // ──────────────────── deposits ────────────────────

    /// @notice Deposits `amount` value units of `asset` for the spend that takes it in: the spend whose deposit record is
    ///         (asset, shareCount, body, amount): `body` names that one spend, which buys `shareCount` shares of the asset's pool at
    ///         the chain's rate. The asset's token is pulled from the caller (approved here), and all of it must arrive. `refund` gets it back if no block takes it in within RECLAIM_AFTER, so a deposit box or an exit
    ///         escrow can deposit for someone; it must be an address that can pass a reclaim on, not this contract or a token it
    ///         holds. The deposit is kept by its record and `refund`: one that copies another's record is its own deposit.
    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external nonReentrant {
        if (frozen) revert Frozen();
        if (successor != address(0)) revert Retired_();
        if (refund == address(0) || _deadEnd(refund)) revert BadAddress(0);
        bytes32 key = depositKey(asset, shareCount, amount, body, refund);
        if (pending[key].refund != address(0)) revert DepositPending();
        // a deposit buys its shares at today's rate (one stale when made could never be taken in)
        if (stale(asset, shareCount, amount)) revert BadValue();
        // what the chain answers for in the asset, its notes and pending deposits, stays within u64 value units (the block program's
        // counts): only a deposit raises it
        if (inChain(asset) + pendingIn[asset] + amount > type(uint64).max) revert OverCap();
        uint256 base = amount * UNIT;
        address token = tokenOf(asset);
        uint256 before = SafeTransferLib.balanceOf(token, address(this));
        SafeTransferLib.safeTransferFrom(token, msg.sender, address(this), base);
        if (SafeTransferLib.balanceOf(token, address(this)) - before != base) revert BadValue();
        pendingIn[asset] = pendingIn[asset] + amount;
        pending[key] = Pending(refund, uint40(block.timestamp), 0);
        emit Deposited(asset, shareCount, amount, body, refund, msg.sender);
    }

    /// @notice Sends a deposit no block has taken in within RECLAIM_AFTER back to its refund address, unless an entry its
    ///         depositor queued to take it in is still ahead of the chain. Anyone may call it. A deposit whose amount no longer
    ///         buys its shares at the chain's rate goes back at once (no block can take it in: no block lowers a rate), and so does
    ///         every pending deposit once the chain is frozen.
    function reclaim(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external nonReentrant {
        bytes32 key = keccak256(abi.encode(asset, shareCount, body, amount, refund));
        Pending memory p = pending[key];
        if (p.refund == address(0)) revert NotPending();
        // a deposit goes back once RECLAIM_AFTER has passed, or at once when no block could take it in: stale at today's rate, or
        // the chain frozen
        if (!frozen) {
            if (block.timestamp < uint256(p.madeAt) + RECLAIM_AFTER && !stale(asset, shareCount, amount)) revert TooSoon();
            if (p.forced > queueDone) revert DepositQueued();
        }
        delete pending[key];
        pendingIn[asset] -= amount;
        _pay(asset, refund, amount * UNIT);
        emit Reclaimed(asset, refund, amount);
    }

    /// @notice Whether `amount` units no longer buy `shareCount` shares of `asset` at the rate the last block left: a deposit on
    ///         those terms is refused when made and goes back at once when pending, and a deposit box on them can never complete.
    function stale(bytes32 asset, uint256 shareCount, uint256 amount) public view returns (bool) {
        Pool memory p = _pool(asset);
        uint256 v = _virtual(asset);
        return amount * (uint256(p.shares) + v) < shareCount * (uint256(p.pool) + v);
    }

    /// @notice Each asset's share pool as the last block left it (words 13 and 14), or the freeze fixed it: the value units behind
    ///         its notes and the shares they count, what a share of it is worth. Zero for anything but the four assets.
    function pools(bytes32 asset) external view returns (uint64 pool, uint64 shares) {
        Pool memory p = _pool(asset);
        return (p.pool, p.shares);
    }

    function _pool(bytes32 asset) internal view returns (Pool memory) {
        if (!_isAsset(asset)) return Pool(0, 0);
        uint256 a = uint256(asset) - 1;
        uint256 v = uint256(poolWords[a / 2]) >> (a % 2 == 0 ? 128 : 0);
        return Pool(uint64(v >> 64), uint64(v));
    }

    /// @notice A pending deposit's key: keccak256 of the record the block program publishes for it (asset ‖ shares ‖ body ‖ amount)
    ///         followed by its refund address (a word), checked to be one a spend could take in: an asset of the chain's, an amount
    ///         and a share count above zero within u64, and a body hash as the block program makes one.
    function depositKey(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) public pure returns (bytes32) {
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (amount == 0 || amount > type(uint64).max || shareCount == 0 || shareCount > type(uint64).max) revert BadValue();
        if (uint256(body) & BODY_TOP_BITS != 0) revert BadBody();
        return keccak256(abi.encode(asset, shareCount, body, amount, refund));
    }

    /// @dev Where nothing paid out could be passed on: this contract and the four tokens it holds. A credit to one stays with the
    ///      chain, and no deposit names one for its reclaim.
    function _deadEnd(address to) internal view returns (bool) {
        return to == address(this) || to == TOKEN1 || to == TOKEN2 || to == TOKEN3 || to == TOKEN4;
    }

    /// @dev Whether `a` is an EIP-7702 delegated account (code 0xef0100 ‖ address, 23 bytes), which its key can re-point at will.
    function _delegated(address a) internal view returns (bool) {
        bytes memory code = a.code;
        return code.length == 23 && code[0] == 0xef && code[1] == 0x01 && code[2] == 0x00;
    }

    /// @dev Whether `asset` is one of the chain's four.
    function _isAsset(bytes32 asset) internal pure returns (bool) {
        return asset != bytes32(0) && uint256(asset) <= ASSETS;
    }

    /// @notice The token `asset` moves in: TOKEN1 to TOKEN4.
    function tokenOf(bytes32 asset) public view returns (address) {
        if (asset == bytes32(uint256(1))) return TOKEN1;
        if (asset == bytes32(uint256(2))) return TOKEN2;
        if (asset == bytes32(uint256(3))) return TOKEN3;
        if (asset == bytes32(uint256(4))) return TOKEN4;
        revert BadAsset(asset);
    }

    /// @dev What `shares` cost at the pool counts of the last block landed (the block program's `Pool::cost`): their worth at the
    ///      rate, rounded up.
    function _cost(bytes32 asset, uint256 shares) internal view returns (uint256) {
        Pool memory p = _pool(asset);
        uint256 v = _virtual(asset);
        return (shares * (uint256(p.pool) + v) + uint256(p.shares) + v - 1) / (uint256(p.shares) + v);
    }

    /// @dev The units of pool and shares an asset's rate counts that no note holds (the block program's `VIRTUAL`): 1e5 in assets 1
    ///      and 4, 1e8 in assets 2 and 3.
    function _virtual(bytes32 asset) internal pure returns (uint256) {
        return asset == bytes32(uint256(1)) || asset == bytes32(uint256(4)) ? 1e5 : 1e8;
    }

    // ──────────────────── the forced-spend queue ────────────────────

    /// @notice Posts a spend to the queue every block takes in order. Its header is what the contract checks, ahead of the
    ///         opaque rest (the proof, memos, body and openings): anchor root ‖ asset ‖ flags (bit 0: it takes a deposit in,
    ///         bit 1: it exits) ‖ for a deposit, shares (8) ‖ amount (8) ‖ body. The block program takes a spend whose proof
    ///         verifies and whose header matches it, and passes over anything else; an entry it cannot read at all, a block may
    ///         pass over unread once the chain has been stuck on it for `skipWait` (`land`), so no entry holds the chain for good.
    ///         Only a deposit's refund address may queue the spend that takes it in: the deposit is found by its record and the
    ///         caller, as its refund address, so no other caller finds it. What is posted is public: a queued spend's
    ///         nullifiers, outputs, memos, values, deposit and exit are linked on Ethereum to one another and to the address that
    ///         posts it, where a spend handed to a leader is seen whole only by whoever proves its block. It escrows ETH
    ///         (at least `forceFeeNow()`), paid to whoever lands the block that takes it; this is the only way ETH enters the contract.
    function force(bytes calldata payload) external payable nonReentrant {
        if (frozen) revert Frozen();
        if (payload.length < FORCED_HEADER || payload.length < MIN_FORCED_LEN || payload.length > MAX_FORCED_LEN) revert BadPayload();
        bytes32 anchor = bytes32(payload[0:32]);
        if (anchor != bytes32(0) && !knownRoot[anchor]) revert UnknownAnchor(anchor);
        bytes32 asset = bytes32(payload[32:64]);
        uint8 flags = uint8(payload[64]);
        if (flags & ~uint8(3) != 0) revert BadPayload();
        if (flags & 2 != 0 && !_isAsset(asset)) revert BadAsset(asset);
        uint256 i = queued;
        if (flags & 1 != 0) {
            if (payload.length < FORCED_HEADER + FORCED_DEPOSIT) revert BadPayload();
            uint256 off = FORCED_HEADER;
            uint256 shareCount = uint64(bytes8(payload[off:off + 8]));
            uint256 amount = uint64(bytes8(payload[off + 8:off + 16]));
            bytes32 body = bytes32(payload[off + 16:off + 48]);
            Pending storage p = pending[keccak256(abi.encode(asset, shareCount, body, amount, msg.sender))];
            if (p.refund != msg.sender) revert NotDepositor();
            if (p.forced > queueDone) revert DepositQueued();
            p.forced = uint56(i + 1);
        }
        // the escrow: at least `forceFeeNow()`, whole value units (at most FEE_MASK of them), held for whoever lands the block that takes this entry
        if (msg.value < forceFeeNow() || msg.value % UNIT != 0 || msg.value / UNIT > FEE_MASK) revert BadValue();
        uint256 fee = msg.value / UNIT;
        if (fee != 0) forcedEscrow += uint64(fee);
        forcedAt[i] = block.timestamp | (fee << 40) | (_lag(i) << LAG_SHIFT) | (uint256(uint160(msg.sender)) << 96);
        queueHash[i + 1] = sha256(abi.encodePacked(QUEUE_DOMAIN, queueHash[i], sha256(payload)));
        queued = uint64(i + 1);
        emit Forced(i, msg.sender, payload);
    }

    /// @dev The lag of entry `i`, posted now: how long a server reading one entry every SERVICE_TIME would still need for the entries
    ///      ahead of it. It is the lesser of two bounds on that: what the previous entry's own lag leaves (so entries posted slower
    ///      than the service rate earn nothing, however slowly they were read) and the entries actually unread ahead of this one (so
    ///      a burst that has been read already earns nothing for who comes after it). At most MAX_LAG.
    function _lag(uint256 i) internal view returns (uint256 lag) {
        if (i == 0) return 0;
        uint256 p = forcedAt[i - 1];
        uint256 due = uint40(p) + ((p >> LAG_SHIFT) & LAG_MASK) + SERVICE_TIME;
        if (due <= block.timestamp) return 0;
        lag = due - block.timestamp;
        uint256 ahead = (i - queueDone) * SERVICE_TIME;
        if (lag > ahead) lag = ahead;
        if (lag > MAX_LAG) lag = MAX_LAG;
    }

    /// @notice The least ETH `force` escrows now (wei): FORCE_FEE_GAS at this block's base fee, at least FORCE_FEE and at most
    ///         FORCE_FEE_CAP, rounded up to a whole value unit. A wallet quotes it (and adds some for the base fee's next move: any
    ///         more is escrowed whole, and goes to whoever lands the block that takes the entry).
    function forceFeeNow() public view returns (uint256 fee) {
        unchecked {
            // no overflow: the product is taken only under the cap, and the sum under the cap plus a unit
            fee = block.basefee;
            fee = fee > FORCE_FEE_CAP / FORCE_FEE_GAS ? FORCE_FEE_CAP : (fee * FORCE_FEE_GAS + UNIT - 1) / UNIT * UNIT;
        }
        if (fee < FORCE_FEE) fee = FORCE_FEE;
    }

    /// @notice When queue entry `i` was posted.
    function queuedAt(uint256 i) public view returns (uint256) {
        return uint40(forcedAt[i]);
    }

    /// @notice The escrow queue entry `i` carries, in value units, until a block takes it or the freeze returns it.
    function forcedFee(uint256 i) public view returns (uint256) {
        return (forcedAt[i] >> 40) & FEE_MASK;
    }

    /// @notice Who posted queue entry `i`.
    function forcedBy(uint256 i) public view returns (address) {
        return address(uint160(forcedAt[i] >> 96));
    }

    /// @notice After the freeze, credits the escrow of an entry no block took to its poster (`withdrawEth` pays it). Anyone may call it.
    function refundForced(uint256 i) external nonReentrant {
        if (!frozen) revert NotFrozen();
        uint256 v = forcedAt[i];
        uint256 fee = (v >> 40) & FEE_MASK;
        if (i < queueDone || i >= queued || fee == 0) revert NotPending();
        forcedAt[i] = v & ~(FEE_MASK << 40);
        address to = address(uint160(v >> 96));
        forcedEscrow -= uint64(fee);
        ethOwed[to] += fee * UNIT;
        totalEthOwed += fee * UNIT;
        emit ForcedRefunded(i, to, fee * UNIT);
    }

    /// @notice No queued entry is owed before this time: a day after the last block that passed entries over landed. Until then
    ///         blocks need read none (`land`) and nothing is `backlogged`, so notes can exit or move even with another entry no block
    ///         can read already queued. The day is under the two a run's third pass-over has to spare before the freeze: do not lengthen it.
    function openUntil() public view returns (uint256) {
        return uint256(lastSkipped) + 1 days;
    }

    /// @notice Whether a queued entry has waited FORCE_DELAY + WINDOW, `openUntil` past: then anyone may land a block that reaches it.
    function backlogged() public view returns (bool) {
        return queueDone < queued && block.timestamp >= openUntil() && block.timestamp >= queuedAt(queueDone) + FORCE_DELAY + WINDOW;
    }

    // ──────────────────── landing ────────────────────

    /// @notice Lands a block: `publicValues` (PUBLIC_WORDS words), one proof per verifier of the set (`proofs[i]` for verifier i), and
    ///         the lists it publishes. The block's tips are among its exits, one to the address it names
    ///         beside its time (word 12) for each asset that paid any. Both are whoever proves the block's free choice, which the block
    ///         program never reads: the time must lie within TIME_WINDOW before the landing and be no earlier than the last block's,
    ///         and it judges which queued entries are overdue only up to OVERDUE_SLACK behind the clock; the tips may go to anyone but
    ///         this contract or a token it holds. Ahead of both, word 12 counts the queue entries the block passed over unread, the
    ///         first ones it reached: the block program steps the queue's hash over their payload hashes and never sees their bytes.
    ///         That is allowed only once the chain is stuck by the block's time (nothing landed for `skipWait` while the first of them
    ///         waited overdue for all of it) and only of entries overdue by then; an entry passed over loses its place in the queue
    ///         and nothing else (a spend may be posted again, and a deposit it would have taken in stays pending, its refund
    ///         address's to queue again or reclaim). A block proven against the state lands only if nothing it relies on has changed
    ///         meanwhile, so whoever proves one leaves margins: no deposit near RECLAIM_AFTER (anyone may reclaim it then), a time it
    ///         can land within, and no more than it can land before its turn ends. A block that is refused is proven again.
    function land(bytes calldata publicValues, bytes[] calldata proofs, Lists calldata lists) external nonReentrant {
        if (frozen) revert Frozen();
        // the leader of the turn lands until WINDOW passes with no block; in its turn, while a queued entry has waited FORCE_DELAY +
        // WINDOW (`backlogged`), anyone may land, and only a block that reaches past that entry
        bool backlog;
        if (block.timestamp < uint256(lastLanded) + WINDOW) {
            backlog = backlogged();
            if (!backlog) {
                address lead = TURNS.turn();
                if (lead != address(0) && msg.sender != lead) revert NotYourTurn();
            }
        }
        if (proofs.length != VERIFIER_COUNT) revert BadProof(proofs.length);
        // checked ahead of verification, so a block over the cap costs no proof check: the keys published (see MAX_SPENDS; the error's
        // name says spends, its unit is keys)
        uint256 nSpends = lists.nullifiers.length;
        if (nSpends > MAX_SPENDS) revert TooManySpends(nSpends);
        (bytes32[18] memory w, uint256 t, uint256 done, uint256 skip) = _admit(publicValues, backlog);
        // the proofs last: a block that cannot land on these grounds costs no verification
        for (uint256 i; i < VERIFIER_COUNT; ++i) {
            if (disabled & (1 << i) != 0) continue;
            if (!IBlockVerifier(verifierAt(i)).verify(publicValues, proofs[i])) revert BadProof(i);
        }

        _checkOutputs(lists.leaves, lists.memos, w[4]);
        if (_listHash(2, nSpends, abi.encodePacked(lists.nullifiers)) != w[5]) revert BadList(2);
        if (_listHash(3, lists.anchors.length, abi.encodePacked(lists.anchors)) != w[6]) revert BadList(3);
        for (uint256 i; i < lists.anchors.length; ++i) {
            if (!knownRoot[lists.anchors[i]]) revert UnknownAnchor(lists.anchors[i]);
        }

        // what the chain holds for each asset's notes, in value units: the pools the last block named, kept in memory as the lists
        // are applied and written back as the block's own words 13 and 14 once they match it
        uint256[4] memory inChain_;
        {
            uint256 p0 = uint256(poolWords[0]);
            uint256 p1 = uint256(poolWords[1]);
            inChain_ = [uint256(uint64(p0 >> 192)), uint64(p0 >> 64), uint64(p1 >> 192), uint64(p1 >> 64)];
        }
        bytes calldata deposits = lists.deposits;
        if (deposits.length % DEPOSIT_LEN != 0) revert BadList(4);
        uint256 nDeposits = deposits.length / DEPOSIT_LEN;
        if (_listHash(4, nDeposits, deposits) != w[7] || lists.refunds.length != nDeposits) revert BadList(4);
        // every payout the block makes, three words each (asset, receiver, base units), in the order they are paid: the exits, then
        // what each deposit paid above its shares' cost (sent back to its refund address), then the successors' totals; written as
        // the lists are applied, paid once the books are settled
        uint256 nExits = lists.exits.length / EXIT_LEN;
        uint256[] memory pay = new uint256[](3 * (nExits + nDeposits + lists.migrationTotals.length / MIGRATION_TOTAL_LEN));
        for (uint256 i; i < nDeposits; ++i) {
            bytes calldata d = deposits[DEPOSIT_LEN * i:DEPOSIT_LEN * (i + 1)];
            // the deposit kept for this record and the refund address the landing names for it
            bytes32 key = keccak256(abi.encodePacked(d, uint256(uint160(lists.refunds[i]))));
            if (pending[key].refund == address(0)) revert NoSuchDeposit(i);
            delete pending[key];
            bytes32 asset = bytes32(d[0:32]);
            uint256 amount = uint256(bytes32(d[96:128]));
            pendingIn[asset] -= amount;
            // the pool takes in what the deposit's shares are worth at the rate before the block, as the block program counts it
            // (`Pool::cost`: shares × (pool + VIRTUAL) / (shares count + VIRTUAL), rounded up); what the depositor paid above it is
            // theirs again, sent to the deposit's refund address like an exit's payout. A deposit pays at least its cost (the block
            // program checks `covers`); a block that took one in for less than it costs would not match the pool its words state.
            uint256 taken = _cost(asset, uint256(bytes32(d[32:64])));
            if (taken > amount) revert Insolvent();
            if (taken < amount) _stash(pay, nExits + i, asset, uint160(lists.refunds[i]), (amount - taken) * UNIT);
            inChain_[uint256(asset) - 1] += taken;
        }

        bytes calldata exits = lists.exits;
        if (exits.length % EXIT_LEN != 0) revert BadList(5);
        if (_listHash(5, nExits, exits) != w[8]) revert BadList(5);
        for (uint256 i; i < nExits; ++i) {
            bytes32 asset = bytes32(exits[EXIT_LEN * i:EXIT_LEN * i + 32]);
            if (!_isAsset(asset)) revert BadAsset(asset);
            uint256 out = uint256(bytes32(exits[EXIT_LEN * i + 32:EXIT_LEN * i + 64]));
            uint256 to = uint256(bytes32(exits[EXIT_LEN * i + 64:EXIT_LEN * (i + 1)]));
            if (to >> 160 != 0 || to == 0) revert BadAddress(i);
            uint256 a = uint256(asset) - 1;
            if (out > inChain_[a]) revert Insolvent();
            inChain_[a] -= out;
            _stash(pay, i, asset, to, out * UNIT);
        }
        _migrate(lists.migrations, lists.migrationTotals, w[15], w[16], height + 1, inChain_, pay, nExits + nDeposits);

        // words 13 and 14: each asset's pool and shares, two assets a word in asset order (u64 each). The program's pool of an
        // asset (the value behind its notes, by its count) is what this contract holds for them, by its own
        for (uint256 a; a < ASSETS; ++a) {
            uint256 v = uint256(w[13 + a / 2]) >> (a % 2 == 0 ? 128 : 0);
            if (uint64(v >> 64) != inChain_[a]) revert Insolvent();
        }
        poolWords[0] = w[13];
        poolWords[1] = w[14];
        // a block landed: the chain is not stuck, so a scheduled drop of the first verifier lapses
        if (dropping == 1) _cancelDrop();

        state = w[1];
        noteRoot = w[3];
        knownRoot[w[3]] = true;
        uint64 h = height + 1;
        if (skip != 0) {
            uint256 run = _skipRun() + 1;
            skipRun = uint8(run < MAX_SKIP_RUN ? run : MAX_SKIP_RUN);
            if (run == 1) runFrom = queued;
            lastSkipped = uint64(block.timestamp);
            emit Skipped(h, queueDone, skip);
        }
        // the escrow of the entries this block took (not of those it passed over, which stays in the chain)
        uint256 escrow;
        for (uint256 i = queueDone + skip; i < done; ++i) {
            escrow += forcedFee(i);
        }
        queueDone = uint64(done);
        height = h;
        lastLanded = uint64(block.timestamp);
        lastTime = uint64(t);
        emit Landed(h, w[1], w[3], msg.sender, sha256(publicValues));
        emit Published(h, publicValues, lists);
        // payouts last, with every book settled: each is paid as the block lands (a transfer the token refuses is credited instead,
        // and pulled with `withdraw`)
        for (uint256 k; k < pay.length; k += 3) {
            bytes32 asset;
            address to;
            uint256 amount;
            assembly ("memory-safe") {
                let at := add(add(pay, 32), mul(k, 32))
                asset := mload(at)
                to := mload(add(at, 32))
                amount := mload(add(at, 64))
            }
            _payOrCredit(asset, to, amount);
        }
        // the escrow of the entries this block took, to whom its tips go (or to the lander when it names no one): ETH, pushed with at
        // most PUSH_GAS and credited (`ethOwed`) if it cannot be. It is no asset's balance, so no token's books are touched.
        if (escrow != 0) _payEscrow(h, escrow, address(uint160(uint256(w[12]) >> 64)));
    }

    /// @dev Pays the escrow of the entries a block took (`escrow` value units) to `payee` (the lander if zero): pushed with at most
    ///      PUSH_GAS, credited to `ethOwed` where that fails or `payee` is a dead end.
    function _payEscrow(uint64 h, uint256 escrow, address payee) private {
        forcedEscrow -= uint64(escrow);
        if (payee == address(0)) payee = msg.sender;
        uint256 amount = escrow * UNIT;
        emit ForcedPaid(h, payee, amount);
        if (!_deadEnd(payee) && SafeTransferLib.trySafeTransferETH(payee, amount, PUSH_GAS)) return;
        ethOwed[payee] += amount;
        totalEthOwed += amount;
    }

    /// @notice Pays `to` the ETH credited to it (`ethOwed`: escrow a landing could not push, or a refund after a freeze). Anyone may
    ///         call it. Not to this contract or a token it holds, which could never pass it on.
    function withdrawEth(address to) external nonReentrant {
        if (_deadEnd(to)) revert BadAddress(0);
        uint256 amount = ethOwed[to];
        ethOwed[to] = 0;
        totalEthOwed -= amount;
        if (amount != 0) SafeTransferLib.forceSafeTransferETH(to, amount);
        emit EthWithdrawn(to, amount);
    }

    /// @dev Writes payout `k` of `pay` (asset, receiver, base units): `land` pays them all once its books are settled. `k` is within
    ///      the list `land` sized for the block's lists.
    function _stash(uint256[] memory pay, uint256 k, bytes32 asset, uint256 to, uint256 amount) private pure {
        assembly ("memory-safe") {
            let at := add(add(pay, 32), mul(k, 96))
            mstore(at, asset)
            mstore(add(at, 32), to)
            mstore(add(at, 64), amount)
        }
    }

    /// @dev Pays `amount` base units of `asset` to `to` now; what cannot be paid (a dead end, a transfer the token refuses) is
    ///      credited, as an exit always was. No receiver code runs: every asset is an ERC-20.
    function _payOrCredit(bytes32 asset, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!_deadEnd(to)) {
            if (_tryTransfer(tokenOf(asset), to, amount)) {
                emit Withdrawn(asset, to, amount);
                return;
            }
        }
        owed[asset][to] += amount;
        totalOwed[asset] += amount;
    }

    /// @dev Everything `land` checks about a block's words before any proof is checked, so a block that cannot land costs no
    ///      verification: the words' shape, that they build on the chain's head, their time, relation, queue, skip and caps.
    function _admit(bytes calldata publicValues, bool backlog) internal view returns (bytes32[18] memory w, uint256 t, uint256 done, uint256 skip) {
        if (publicValues.length != 32 * PUBLIC_WORDS) revert BadPublicValues();
        w = abi.decode(publicValues, (bytes32[18]));
        if (w[0] != state || w[2] != noteRoot) revert NotOnTop();
        // word 12: how many queue entries the block passed over unread (4 bytes), who the tips are paid to, the block's time
        uint256 w12 = uint256(w[12]);
        t = uint64(w12);
        if (block.timestamp < t || block.timestamp > t + TIME_WINDOW || t < lastTime) revert BadTime();
        address feeTo = address(uint160(w12 >> 64));
        if (feeTo != address(0) && _deadEnd(feeTo)) revert BadFeeTo();
        if (w[9] != SPEND_VK) revert WrongRelation();
        done = uint256(w[10]);
        if (done < queueDone || done > queued || w[11] != queueHash[done]) revert BadQueue();
        // the entries passed over are the first the block reached, and only once the chain is stuck, by the block's time (so by the
        // clock too): nothing landed for `skipWait`, the first entry no block had reached waited overdue for all of it, and the last
        // one passed over is overdue (so every one is)
        skip = w12 >> 224;
        if (skip != 0) {
            uint256 wait = skipWait();
            if (
                skip > done - queueDone || t < uint256(lastLanded) + wait || t < queuedAt(queueDone) + FORCE_DELAY + wait
                    || t < queuedAt(queueDone + skip - 1) + FORCE_DELAY
            ) revert BadSkip();
        }
        // the block took its deposits in under no caps
        if (w[17] != NO_CAPS) revert WrongCaps();
        // an entry is overdue once it has waited FORCE_DELAY by the block's own time (so one posted while a block is proven does not
        // make it late) or FORCE_DELAY + OVERDUE_SLACK by the clock (so naming an old time leaves none older than that unreached);
        // a block reaches every overdue entry or reads MAX_FORCED of them, those it passed over aside; none is owed before `openUntil`
        uint256 judged = block.timestamp > t + OVERDUE_SLACK ? block.timestamp - OVERDUE_SLACK : t;
        if (
            block.timestamp >= openUntil() && done < queued && judged >= queuedAt(done) + FORCE_DELAY
                && done - queueDone - skip < MAX_FORCED
        ) revert QueueOverdue();
        if (backlog && done == queueDone) revert QueueOverdue();
    }

    /// @dev A block's moves (words 15 and 16): the lists checked against the words, the hash of the moves kept for successors, and
    ///      each successor's total in each asset recorded for the block and set down as a payout to it (payout `base` + i of `pay`, which
    ///      `land` makes as it does an exit). A total to this contract or a token it holds stays with the chain, as an exit's would,
    ///      which only the movers who named it chose.
    function _migrate(
        bytes calldata moves,
        bytes calldata totals,
        bytes32 movesHash,
        bytes32 totalsHash,
        uint256 h,
        uint256[4] memory held,
        uint256[] memory pay,
        uint256 base
    ) internal {
        if (moves.length % MIGRATION_LEN != 0 || _listHash(6, moves.length / MIGRATION_LEN, moves) != movesHash) revert BadList(6);
        if (totals.length % MIGRATION_TOTAL_LEN != 0) revert BadList(7);
        uint256 n = totals.length / MIGRATION_TOTAL_LEN;
        if (_listHash(7, n, totals) != totalsHash) revert BadList(7);
        if (moves.length != 0) migrationsOf[h] = movesHash;
        for (uint256 i; i < n; ++i) {
            uint256 to = uint256(bytes32(totals[MIGRATION_TOTAL_LEN * i:MIGRATION_TOTAL_LEN * i + 32]));
            bytes32 asset = bytes32(totals[MIGRATION_TOTAL_LEN * i + 32:MIGRATION_TOTAL_LEN * i + 64]);
            uint256 out = uint256(bytes32(totals[MIGRATION_TOTAL_LEN * i + 64:MIGRATION_TOTAL_LEN * (i + 1)]));
            if (to >> 160 != 0 || to == 0) revert BadAddress(i);
            if (!_isAsset(asset)) revert BadAsset(asset);
            if (out > held[uint256(asset) - 1]) revert Insolvent();
            held[uint256(asset) - 1] -= out;
            migrated[h][address(uint160(to))][asset] += out;
            emit Migrated(h, address(uint160(to)), asset, out);
            _stash(pay, base + i, asset, to, out * UNIT);
        }
    }

    /// @notice Pays `to` what exits have credited it in `asset`. Anyone may call it. Not to this contract or a token it holds,
    ///         which could never pass it on: what an exit credits them stays with the chain.
    function withdraw(bytes32 asset, address to) external nonReentrant {
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (_deadEnd(to)) revert BadAddress(0);
        uint256 amount = owed[asset][to];
        owed[asset][to] = 0;
        totalOwed[asset] -= amount;
        _pay(asset, to, amount);
        emit Withdrawn(asset, to, amount);
    }

    /// @dev A token transfer that reports failure instead of reverting: true only when it succeeded and answered true or nothing.
    function _tryTransfer(address token, address to, uint256 amount) internal returns (bool ok) {
        assembly ("memory-safe") {
            let m := mload(0x40)
            mstore(m, 0xa9059cbb00000000000000000000000000000000000000000000000000000000)
            mstore(add(m, 4), and(to, 0xffffffffffffffffffffffffffffffffffffffff))
            mstore(add(m, 36), amount)
            ok := call(gas(), token, 0, m, 68, 0, 32)
            let size := returndatasize()
            // an answer of nothing counts only from an account that has code, which a call to an empty one also gives
            ok := and(ok, or(and(iszero(size), gt(extcodesize(token), 0)), and(eq(size, 32), eq(mload(0), 1))))
        }
    }

    function _pay(bytes32 asset, address to, uint256 amount) internal {
        if (amount == 0) return;
        SafeTransferLib.safeTransfer(tokenOf(asset), to, amount);
    }

    // ──────────────────── exodus ────────────────────

    /// @notice Freezes the chain for its exodus, once and for good; anyone may call it once the oldest entry still queued has been
    ///         overdue (FORCE_DELAY old) for EXODUS_AFTER, and one of: it has waited its lag besides (the time the entries it was posted
    ///         behind take at one every SERVICE_TIME, at most MAX_LAG, `_lag`), so the queue is being served slower than that; or
    ///         nothing has landed for STUCK_AFTER (a day past the first pass-over's wait, so a pass-over comes first); or a pass-over
    ///         run is on (`skipWait`). So a flood of entries does not freeze a chain whose provers read 192 a day until it outlasts
    ///         EXODUS_AFTER + MAX_LAG, a prover who reads slowly or holds an entry out is bounded by what it posts ahead of that entry
    ///         at that rate and by MAX_LAG, and a chain nobody serves freezes as early as ever. An idle chain never freezes.
    ///         `s` is the last state's bytes (the block program's `State::to_bytes`),
    ///         checked against `state`; the freeze keeps its note root and count, its nullifier tree's root and record count, and each
    ///         asset's pool and shares, and sets aside for each asset's notes its pool's worth, or what the chain holds of the asset
    ///         beyond its pending deposits and credits where that is less. From then on no block lands and nothing is deposited or
    ///         queued; pending deposits go back at once (`reclaim`), credits are withdrawn as ever, and each note leaves on its own
    ///         (`commit`, `bind`, `exit`).

    ///         It is judged on the deadline of queue entry `i`, so an entry posted behind older entries that carry a longer lag opens
    ///         the freeze at its own deadline. An `i` already reached, so 0 always, reads as the oldest unreached entry.
    function freeze(bytes calldata s, uint256 i) external nonReentrant {
        if (frozen) revert Frozen();
        if (!_exodusDue(i)) revert NotStuck();
        if (s.length != STATE_LEN || sha256(abi.encodePacked(STATE_DOMAIN, s)) != state) revert BadState();
        frozen = true;
        noteRoot = bytes32(s[0:32]);
        exodusNotes = uint64(bytes8(s[32:40]));
        exodusNfRoot = bytes32(s[STATE_NF:STATE_NF + 32]);
        exodusNfSize = uint64(bytes8(s[STATE_NF + 32:STATE_NF + 40]));
        for (uint256 a; a < ASSETS; ++a) {
            bytes32 asset = bytes32(a + 1);
            uint64 pool = uint64(bytes8(s[STATE_POOLS + 16 * a:STATE_POOLS + 16 * a + 8]));
            // the asset's exits are bounded by the lesser of the state's pool and the chain's own count for it
            uint256 counted = _pool(asset).pool;
            if (pool > counted) exodusTaken[asset] = pool - counted;
            uint256 balance = _heldOf(tokenOf(asset));
            uint256 kept = pendingIn[asset] * UNIT + totalOwed[asset];
            uint256 held = balance > kept ? balance - kept : 0;
            uint256 worth = uint256(pool) * UNIT;
            exodusHeld[asset] = held < worth ? held : worth;
        }
        // the state's pools, pool ‖ shares (u64 each) per asset in asset order, are words 13 and 14 as a block names them
        poolWords[0] = bytes32(s[STATE_POOLS:STATE_POOLS + 32]);
        poolWords[1] = bytes32(s[STATE_POOLS + 32:STATE_POOLS + 64]);
        emit ExodusBegun(height, noteRoot, exodusNfRoot);
    }

    /// @dev Whether `freeze` is allowed now on entry `i`, or on the oldest unreached entry if `i` is before it. Never earlier than
    ///      FORCE_DELAY + EXODUS_AFTER after that entry was posted. The pass-over clause is only for entries posted after the run
    ///      began and within it, and only once every entry queued before the run is reached: what was queued already keeps its lag,
    ///      whichever entry is named.
    function _exodusDue(uint256 i) internal view returns (bool) {
        if (i < queueDone) i = queueDone;
        if (i >= queued) return false;
        uint256 v = forcedAt[i];
        uint256 late = uint40(v) + FORCE_DELAY;
        if (block.timestamp < late + EXODUS_AFTER) return false;
        return block.timestamp >= late + EXODUS_AFTER + ((v >> LAG_SHIFT) & LAG_MASK)
            || block.timestamp >= uint256(lastLanded) + STUCK_AFTER
            || (skipRun != 0 && queueDone >= runFrom && late < uint256(lastSkipped) + EXODUS_AFTER);
    }

    /// @dev `token`'s balance of this contract for the freeze, which fixes each asset's payout for good: a call that fails or answers
    ///      with less than a word reverts the freeze (to be sent again), never reads as a zero balance.
    function _heldOf(address token) internal view returns (uint256) {
        (bool ok, bytes memory r) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        if (!ok || r.length < 32) revert BalanceUnread(token);
        return abi.decode(r, (uint256));
    }

    /// @notice Commits to binding an owner's notes to an address: `commitment` is keccak256(abi.encode(block.chainid, address(this),
    ///         bindKey, nullifierKey, to)), the chain id, the chain's address, the owner's bind key and nullifier key and the address,
    ///         each a 32-byte word (the chain id keeps a copy of a deployment at one address on another chain from taking the place of
    ///         the owner's commitment there).
    ///         Anyone may commit at any time, before the freeze or after it; only the first time a commitment is made counts. It
    ///         reveals nothing.
    function commit(bytes32 commitment) external {
        if (commits[commitment] == 0) commits[commitment] = block.timestamp;
        emit Committed(commitment);
    }

    /// @notice After the freeze, binds the notes of the owner key `bindKey` and `nullifierKey` give (`ownerOf`:
    ///         compress(compress(bindKey, [4, 0, …]), nullifierKey)) to `to`: anyone may reveal a commitment made at least REVEAL_DELAY
    ///         before. The two keys spend nothing (a spend proves knowledge of the spend key the nullifier key hashes); they name the
    ///         owner's nullifiers, which every exit must, and so link its spends in this contract once revealed.
    ///         It binds an owner bound to nothing, or replaces a
    ///         binding made from a later commitment, at any time: the earliest commitment revealed holds the binding. One who copies
    ///         the keys off a reveal commits only after seeing it, so the owner's commitment, made before it revealed the keys
    ///         anywhere, is the earlier: the copier cannot bind over the owner, and a binding the copier made first is the owner's to
    ///         take back whenever it binds. What paid to the copier's binding before then stays paid, and only a note whose opening
    ///         the copier knows (one it sent) can have paid. `to` must be an address that can pass a payout on: not zero, this
    ///         contract or a token it holds.
    function bind(bytes32 bindKey, bytes32 nullifierKey, address to) external {
        if (!frozen) revert NotFrozen();
        if (to == address(0) || _deadEnd(to)) revert BadAddress(0);
        uint256 t = commits[keccak256(abi.encode(block.chainid, address(this), bindKey, nullifierKey, to))];
        if (t == 0 || block.timestamp < t + REVEAL_DELAY) revert TooSoon();
        bytes32 owner = HASHER.ownerOf(bindKey, nullifierKey);
        Binding memory b = bindings[owner];
        if (b.to != address(0) && t >= b.committedAt) revert AlreadyBound();
        bindings[owner] = Binding(to, uint40(t), uint40(block.timestamp));
        nullifierKeyOf[owner] = nullifierKey;
        emit Bound(owner, to, t);
    }

    /// @notice After the freeze, pays out unspent notes of `owner` to the address it is bound to, once the binding is BIND_SETTLE
    ///         old; anyone may send it, with one note or many. Each note must be in the frozen note tree at its position under the
    ///         opening given, and its nullifier, `nullifier(nullifierKey, position)`, neither in the frozen nullifier tree nor exited. A
    ///         note pays its shares at the frozen pool's rate, value × (pool + VIRTUAL) / (shares + VIRTUAL) value units rounded
    ///         down, with no fee, scaled by the share of the pool's worth the freeze set aside (all of it unless the chain held
    ///         less), credited to `owed` for `withdraw`.
    function exit(bytes32 owner, ExodusNote[] calldata notes) external {
        if (!frozen) revert NotFrozen();
        Binding memory b = bindings[owner];
        address to = b.to;
        if (to == address(0) || block.timestamp < uint256(b.boundAt) + BIND_SETTLE) revert NotBound();
        if (notes.length == 0) revert BadValue();
        bytes32 nk = nullifierKeyOf[owner];
        // a note exited already paid this same binding, whoever sent its exit: it is passed over, so one sent ahead of a batch does
        // not undo the rest of it, and only a call that pays nothing at all is refused
        uint256 paid;
        for (uint256 i; i < notes.length; ++i) {
            if (_exit(owner, nk, to, notes[i])) ++paid;
        }
        if (paid == 0) revert AlreadyExited();
    }

    /// @dev One note's exit; false when its nullifier has exited already.
    function _exit(bytes32 owner, bytes32 nk, address to, ExodusNote calldata n) internal returns (bool) {
        bytes32 asset = n.asset;
        if (!_isAsset(asset)) revert BadAsset(asset);
        if (n.value == 0) revert BadValue();
        if (n.position >= exodusNotes) revert BadNote();
        bytes32 nf = HASHER.nullifier(nk, n.position);
        if (exited[nf]) return false;
        if (HASHER.noteRoot(HASHER.leaf(owner, n.rho, uint256(asset), n.value), n.position, n.siblings) != noteRoot) revert BadNote();
        // the record just below the nullifier is in the frozen tree and points past it: the nullifier never entered
        if (
            n.lowIndex >= exodusNfSize || n.lowValue >= nf || (n.lowNext != 0 && nf >= n.lowNext)
                || HASHER.nfRoot(n.lowValue, n.lowNext, n.lowIndex, n.lowPath) != exodusNfRoot
        ) revert BadWitness();
        exited[nf] = true;
        Pool memory p = _pool(asset);
        uint256 v = _virtual(asset);
        uint256 units = n.value * (uint256(p.pool) + v) / (uint256(p.shares) + v);
        // what every exit takes is counted out of what the chain holds for the asset's notes, so the exits of an asset never pay more
        // than its pool's worth, nor touch a pending deposit or a credit
        if (units > uint256(p.pool) - exodusTaken[asset]) revert Insolvent();
        exodusTaken[asset] += units;
        uint256 amount = p.pool == 0 ? 0 : units * exodusHeld[asset] / p.pool;
        owed[asset][to] += amount;
        totalOwed[asset] += amount;
        emit Exited(owner, nf, asset, units, amount);
        return true;
    }

    /// @dev The outputs list hash, `_listHash(1, n, leaf ‖ memo hash for each output)`, built in one buffer past the free memory
    ///      pointer: each memo is hashed from one reused area (MEMO_DOMAIN ‖ memo) through the SHA-256 precompile, so memory does not
    ///      grow with the number of memos.
    function _checkOutputs(bytes calldata leaves, bytes calldata memos, bytes32 want) internal view {
        if (leaves.length % 32 != 0) revert BadList(1);
        uint256 n = leaves.length / 32;
        if (memos.length != n * MEMO_LEN) revert BadList(1);
        bytes32 listDomain = "tacit-v2-list";
        bytes32 memoDomain = "tacit-v2-memo";
        uint256 memoLen = MEMO_LEN;
        bool ok;
        bytes32 got;
        assembly ("memory-safe") {
            // LIST_DOMAIN (13) ‖ tag 1 ‖ count (u64 BE) ‖ items, then the memo area after the items
            let list := mload(0x40)
            mstore(list, listDomain)
            mstore8(add(list, 13), 1)
            mstore(add(list, 14), shl(192, n))
            let items := add(list, 22)
            let memo := add(items, mul(64, n))
            mstore(memo, memoDomain)
            ok := 1
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let item := add(items, mul(64, i))
                calldatacopy(add(memo, 13), add(memos.offset, mul(memoLen, i)), memoLen)
                ok := and(ok, staticcall(gas(), 2, memo, add(13, memoLen), add(item, 32), 32))
                mstore(item, calldataload(add(leaves.offset, mul(32, i))))
            }
            ok := and(ok, staticcall(gas(), 2, list, add(22, mul(64, n)), 0x00, 32))
            got := mload(0x00)
        }
        if (!ok || got != want) revert BadList(1);
    }

    /// @dev SHA-256(LIST_DOMAIN ‖ tag ‖ count (u64 BE) ‖ items), the block program's `list_hash`.
    function _listHash(uint8 tag, uint256 count, bytes memory items) internal pure returns (bytes32) {
        return sha256(abi.encodePacked(LIST_DOMAIN, tag, uint64(count), items));
    }
}
