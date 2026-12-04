// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks} from "./PraxisLocks.sol";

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
/// @notice One token over many Praxis locks of one size. The curator lists a lock and the pool reserves it, so that
/// only the pool can claim it. An account books a listed lock and then pays it, and the payment, shown by anyone, mints
/// `size` satoshis' worth of the token to that account. Burning that much records the burner's Bitcoin key on any lock
/// the pool holds, as the key that lock is to be opened for.
///
/// The token is a canonical Tacit ERC-20 with this pool as its only minter and burner: 18 decimals, `UNIT_SCALE` units
/// to a satoshi, as for Tacit's other Bitcoin assets.
///
/// Rules for depositors:
/// - Book first, and pay only once a finalized block shows the booking is yours. A booking never lapses.
/// - Pay `size` satoshis in one output. A lock mints once: everything else paid to it goes to whoever redeems it.
/// - Send the deposit as soon as the payment has a block on it. It carries every header from the payment's block to the
///   relay's tip, and past some 1,500 headers that no longer fits one transaction: the payment then mints nothing.
/// - Anyone may book any open lock.
///
/// Redeeming records a key and does no more yet: no program opens a lock for a burn, and a lock made before there is one
/// is not tied to it. Before redeeming a lock, check on Bitcoin that its payment is there and nothing was spent from it.
///
/// What holders trust:
/// - The curator. The token is only as good as every lock behind it. The curator is trusted to list only new locks, used
///   nowhere else, whose makers forgot their shares and whose ciphertexts open for a burn here and nothing else, and to
///   keep a lock's key private until the listing is final.
/// - The header relay, with one block on top of the payment's. Signet's relay checks proof of work and not signet's
///   block signature. It is for testing.
/// - The encryption, which is new, the ceremony behind its statement, and the program that will open locks.
contract PraxisPool {
    string private constant SYMBOL = "txBTC";
    /// token units to a satoshi: 8 decimals on Bitcoin, 18 here
    uint256 public constant UNIT_SCALE = 1e10;

    PraxisLocks public immutable locks;
    /// satoshis a payment to a lock must carry, and is minted for
    uint64 public immutable size;
    address public immutable curator;
    ICanonicalToken public immutable token;

    /// the account a listed lock mints to, once booked
    mapping(bytes32 outputKey => address) public bookedBy;

    event Listed(bytes32 indexed outputKey);
    event Booked(bytes32 indexed outputKey, address indexed by);
    event Deposited(bytes32 indexed outputKey, address indexed to);
    event Redeemed(bytes32 indexed outputKey, address indexed by, bytes32 redeemKey);

    error NotCurator();
    error NotListed();
    error Taken();
    error NotBooked();
    error TooSmall();
    error Zero();

    constructor(ICanonicalAssetFactory factory, PraxisLocks locks_, uint64 size_, address curator_) {
        if (size_ == 0 || curator_ == address(0)) revert Zero();
        locks = locks_;
        size = size_;
        curator = curator_;
        // the token's id and address follow from this pool's, so one that someone etched first is this same token
        bytes32 id = factory.deriveAssetId(address(this), bytes32(0), SYMBOL, 18, bytes32(0));
        address t = factory.tokenOf(id, address(this), SYMBOL, 18, bytes32(0));
        if (t == address(0)) {
            (, t) = factory.etchCanonical(address(this), bytes32(0), address(this), SYMBOL, 18, bytes32(0));
        }
        token = ICanonicalToken(t);
    }

    /// Take a new lock into the pool. This cannot be undone.
    function list(bytes32 outputKey) external {
        if (msg.sender != curator) revert NotCurator();
        locks.reserve(outputKey);
        emit Listed(outputKey);
    }

    /// Take a listed lock to deposit into, once and for good. Do this before paying it.
    function book(bytes32 outputKey) external {
        if (!_listed(outputKey)) revert NotListed();
        if (bookedBy[outputKey] != address(0)) revert Taken();
        bookedBy[outputKey] = msg.sender;
        emit Booked(outputKey, msg.sender);
    }

    /// Show a payment to a booked lock and mint to the account that booked it. Anyone may send this; the arguments are
    /// those of `PraxisLocks.claim`.
    function deposit(
        bytes32 outputKey,
        bytes calldata newHeaders,
        bytes calldata headers,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata proof,
        uint256 index,
        uint256 vout
    ) external {
        address to = bookedBy[outputKey];
        if (to == address(0)) revert NotBooked();
        // reverts if the lock was claimed before or the payment is not on the relay's chain
        locks.claim(outputKey, newHeaders, headers, height, rawTx, proof, index, vout);
        (, uint64 sats,,,) = locks.locks(outputKey);
        // reverting also undoes the claim, so a small payment does not use the lock up
        if (sats < size) revert TooSmall();

        token.mint(to, size * UNIT_SCALE);
        emit Deposited(outputKey, to);
    }

    /// Burn `size` satoshis' worth of your tokens and name the Bitcoin key that a lock of your choice, among those the pool holds, is to be
    /// opened for. This cannot be undone, and the key is not checked here: make sure it is one you hold.
    function redeem(bytes32 outputKey, bytes32 redeemKey) external {
        // only a lock the pool listed backs the token
        if (!_listed(outputKey)) revert NotListed();

        // the minter may burn from any holder; only ever the caller's. Reverts unless they hold that much
        token.burn(msg.sender, size * UNIT_SCALE);
        // reverts unless the pool still holds the claim
        locks.burn(outputKey, redeemKey);
        emit Redeemed(outputKey, msg.sender, redeemKey);
    }

    /// whether the pool is the lock's reserver, which only `list` makes it
    function _listed(bytes32 outputKey) private view returns (bool) {
        (,, address reserver,,) = locks.locks(outputKey);
        return reserver == address(this);
    }
}
