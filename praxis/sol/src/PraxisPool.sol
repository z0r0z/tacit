// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "./PraxisLocks.sol";
import {Secp256k1} from "./Secp256k1.sol";

/// the factory that issues Tacit's canonical ERC-20s (contracts/src/CanonicalAssetFactory.sol)
interface ICanonicalAssetFactory {
    function deriveAssetId(address etcher, bytes32 salt, string calldata symbol, uint8 decimals, bytes32 cid)
        external
        view
        returns (bytes32);
    function tokenOf(bytes32 assetId, address minter, string calldata symbol, uint8 decimals, bytes32 cid)
        external
        view
        returns (address);
    function etchCanonical(
        address etcher,
        bytes32 salt,
        address minter,
        string calldata symbol,
        uint8 decimals,
        bytes32 cid
    ) external returns (bytes32 assetId, address token);
}

/// what only the minter of a canonical ERC-20 may do
interface ICanonicalToken {
    function mint(address to, uint256 amount) external;
    function burn(address from, uint256 amount) external;
}

/// @title PraxisPool
/// @notice One token over many Praxis locks of one size. A fixed set of makers, named at deploy, each put a share into
/// a lock; once every one has, anyone lists it and the pool reserves it, so that only the pool can claim it. Anyone pays
/// a listed lock, and the payment, shown by anyone, mints its value in the token to the account that same Bitcoin
/// transaction names. Burning what a lock minted records the burner's Bitcoin key on that lock, as the key it is to be
/// opened for. Nothing is booked: no account can hold a lock. See praxis/DESIGN-open-listing.md.
///
/// The token is a canonical Tacit ERC-20 with this pool as its only minter and burner: 18 decimals, `UNIT_SCALE` units
/// to a satoshi, as for Tacit's other Bitcoin assets.
///
/// What the pool checks before it lists a lock:
/// - every share is for this pool's own statement: the header is built here from the pinned encoder words, the lock's
///   seed and SP1's five public inputs for `gateVkey` over `gateDigest(seed)` (praxis/STATEMENT-v2.md: BLS12-381), which
///   names this chain, this pool and the seed, with the proof nonce that file derives from the header;
/// - every share carries a BIP-340 proof of possession over that header, the maker that sends it and its point, so no
///   maker can cancel another, nor send another's share as its own; no two shares of a seed have the same x;
/// - every maker put in a share, and the shares' points add up to the lock's taproot key (no script tree);
/// - the seed was never listed, and the key was never reserved.
///
/// The encoder's words are pinned once for every lock, and the first of them, the unknown count of the statement's
/// encoding, is not a constant of the statement: the encoder sizes some of its equations from the values of the public
/// inputs, which carry the seed's gate digest and proof nonce. A seed whose statement encodes to another size than the
/// pinned words (or chunks its remainder differently, `words[5]`) has a header this pool does not build, so its shares
/// are refused (`BadShare`) and it is never listed. The pin has no margin to widen: it is the exact size of the
/// statements the makers produce, found by trying seeds. A maker tool must therefore check a seed against this pool's
/// `header(seed)` before it encrypts (`praxis share --pool-header`, `v2statement` with the header), and take another
/// seed when it does not fit.
///
/// Rules for depositors:
/// - Pay a listed lock exactly `size` satoshis in one output (any other amount mints nothing, and its coin goes to
///   whoever redeems the lock: do not pay more or less), and in the same transaction add one OP_RETURN output:
///   `6a`, a push of 26 bytes, `PXMINT`, and the 20 bytes of the Ethereum account to mint to (a push of 58 bytes
///   carries 32 more, a reference the pool keeps for an integrator). A payment with no such output, or two, or a zero
///   account, mints nothing: its coin goes to whoever redeems the lock. See praxis/DESIGN-open-listing.md.
/// - A lock takes one payment, once. Pay before `listClose`, and only a lock with nothing minted on it (`mintedOn`), no
///   redeem named (`redeemKeyOf`) and no payment to its address on Bitcoin, in a block or in the mempool: check
///   Bitcoin first, and never pay a lock that already has a payment. A second payment to a lock mints nothing (its
///   `deposit` reverts `AlreadyPaid`), and its coin goes to whoever redeems the lock. If two payments to one fresh lock
///   race, the one shown first mints and the other is lost, so choose among the free locks at random and show yours
///   as soon as it is deep enough.
/// - Show the payment (`deposit`) as soon as it is deep enough (`PraxisLocks.CONFIRMATIONS`, noted for its `DELAY`), at
///   latest `DEPOSIT_GRACE` after `listClose`. It carries every header from the payment's block to the relay's tip, and
///   past some 1,500 headers that no longer fits one transaction: the payment then mints nothing.
/// - A lock mints once, so it is redeemed by burning that one lockful (`size` satoshis in token units). Anyone may show
///   anyone's payment: it mints to the account its transaction names, whoever sends it.
/// - A lock cannot be redeemed until `REDEEM_WAIT` after its deposit, so a payment shown a little late is still
///   shown before the lock's key is named. A payment shown after the lock was redeemed mints nothing and goes to the
///   redeemer; show yours promptly.
/// - At most `perDay` deposits mint in any 24 hours, each exactly `size`, so at most `perDay * size` satoshis mint in a
///   day, whatever a branch of the relay shows. The cap is for the pool's safety, not a guarantee of service: whoever
///   pays `size` to each of `perDay` different listed locks fills a day, and keeping that up through
///   `DEPOSIT_GRACE` could shut out a late payer, whose coin then has nothing minted on it. That costs the attacker
///   Bitcoin fees and gas and ties up `perDay * size` satoshis a day (recoverable by redeeming what they minted); size
///   `perDay` for the pool's real traffic, and show a payment long before `listClose + DEPOSIT_GRACE`.
///
/// Dates, fixed at deploy: `listClose` ends listing, deposits end `DEPOSIT_GRACE` later, and redeeming ends
/// `REDEEM_MARGIN` before `horizon`, the date by which the gate program may no longer follow Ethereum (a fork it does
/// not know), at least `MIN_REDEEM_WINDOW` after deposits end. Redeem before then: a lock not redeemed by then stays shut.
///
/// Redeeming records a key and does no more until the gate program exists. Before redeeming a lock, check on Bitcoin
/// that its payments are there and nothing was spent from it.
///
/// What holders trust:
/// - The makers. A lock's key is the sum of its shares' scalars, so it is safe if any one maker forgot its share. Every
///   maker's ciphertext must also open, and nothing here can check that: a share's proof shows its maker knows the
///   scalar, never that the file at `uri` encrypts it (or exists, or is made of valid group elements). A maker whose
///   file does not open leaves the lock's coins stuck, and holds the one scalar the lock cannot be opened without: a
///   redeemer who burned for that lock can be asked a price for it, up to the lock's whole coin, and cannot undo the
///   burn. It is no theft (that maker alone cannot spend the lock either), but it is a hold-up. Redeem against a lock
///   whose every file somebody you trust has read, and posted somewhere that outlasts its maker; the risk is bounded
///   by what the lock minted (`mintedOn`, `size` for a lock paid once) for each lock burned.
/// - The gate program named by `gateVkey`: it must open a lock only for the key its burn named, and only to a proof
///   signed by that key.
/// - The header relay, with `locks.CONFIRMATIONS()` blocks on top of the payment's, the last of them on the relay for
///   `locks.DELAY()` Ethereum blocks, and somebody keeping the relay on Bitcoin's heaviest chain. A deposit cap,
///   `perDay`, bounds what a made-up branch mints before that: `perDay * size` satoshis in 24 hours, since each
///   deposit is exactly `size`. Signet's relay checks proof of work and not signet's block signature. It is for testing.
/// - The encryption, which is new, and the Groth16 key behind its statement: a single-party DEV key on BLS12-381 until
///   the BLS12-381 ceremony seals (praxis/STATEMENT-v2.md). Whoever made a dev key can open every lock made for it.
contract PraxisPool {
    /// the token of v2 locks (BLS12-381, praxis/STATEMENT-v2.md): a symbol of its own, so it is never taken for the
    /// v1 pools' "txBTC". The canonical factory names every token "Tacit Token"; the symbol is the asset's identity.
    string private constant SYMBOL = "txBTC2";
    /// token units to a satoshi: 8 decimals on Bitcoin, 18 here
    uint256 public constant UNIT_SCALE = 1e10;
    /// the most makers a pool takes; listing adds one point per maker
    uint256 public constant MAX_MAKERS = 16;
    /// SP1 v6.1.0's vk root (as in contracts/src/TacProvenOracle.sol), the fourth public input
    uint256 public constant VK_ROOT = 0x002f850ee998974d6cc00e50cd0814b098c05bfade466d28573240d057f25352;
    /// BLS12-381's scalar field, in which every public input of the statement is an element
    uint256 private constant FR = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001;
    bytes32 private constant DIGEST_MASK = bytes32((uint256(1) << 253) - 1);
    /// SP1's field, which each proof-nonce word is reduced into
    uint256 private constant KOALABEAR = 2 ** 31 - 2 ** 24 + 1;
    /// the statement kind "an Ethereum pool's burn" (praxis/DESIGN-gate.md); provisional until `praxis-gate` is
    /// published with its kinds
    uint32 public constant KIND_ETH_BURN = 1;
    /// how long after `listClose` a payment can still be deposited
    uint256 public constant DEPOSIT_GRACE = 7 days;
    /// how long after a lock's deposit it cannot be redeemed: time to see on Bitcoin that the payment stands (a reorg of
    /// the branch it was shown on) before the lock's key is named for a redeemer
    uint256 public constant REDEEM_WAIT = 3 days;
    /// how long before `horizon` redeeming ends, for the burn to be proven while the gate can still follow Ethereum
    uint256 public constant REDEEM_MARGIN = 30 days;
    /// the least time between the end of deposits and the end of redeeming: a pool that left less would take deposits
    /// it could not let anyone redeem
    uint256 public constant MIN_REDEEM_WINDOW = 30 days;

    PraxisLocks public immutable locks;
    /// satoshis a payment to a lock must carry, and is minted for
    uint64 public immutable size;
    ICanonicalToken public immutable token;
    /// the SP1 program that opens a lock for a burn; the first public input of every lock's statement
    uint256 public immutable gateVkey;
    /// when listing ends
    uint256 public immutable listClose;
    /// when redeeming ends: `REDEEM_MARGIN` before the horizon named at deploy
    uint256 public immutable redeemClose;
    /// the most deposits that mint in any 24 hours
    uint256 public immutable perDay;

    /// "PXLOCK01" and the encoder's nine words, little-endian, as `file::write_header` writes them
    bytes public headerPrefix;
    address[] public makers;
    /// a maker's place in `makers`, plus one
    mapping(address => uint256) public makerSlot;

    struct Share {
        bytes32 x;
        uint8 prefix; // 2 or 3, as in a compressed point; zero before the maker shares
    }

    mapping(bytes32 seed => mapping(uint256 slot => Share)) public shares;
    mapping(bytes32 seed => uint256) public shareCount;
    /// the lock listed for a seed, and back
    mapping(bytes32 seed => bytes32) public outputKeyOf;
    mapping(bytes32 outputKey => bytes32) public seedOf;
    /// the key a lock's burn named, by seed: the one slot the gate program reads (praxis/DESIGN-gate.md §2). Its
    /// storage position is fixed in that program; test_the_gate_slot pins it.
    mapping(bytes32 seed => bytes32) public redeemKeyOf;
    /// the token units minted on each lock, by its one payment (zero before it, one lockful after); a lock is redeemed
    /// by burning all of it
    mapping(bytes32 outputKey => uint256) public mintedOn;
    /// when each lock was deposited into (slot 9: the slots above stay where the gate reads them)
    mapping(bytes32 outputKey => uint256) public lastDepositAt;
    /// when each of the last `perDay` deposits was made, by deposit number modulo `perDay`; the deposit that comes
    /// `perDay` places after one may mint only a day after it
    mapping(uint256 place => uint256) public depositTime;
    /// deposits minted
    uint256 public depositCount;

    /// what a payment shown here minted, by `PraxisLocks.show`'s payment id: who to, how many satoshis, and the
    /// reference its OP_RETURN carried (zero if none)
    struct Payment {
        address to;
        uint64 sats;
        bytes32 ref;
    }

    mapping(bytes32 paymentId => Payment) public paymentOf;

    event Shared(bytes32 indexed seed, address indexed maker, bytes32 x, uint8 prefix, string uri);
    event Listed(bytes32 indexed outputKey, bytes32 indexed seed);
    event Deposited(bytes32 indexed outputKey, address indexed to, bytes32 paymentId, uint64 sats, bytes32 ref);
    event Redeemed(bytes32 indexed outputKey, address indexed by, bytes32 redeemKey);

    error NotMaker();
    error AlreadyShared();
    error DuplicateShare();
    error BadShare();
    error Incomplete();
    error SeedListed();
    error NotTheKey();
    error NotListed();
    error WrongAmount();
    error AlreadyPaid();
    error Zero();
    error BadGate();
    error BadWords();
    error BadMakers();
    error BadLocks();
    error BadDates();
    error Closed();
    error Capped();
    error AlreadyRedeemed();
    error NotPaid();
    error TooSoon();

    constructor(
        ICanonicalAssetFactory factory,
        PraxisLocks locks_,
        uint64 size_,
        address[] memory makers_,
        uint256 gateVkey_,
        uint64[9] memory words,
        uint256 listClose_,
        uint256 horizon_,
        uint256 perDay_
    ) {
        if (size_ == 0 || gateVkey_ == 0 || perDay_ == 0) revert Zero();
        // the gate's key is a public input of every statement: an element of the field, never a reduced alias of one
        if (gateVkey_ >= FR) revert BadGate();
        // each of the encoder's words is positive: a zero one is no encoding of any system
        for (uint256 i; i < 9; ++i) {
            if (words[i] == 0) revert BadWords();
        }
        // only this pool reserves on its locks contract, so nobody takes a key there before the pool lists it
        if (locks_.RESERVER() != address(this)) revert BadLocks();
        if (listClose_ <= block.timestamp || listClose_ + DEPOSIT_GRACE + MIN_REDEEM_WINDOW + REDEEM_MARGIN > horizon_) {
            revert BadDates();
        }
        // two at least: with one maker the lock's key is that maker's alone
        if (makers_.length < 2 || makers_.length > MAX_MAKERS) revert BadMakers();
        for (uint256 i; i < makers_.length; ++i) {
            if (makers_[i] == address(0) || makerSlot[makers_[i]] != 0) revert BadMakers();
            makerSlot[makers_[i]] = i + 1;
        }
        makers = makers_;
        locks = locks_;
        size = size_;
        gateVkey = gateVkey_;
        listClose = listClose_;
        redeemClose = horizon_ - REDEEM_MARGIN;
        perDay = perDay_;
        bytes memory prefix = "PXLOCK01";
        for (uint256 i; i < 9; ++i) {
            prefix = abi.encodePacked(prefix, _le64(words[i]));
        }
        headerPrefix = prefix;
        // the token's id and address follow from this pool's, so one that someone etched first is this same token
        bytes32 id = factory.deriveAssetId(address(this), bytes32(0), SYMBOL, 18, bytes32(0));
        address t = factory.tokenOf(id, address(this), SYMBOL, 18, bytes32(0));
        if (t == address(0)) {
            (, t) = factory.etchCanonical(address(this), bytes32(0), address(this), SYMBOL, 18, bytes32(0));
        }
        token = ICanonicalToken(t);
    }

    function makerCount() external view returns (uint256) {
        return makers.length;
    }

    /// The statement bytes S of praxis/STATEMENT-v2.md, the gate's only public value:
    /// "tacit-praxis-statement-v2" ‖ u32 kind ‖ u32 len ‖ params, integers little-endian. This kind's params are
    /// u64 chainid ‖ pool (20 bytes) ‖ seed (32 bytes).
    function gateValues(bytes32 seed) public view returns (bytes memory) {
        return abi.encodePacked(
            "tacit-praxis-statement-v2", _le32(KIND_ETH_BURN), _le32(60), _le64(uint64(block.chainid)), address(this), seed
        );
    }

    /// SP1's digest of `gateValues`: sha256 with the top 3 bits cleared
    function gateDigest(bytes32 seed) public view returns (bytes32) {
        return sha256(gateValues(seed)) & DIGEST_MASK;
    }

    /// The ciphertext id: the header without its public inputs (magic, the nine words, the seed), fixed before any
    /// share is made. Every share of a lock has the same header, so one proof opens them all.
    function ciphertextId(bytes32 seed) public view returns (bytes32) {
        return sha256(abi.encodePacked(headerPrefix, seed));
    }

    /// The proof nonce (praxis/STATEMENT-v2.md): the first 16 bytes of sha256("tacit-praxis-nonce-v2" ‖ id) as four u32 words,
    /// each read big-endian, as SP1 packs them into one input: each word reduced into SP1's field (KoalaBear, as
    /// `from_canonical_u32` does in a release build), then Σ word · 2^(31·(3−i)). A decryptor passes the reduced words.
    function proofNonce(bytes32 seed) public view returns (uint256 n) {
        bytes32 h = sha256(abi.encodePacked("tacit-praxis-nonce-v2", ciphertextId(seed)));
        for (uint256 i; i < 4; ++i) {
            uint256 w = uint32(bytes4(h << (32 * i))) % KOALABEAR;
            n = (n << 31) | w;
        }
    }

    /// the header every share of this seed is encrypted under: prefix, seed, and the five public inputs
    /// [gateVkey, gateDigest, exit code 0, VK_ROOT, proofNonce], each little-endian as arkworks writes an Fr
    function header(bytes32 seed) public view returns (bytes memory) {
        return abi.encodePacked(
            headerPrefix,
            seed,
            _le256(gateVkey),
            _le256(uint256(gateDigest(seed))),
            bytes32(0),
            _le256(VK_ROOT),
            _le256(proofNonce(seed))
        );
    }

    /// Put your share into the lock with this seed, once. `point` is the share's compressed point and `proof` its
    /// BIP-340 signature over sha256("tacit-praxis/share/v2" ‖ header(seed) ‖ sender (20 bytes) ‖ point), as
    /// `lock::Share` makes them: the sender is in it, so a proof made for one maker's share is no proof for another's.
    /// A point whose x is already one of this seed's shares is refused (the sum of the points cannot take it).
    /// `uri` says where the ciphertext is. If this is the last maker's share and `outputKey` is not zero, the lock is
    /// listed in the same call, so nobody sees its key before it is the pool's.
    function share(bytes32 seed, bytes calldata point, bytes calldata proof, string calldata uri, bytes32 outputKey)
        external
    {
        uint256 slot = makerSlot[msg.sender];
        if (slot == 0) revert NotMaker();
        // a share put in after listing closed could never be listed
        if (block.timestamp >= listClose) revert Closed();
        if (outputKeyOf[seed] != 0) revert SeedListed();
        Share storage s = shares[seed][slot - 1];
        if (s.prefix != 0) revert AlreadyShared();
        if (point.length != 33 || (point[0] != 0x02 && point[0] != 0x03)) revert BadShare();
        uint256 x = uint256(bytes32(point[1:]));
        // on the curve, and its maker knows its scalar
        Secp256k1.lift(x, point[0] == 0x03);
        bytes32 challenge = sha256(abi.encodePacked("tacit-praxis/share/v2", header(seed), msg.sender, point));
        if (!Secp256k1.verify(x, challenge, proof)) revert BadShare();
        for (uint256 i; i < makers.length; ++i) {
            Share storage other = shares[seed][i];
            if (other.prefix != 0 && uint256(other.x) == x) revert DuplicateShare();
        }
        s.x = bytes32(x);
        s.prefix = uint8(point[0]);
        uint256 count = ++shareCount[seed];
        emit Shared(seed, msg.sender, bytes32(x), uint8(point[0]), uri);
        if (count == makers.length && outputKey != 0) _list(seed, outputKey);
    }

    /// Take a lock every maker has shared into, into the pool, under the taproot key its shares add up to. Anyone may.
    function list(bytes32 seed, bytes32 outputKey) external {
        _list(seed, outputKey);
    }

    function _list(bytes32 seed, bytes32 outputKey) private {
        if (block.timestamp >= listClose) revert Closed();
        if (outputKeyOf[seed] != 0) revert SeedListed();
        uint256 n = makers.length;
        if (shareCount[seed] != n) revert Incomplete();
        Share storage first = shares[seed][0];
        uint256 x = uint256(first.x);
        uint256 y = Secp256k1.lift(x, first.prefix == 3);
        for (uint256 i = 1; i < n; ++i) {
            Share storage s = shares[seed][i];
            uint256 sx = uint256(s.x);
            (x, y) = Secp256k1.add(x, y, sx, Secp256k1.lift(sx, s.prefix == 3));
        }
        if (!Secp256k1.isTweak(x, uint256(outputKey))) revert NotTheKey();
        outputKeyOf[seed] = outputKey;
        seedOf[outputKey] = seed;
        // reverts if the key was reserved before; only this pool can reserve on its locks contract
        locks.reserve(outputKey);
        emit Listed(outputKey, seed);
    }

    /// Show a payment to a listed lock and mint its value to the account its transaction names: `PraxisLocks.show` checks
    /// that the transaction is on the relay's chain, pays this lock in output `vout` and carries
    /// one OP_RETURN naming the account (and optionally a reference), and that this payment was not shown before. Anyone
    /// may send this; the arguments are those of `PraxisLocks.claim`. A lock takes one payment of exactly `size` satoshis:
    /// one that has minted (`AlreadyPaid`) or whose key was named by a redeem takes no more. A revert undoes everything,
    /// the cap's count and the payment's record included, so a payment refused uses nothing up.
    /// Returns the payment's id (`paymentOf` holds its record): a contract that is named as the account (PraxisAdapter)
    /// settles that payment.
    function deposit(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata proof,
        uint256 index,
        uint256 vout
    ) external returns (bytes32 paymentId) {
        if (block.timestamp >= listClose + DEPOSIT_GRACE) revert Closed();
        if (!_listed(outputKey)) revert NotListed();
        if (redeemKeyOf[seedOf[outputKey]] != 0) revert AlreadyRedeemed();
        // one payment per lock: a second would add to `mintedOn` and move the redeem wait back, and a lock opened for the
        // first burn would leave the second's payer with nothing
        if (mintedOn[outputKey] != 0) revert AlreadyPaid();
        // at most `perDay` in any 24 hours: the deposit `perDay` places back must be a day old
        uint256 n = depositCount++;
        if (n >= perDay && block.timestamp < depositTime[n % perDay] + 1 days) revert Capped();
        depositTime[n % perDay] = block.timestamp;
        // reverts if the payment was shown before or is not on the relay's chain
        uint64 sats;
        address to;
        bytes32 ref;
        (paymentId, sats, to, ref) = locks.show(outputKey, newHeaders, headers, height, rawTx, proof, index, vout);
        // reverting also undoes the show and the cap's count, so a refused payment does not use up anything
        // exactly one lockful. A payment is read from a raw 64-bit field, so anything looser lets one payment mint
        // up to 2^64 satoshis (184 billion txBTC2) past a `perDay` that counts only deposits. With one lockful per
        // deposit the pool never mints more than `perDay * size` satoshis in 24 hours, whatever a branch of the relay shows.
        if (sats != size) revert WrongAmount();

        uint256 amount = uint256(sats) * UNIT_SCALE;
        mintedOn[outputKey] = amount;
        lastDepositAt[outputKey] = block.timestamp;
        paymentOf[paymentId] = Payment(to, sats, ref);
        token.mint(to, amount);
        emit Deposited(outputKey, to, paymentId, sats, ref);
    }

    /// Burn all the tokens a lock minted (`mintedOn`) and name the Bitcoin key that the lock is to be opened for. Once
    /// per lock, no sooner than `REDEEM_WAIT` after its deposit. This cannot be undone: make sure the key is one you
    /// hold. Only the gate program's signature check needs it to be a BIP-340 key (an x-coordinate on the curve), and that
    /// is checked here, so a mistyped key reverts instead of leaving a lock nobody can open.
    function redeem(bytes32 outputKey, bytes32 redeemKey) external {
        if (block.timestamp >= redeemClose) revert Closed();
        // only a lock the pool listed backs the token
        if (!_listed(outputKey)) revert NotListed();
        uint256 amount = mintedOn[outputKey];
        if (amount == 0) revert NotPaid();
        if (block.timestamp < lastDepositAt[outputKey] + REDEEM_WAIT) revert TooSoon();
        bytes32 seed = seedOf[outputKey];
        if (redeemKeyOf[seed] != 0) revert AlreadyRedeemed();
        // reverts with NotOnCurve unless some point has this x; zero has none
        Secp256k1.lift(uint256(redeemKey), false);

        // the minter may burn from any holder; only ever the caller's. Reverts unless they hold that much
        token.burn(msg.sender, amount);
        // once: a named key blocks a second redeem, and any deposit after it
        redeemKeyOf[seed] = redeemKey;
        emit Redeemed(outputKey, msg.sender, redeemKey);
    }

    /// whether the pool is the lock's reserver, which only `list` makes it
    function _listed(bytes32 outputKey) private view returns (bool) {
        (,, address reserver,,) = locks.locks(outputKey);
        return reserver == address(this);
    }

    function _le64(uint64 v) private pure returns (bytes8 out) {
        for (uint256 i; i < 8; ++i) {
            out |= bytes8(bytes1(uint8(v >> (8 * i)))) >> (8 * i);
        }
    }

    function _le32(uint32 v) private pure returns (bytes4 out) {
        for (uint256 i; i < 4; ++i) {
            out |= bytes4(bytes1(uint8(v >> (8 * i)))) >> (8 * i);
        }
    }

    function _le256(uint256 v) private pure returns (bytes32) {
        v = ((v & 0xFF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00) >> 8)
            | ((v & 0x00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF00FF) << 8);
        v = ((v & 0xFFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000) >> 16)
            | ((v & 0x0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF0000FFFF) << 16);
        v = ((v & 0xFFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000) >> 32)
            | ((v & 0x00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF00000000FFFFFFFF) << 32);
        v = ((v & 0xFFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF0000000000000000) >> 64)
            | ((v & 0x0000000000000000FFFFFFFFFFFFFFFF0000000000000000FFFFFFFFFFFFFFFF) << 64);
        return bytes32((v >> 128) | (v << 128));
    }
}
