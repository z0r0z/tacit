// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ITurns} from "./TacitBlocksV2.sol";

interface IERC20Seats {
    function balanceOf(address who) external view returns (uint256);
}

/// The chain whose `switchTac` replaces TAC (TacitBlocksV2): the token a seat is staked in from the switch on.
interface IChainTac {
    function tacToken() external view returns (address);
}

/// @title TacitSeatsV2
/// @notice Whose turn it is to land the next TacitBlocksV2 block. A seat is SEAT of TAC locked here, and a holder may take as many
///         seats as it locks TAC for. Time runs in slots of SLOT_BLOCKS Ethereum blocks and epochs of EPOCH_SLOTS slots. Each slot one
///         seat leads, drawn by the slot's number and the epoch's seed: the beacon chain's randomness (`block.prevrandao`) in the first
///         of the epoch's blocks 1 to SEED_BLOCKS in which anyone calls `turn`. A seat taken or left counts from the next epoch, so an
///         epoch's seats are fixed before its seed exists and no holder can choose its turns; over time each seat leads its share.
///
///         HOUSE, the protocol's leader, holds HOUSE_SEATS standing seats in every draw. With no TAC seats it leads every slot, so one
///         outside seat leads 1 in HOUSE_SEATS + 1 slots, never all of them. It also leads any epoch whose seed nobody kept, so a
///         missed seed never leaves an epoch without a leader. HOUSE may retire its standing seats for good (`retire`); from then on
///         those cases have no leader, and anyone may land.
///
///         HOUSE is an address, `house`, that can change hands and nothing else about it can: the standing seats, their number
///         (HOUSE_SEATS), the slot and the epoch are fixed for good, and a retirement stays. The house proposes the address to take over
///         (`proposeHouse`), which becomes house only when it calls `acceptHouse` itself, so a handover can never land on an address that
///         cannot act. Until then the house may withdraw the proposal (`cancelHouseProposal`) or replace it with another. The new house
///         leads at once, past blocks included (no history is kept), and says where it takes spends with `announce`.
///
///         A seat is staked in the chain's TAC: `CHAIN.tacToken()`, which is TAC until the chain's governance switches it for a new
///         one (`switchTac`, once). A seat joined before the switch stays staked in the TAC it locked and is left and claimed in that TAC;
///         a seat joined after it locks the new one, so a TAC the switch retired (which a break of the proof system could mint without
///         limit) takes no seat that joins afterwards. Seats already in the draw stay in it until their holders leave.
///
///         No owner: no one can take a seat away, change the terms or move a stake. A seat is left only by its holder, whose TAC comes
///         back EXIT_DELAY later. A turn only says who lands next: TacitBlocksV2 lets anyone land once its window passes with no block
///         or a forced spend is overdue, so a leader can delay blocks but never stop them. `turn` never reverts.
contract TacitSeatsV2 is ITurns {
    IERC20Seats public immutable TAC;
    /// @notice The chain whose TAC a seat joined from now is staked in (`stakeToken`); zero for TAC alone.
    address public immutable CHAIN;
    /// @notice The TAC one seat locks.
    uint256 public immutable SEAT;
    /// @notice How many Ethereum blocks each turn lasts.
    uint256 public immutable SLOT_BLOCKS;
    /// @notice How many standing seats HOUSE holds in the draw (no TAC locked for them).
    uint256 public immutable HOUSE_SEATS;
    /// @notice The protocol's own leader: it holds HOUSE_SEATS standing seats in every draw until it retires them, and leads any
    ///         epoch whose seed nobody kept. It changes hands only by its own proposal, accepted by the address it names (`proposeHouse`,
    ///         `acceptHouse`). Packed with `houseGoneFrom`, so a draw reads both in one storage slot.
    address public house;
    /// @notice The epoch from which HOUSE's standing seats are out of the draw (0 while they are in).
    uint64 public houseGoneFrom;
    /// @notice The address `house` has proposed to take over (zero: none); it becomes house when it calls `acceptHouse`.
    address public proposedHouse;
    /// @notice Slots per epoch.
    uint256 public constant EPOCH_SLOTS = 16;
    /// @notice How long after leaving a seat its TAC may be claimed.
    uint256 public constant EXIT_DELAY = 7 days;
    /// @notice The bounds of SLOT_BLOCKS.
    uint256 public constant MIN_SLOT_BLOCKS = 5;
    uint256 public constant MAX_SLOT_BLOCKS = 300;
    /// @notice How many blocks from an epoch's start its seed can be kept in.
    uint256 public constant SEED_BLOCKS = 4;

    /// A seat's holder in the draw, and the holder that takes its place from epoch `nextFrom` on (none while it is 0). Every change counts
    /// from the epoch after the one it is made in, so two holders are all a seat ever needs.
    struct Seat {
        address holder;
        address next;
        uint64 nextFrom;
    }
    mapping(uint256 => Seat) internal seat;
    /// How many seats the draw has, and how many from epoch `countNextFrom` on.
    uint64 internal count;
    uint64 internal countNext;
    uint64 internal countNextFrom;
    /// @notice The seeds kept, by epoch.
    mapping(uint256 => bytes32) public seedOf;
    /// @notice How many seats each holder has from the next epoch on.
    mapping(address => uint256) public seatsOf;
    /// @notice How many of a holder's seats are staked in TAC (joined before the chain's switch): the rest are in the switched TAC.
    mapping(address => uint256) public tacSeatsOf;
    struct Leaving {
        uint192 amount;
        uint64 until;
    }
    /// @notice TAC of seats left and not yet claimed, and when it may be (the latest seat left sets it).
    mapping(address => Leaving) public leaving;
    /// @notice The same for seats staked in the switched TAC (joined after the switch).
    mapping(address => Leaving) public leavingSwitched;

    /// @notice `who` took `seat`, which is in the draw from `epoch` on.
    event Joined(address indexed who, uint256 seat, uint256 epoch);
    /// @notice `who` left `seat` (from `epoch` on); the last seat, held by `moved`, takes its place (`moved` is zero when the last seat
    ///         was the one left).
    event Left(address indexed who, uint256 seat, address moved, uint256 epoch, uint256 until);
    event Claimed(address indexed who, uint256 amount);
    /// @notice HOUSE retired its standing seats, out of the draw from `epoch` on.
    event HouseRetired(uint256 epoch);
    /// @notice `house` proposed `next` to take over (`next` zero: the proposal was withdrawn).
    event HouseProposed(address indexed house, address indexed next);
    /// @notice `to` accepted and is house from now on, in place of `from`.
    event HouseChanged(address indexed from, address indexed to);
    /// @notice Where `who`, a seat holder, takes spends for the blocks it lands: what it says, for wallets to find it (a wallet uses only
    ///         the latest one of a holder of a seat in the current epoch).
    event Endpoint(address indexed who, string url);

    error BadTerms();
    error NotYours();
    error TooSoon();
    error Nothing();
    error TransferFailed();

    constructor(IERC20Seats tac, uint256 seatStake, uint256 slotBlocks, address house_, uint256 houseSeats, address chain) {
        if (address(tac).code.length == 0 || seatStake == 0 || seatStake > type(uint192).max / 2 ** 32) revert BadTerms();
        if (slotBlocks < MIN_SLOT_BLOCKS || slotBlocks > MAX_SLOT_BLOCKS) revert BadTerms();
        TAC = tac;
        CHAIN = chain;
        SEAT = seatStake;
        SLOT_BLOCKS = slotBlocks;
        if (house_ == address(0) || houseSeats == 0 || houseSeats > 1024) revert BadTerms();
        house = house_;
        HOUSE_SEATS = houseSeats;
    }

    /// @notice The token a seat joined now locks: the chain's TAC (`CHAIN.tacToken()`), or TAC when there is no chain (yet).
    function stakeToken() public view returns (address t) {
        t = address(TAC);
        if (CHAIN.code.length == 0) return t;
        (bool ok, bytes memory r) = CHAIN.staticcall(abi.encodeWithSelector(IChainTac.tacToken.selector));
        if (!ok || r.length < 32) revert TransferFailed();
        t = abi.decode(r, (address));
    }

    /// @notice Locks SEAT of the stake token (approved to this contract) for one more seat, in the draw from the next epoch on.
    function join() external returns (uint256 i) {
        address token = stakeToken();
        uint256 before = IERC20Seats(token).balanceOf(address(this));
        _call(token, abi.encodeWithSelector(0x23b872dd, msg.sender, address(this), SEAT));
        if (IERC20Seats(token).balanceOf(address(this)) - before != SEAT) revert TransferFailed();
        if (token == address(TAC)) tacSeatsOf[msg.sender] += 1;
        uint256 next = epoch() + 1;
        i = _countAt(next);
        _setSeat(i, msg.sender);
        _setCount(i + 1);
        seatsOf[msg.sender] += 1;
        emit Joined(msg.sender, i, next);
    }

    /// @notice Gives up seat `i` (as the next epoch numbers it), which the caller holds: from the next epoch on it is out of the draw, and
    ///         its TAC may be claimed EXIT_DELAY from now.
    function leave(uint256 i) external {
        uint256 next = epoch() + 1;
        uint256 n = _countAt(next);
        if (i >= n || _holderAt(i, next) != msg.sender) revert NotYours();
        uint256 last = n - 1;
        address moved;
        if (i != last) {
            moved = _holderAt(last, next);
            _setSeat(i, moved);
        }
        _setCount(last);
        seatsOf[msg.sender] -= 1;
        // a seat staked in TAC (joined before the switch) is left first: it comes back in the TAC it locked
        Leaving storage l;
        if (tacSeatsOf[msg.sender] != 0) {
            tacSeatsOf[msg.sender] -= 1;
            l = leaving[msg.sender];
        } else {
            l = leavingSwitched[msg.sender];
        }
        l.amount += uint192(SEAT);
        l.until = uint64(block.timestamp + EXIT_DELAY);
        emit Left(msg.sender, i, moved, next, l.until);
    }

    /// @notice Sends the caller the stake of the seats it left (TAC for those joined before the switch, the switched TAC for the
    ///         rest), each once EXIT_DELAY has passed since it left the last of that kind.
    function claim() external {
        Leaving memory a = leaving[msg.sender];
        Leaving memory b = leavingSwitched[msg.sender];
        if (a.amount == 0 && b.amount == 0) revert Nothing();
        bool payA = a.amount != 0 && block.timestamp >= a.until;
        bool payB = b.amount != 0 && block.timestamp >= b.until;
        if (!payA && !payB) revert TooSoon();
        // both records are deleted before either stake is paid: a token that calls back while it pays finds nothing left to claim
        if (payA) delete leaving[msg.sender];
        if (payB) delete leavingSwitched[msg.sender];
        if (payA) {
            _call(address(TAC), abi.encodeWithSelector(0xa9059cbb, msg.sender, uint256(a.amount)));
            emit Claimed(msg.sender, a.amount);
        }
        if (payB) {
            _call(stakeToken(), abi.encodeWithSelector(0xa9059cbb, msg.sender, uint256(b.amount)));
            emit Claimed(msg.sender, b.amount);
        }
    }

    /// @notice HOUSE gives up its standing seats for good, from the next epoch on. After that a missed seed leaves its epoch with no
    ///         leader (anyone may land), as does an epoch with no seats.
    function retire() external {
        if (msg.sender != house || houseGoneFrom != 0) revert NotYours();
        houseGoneFrom = uint64(epoch() + 1);
        emit HouseRetired(houseGoneFrom);
    }

    /// @notice The house proposes `next`, a nonzero address, to take over from it; `next` becomes house when it calls `acceptHouse`.
    ///         It replaces any proposal before it, and the house may withdraw it (`cancelHouseProposal`) until `next` accepts.
    function proposeHouse(address next) external {
        if (msg.sender != house) revert NotYours();
        if (next == address(0)) revert BadTerms();
        proposedHouse = next;
        emit HouseProposed(msg.sender, next);
    }

    /// @notice The house withdraws its proposal (reverts when there is none).
    function cancelHouseProposal() external {
        if (msg.sender != house) revert NotYours();
        if (proposedHouse == address(0)) revert Nothing();
        delete proposedHouse;
        emit HouseProposed(msg.sender, address(0));
    }

    /// @notice The address `house` proposed takes over: it is house from now on, with the standing seats the old house had (or its
    ///         retirement), and leads at once. No one else can call it (there is no proposal to accept until the house makes one).
    function acceptHouse() external {
        address next = proposedHouse;
        if (msg.sender != next || next == address(0)) revert NotYours(); // house is never zero
        address old = house;
        house = msg.sender;
        delete proposedHouse;
        emit HouseChanged(old, msg.sender);
    }

    /// @notice Says where the caller, a seat holder or the house, takes spends.
    function announce(string calldata url) external {
        if (seatsOf[msg.sender] == 0 && msg.sender != house) revert NotYours();
        emit Endpoint(msg.sender, url);
    }

    /// @notice Who leads now, keeping this epoch's seed if no one has yet. Anyone may call it; landing does.
    function turn() external returns (address) {
        uint256 e = epoch();
        // with no seat in the draw no seed is needed
        // from the epoch's second block: the first one's randomness is its parent's reveal, which that parent's proposer knows while
        // it can still take or leave seats for this epoch
        uint256 at = block.number - e * SLOT_BLOCKS * EPOCH_SLOTS;
        if (seedOf[e] == 0 && _drawAt(e) != 0 && at != 0 && at <= SEED_BLOCKS) {
            bytes32 s = keccak256(abi.encode(block.prevrandao, e));
            seedOf[e] = s == 0 ? bytes32(uint256(1)) : s;
        }
        return leader();
    }

    /// @notice Who leads now: HOUSE (zero once it retired) while this epoch's seed is not kept.
    function leader() public view returns (address) {
        return leaderAt(block.number);
    }

    /// @notice Who leads at block `b` of an epoch, as the seats stand. The draw is HOUSE's standing seats (while it has not retired)
    ///         followed by the TAC seats. With no seed kept, or nothing to draw from, HOUSE leads (zero, so anyone, once it retired).
    function leaderAt(uint256 b) public view returns (address) {
        uint256 e = b / (SLOT_BLOCKS * EPOCH_SLOTS);
        uint256 h = _houseAt(e);
        uint256 n = h + _countAt(e);
        bytes32 s = seedAt(e);
        if (n == 0 || s == 0) return h != 0 ? house : address(0);
        uint256 i = uint256(keccak256(abi.encode(s, b / SLOT_BLOCKS))) % n;
        return i < h ? house : _holderAt(i - h, e);
    }

    /// @notice Epoch `e`'s seed: the one kept, else zero.
    function seedAt(uint256 e) public view returns (bytes32) {
        return seedOf[e];
    }

    /// @notice The current epoch: the block number over SLOT_BLOCKS * EPOCH_SLOTS.
    function epoch() public view returns (uint256) {
        return block.number / (SLOT_BLOCKS * EPOCH_SLOTS);
    }

    /// @notice How many TAC seats this epoch draws from (HOUSE's standing seats not counted).
    function seats() external view returns (uint256) {
        return _countAt(epoch());
    }

    /// @notice How many seats this epoch draws from in all, HOUSE's standing seats included.
    function draw() external view returns (uint256) {
        return _drawAt(epoch());
    }

    /// @notice Who holds seat `i` in this epoch's draw (or, with `next`, the next epoch's).
    function seatAt(uint256 i, bool next) external view returns (address) {
        return _holderAt(i, epoch() + (next ? 1 : 0));
    }

    function _holderAt(uint256 i, uint256 e) internal view returns (address) {
        Seat storage s = seat[i];
        return s.nextFrom != 0 && s.nextFrom <= e ? s.next : s.holder;
    }

    function _houseAt(uint256 e) internal view returns (uint256) {
        return houseGoneFrom != 0 && houseGoneFrom <= e ? 0 : HOUSE_SEATS;
    }

    function _drawAt(uint256 e) internal view returns (uint256) {
        return _houseAt(e) + _countAt(e);
    }

    function _countAt(uint256 e) internal view returns (uint256) {
        return countNextFrom != 0 && countNextFrom <= e ? countNext : count;
    }

    /// @dev Seat `i`'s holder from the next epoch on (the version in force now becomes the current one first).
    function _setSeat(uint256 i, address who) internal {
        uint64 next = uint64(epoch() + 1);
        Seat storage s = seat[i];
        if (s.nextFrom != 0 && s.nextFrom < next) s.holder = s.next;
        s.next = who;
        s.nextFrom = next;
    }

    function _setCount(uint256 n) internal {
        uint64 next = uint64(epoch() + 1);
        if (countNextFrom != 0 && countNextFrom < next) count = countNext;
        countNext = uint64(n);
        countNextFrom = next;
    }

    /// @dev A token call that must succeed and return true or nothing.
    function _call(address token, bytes memory data) internal {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TransferFailed();
    }
}
