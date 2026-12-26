// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Ownable} from "solady/auth/Ownable.sol";
import {EIP712} from "solady/utils/EIP712.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ECDSA} from "solady/utils/ECDSA.sol";

import {ShopBox, IShopNft, IShopPool, IShopPermit, IShopChain} from "./TacitShop.sol";

/// @title Tacit Shop, royalties respected
/// @notice TacitShop with one addition (ROYALTIES, below): everything else is the reviewed TacitShop, flow for flow, so the two can be read
///         side by side. A market for NFTs paid for in shielded TAC or shielded ETH (tETH), where the buyer's money never shows who paid.
///         Nothing here is an escrow of the card: the seller signs a listing (no gas, no deposit) and approves the shop once;
///         the card stays in the seller's wallet until the moment of sale.
///
///         A BUY. The buyer's page picks a fresh receiving address and an order (which listing, which currency, the exact
///         price, where the card goes, where a refund goes, a deadline), derives the order's box (`boxOf`), and pays the price to
///         it from a shielded balance: a chain exit or a pool unwrap to the box, which is a plain payment to an address, so nothing
///         ties the payer to the receiving address. Anyone (the seller, the page's keeper) then calls `fill`: it collects
///         the box, hands the card to the receiving address, pays the fee, and pays the seller by wrapping the proceeds into the
///         confidential pool under the note the listing names, so the seller is paid in shielded value too. What is public is the
///         price and that card N went to the receiving address; what is not is who funded it and what the seller received it as.
///
///         A LOST RACE, A GONE CARD, A LATE FILL. Nothing the buyer paid can go anywhere but the listing's seller (and the fee)
///         with the card delivered in the same call, or back to the buyer: `refund` returns the box once the order's deadline
///         has passed, or at once if the listing is already sold or cancelled. It goes back into the pool under the order's refund
///         note when it is exactly what the order said it would pay, and to the order's public refund address otherwise.
///
///         A pool deposit is bound to the value its note commits to, so a wrap of any other amount would strand it. The shop
///         therefore wraps only amounts a signer fixed in advance: the seller's proceeds (price less fee and royalty, every one
///         of them read off the listing) and an order's whole payment; a payment above the price sends the surplus to the refund
///         address, in public. Nothing a collection, a buyer or a caller does at the time of a sale may change a wrapped amount.
///
///         WHICH CARDS. At first the owner allows collections one at a time (Zombi, zOrgz). `openToAll` then lifts the
///         limit for good: any ERC-721 sells, the collection's own `transferFrom` is the only thing trusted, and a card that is
///         not found at the receiving address afterwards reverts the sale. Before that the owner can only add a collection, never
///         remove one. Its one other power is the fee RATE asked of a NEW listing (`setFee`, never above `MAX_FEE_BPS`): it cannot
///         reach a listing already signed, since each pays the rate its seller signed, and it moves no money and touches no box.
///         The owner has no other say over listings, fees, boxes or money, and `renounceOwnership` ends even these for good.
///         ROYALTIES. A listing pays `royaltyBps` of its price as a royalty (never above `MAX_ROYALTY_BPS`), on the pool's unit like the fee
///         and rounded down the same way. The seller signs it, so what the sale leaves them is known when they sign it and their note can
///         commit to it — the amount a sale pays is fixed by the listing alone, never by what the collection answers at the time of the sale.
///         It is paid in the sale's currency, in public, to the address the collection names (ERC-2981 `royaltyInfo`, a call with a gas limit
///         that reads two words and nothing more), and is taken from what the seller would have received: the buyer pays the listed price and
///         the fee is unchanged. The collection's answer can only hold a sale back, never raise what it pays: a collection that asks for more
///         than the listing pays cannot sell through it (the sale reverts, the buyer is refunded, the seller lists again at the new rate), and
///         neither can one that names no receiver while the listing pays a royalty. So a listing cannot turn off a royalty the shop can read --
///         `royaltyInfo` on the collection itself, two words, inside `ROYALTY_GAS` -- and a royalty published any other way (a royalty registry
///         off the collection, an answer that costs more than the limit, one shaped some other way) is one the shop never sees and never pays. A
///         collection that lowers its royalty after a listing was signed is still paid what that listing says. A receiver that refuses ETH
///         cannot stop a sale (the ETH is forced to it).
/// @dev    Commitments (a listing's, an order's refund) should be fresh for each listing currency and each order and kept private
///         until used: the pool takes a deposit id once, so anyone who knows one and wraps that exact amount under it first (a gift
///         the commitment's owner can spend) turns the shop's wrap into a public payment. Nothing is stranded either way.
/// @dev    Prices are in the pool's unit (10^10 wei of TAC or ETH, `UNIT`), so a payment can be wrapped exactly. The fee is
///         the listing's own `feeBps` of the price rounded down to a unit (the owner sets the rate the shop ASKS of a new listing, never
///         above `MAX_FEE_BPS`, and never what one already signed); TAC fees go to `TAC_FEE_TO` and ETH fees to `ETH_FEE_TO`.
contract TacitShopV2 is Ownable, EIP712, ReentrancyGuard {
    /// What the seller signs. A currency whose price is zero is not accepted. `tacCommit` and `ethCommit` are the pool
    /// deposit commitments the proceeds are wrapped under (committing to (price - fee - royalty) / UNIT of that currency); `payTo` is
    /// paid in public instead when the pool refuses the wrap. `expiry` is required (a listing is good up to and including
    /// it). `nonce` is raised past by `cancelBelow`. `royaltyBps` is the share of the price the listing PAYS as a royalty -- not a ceiling on
    /// what the collection may take -- to whichever receiver the collection names at the moment of the sale. A collection that asks for more
    /// than it stops the listing selling; one that asks for less, or asks for nothing at all while still naming a receiver, is paid this share
    /// anyway. A seller's app sets it from `royaltyOn` and signs it, which is what makes the proceeds knowable in advance.
    struct Listing {
        address collection;
        uint256 tokenId;
        address seller;
        uint256 priceTac;
        uint256 priceEth;
        bytes32 tacCommit;
        bytes32 ethCommit;
        address payTo;
        uint64 expiry;
        uint256 nonce;
        uint16 feeBps;
        uint16 royaltyBps;
    }

    /// What the buyer commits to (it is the box's salt, so every field is bound to the address the money is paid to).
    /// `pay` is the exact amount paid and must equal the price; `refundCommit` is the pool commitment for a refund of exactly
    /// `pay`; `refundTo` is paid in public when the refund is not exactly `pay` or the pool refuses it.
    struct Order {
        bytes32 listing;
        address recipient;
        bool eth;
        uint256 pay;
        bytes32 refundCommit;
        address refundTo;
        uint64 deadline;
    }

    error NotAllowed();
    error BadListing();
    error BadOrder();
    error Expired();
    error Late();
    error Done();
    error Cancelled();
    error BadSignature();
    error NotForSale();
    error Underpaid(uint256 got, uint256 want);
    error NotDelivered();
    error NotYet();
    error Nothing();
    error Stray();
    error NotSeller();
    error NotHigher();
    error BadConfig();
    error RoyaltyTooHigh(uint256 royalty, uint256 allowed);
    error LowGas();
    error NoRoyaltyTo();
    error FeeTooHigh(uint256 fee, uint256 allowed);

    /// `shielded`: the seller's proceeds went into the pool (false: paid in public to the listing's `payTo`). `royalty` went to `royaltyTo`.
    event Sold(
        bytes32 indexed listing,
        address indexed collection,
        uint256 indexed tokenId,
        bytes32 order,
        address recipient,
        bool eth,
        uint256 price,
        uint256 fee,
        uint256 royalty,
        address royaltyTo,
        bool shielded
    );
    /// `shielded`: the order's own currency went back into the pool (false: paid in public to `refundTo`).
    event Refunded(bytes32 indexed order, uint256 eth, uint256 tac, bool shielded);
    /// A signed listing put where every app can find it (`post`). The listing and signature are what `fill` and `buy` take.
    event Listed(bytes32 indexed listing, address indexed collection, uint256 indexed tokenId, Listing l, bytes sig);
    event Called(bytes32 indexed listing);
    event CalledBelow(address indexed seller, uint256 nonce);
    event Rescued(bytes32 indexed order, address indexed token, uint256 amount);
    event Allowed(address indexed collection);
    event Opened();
    event FeeSet(uint16 bps);

    /// 10^10 wei: the pool's unit for TAC and for ETH, the grain of every price and of every wrap.
    uint256 public constant UNIT = 1e10;
    /// The most the fee can ever be, whatever is passed at deploy: 5%.
    uint256 public constant MAX_FEE_BPS = 500;
    /// The most a royalty can ever take of a price, whatever a collection says or a listing allows: 10%.
    uint256 public constant MAX_ROYALTY_BPS = 1000;
    /// The gas the collection's `royaltyInfo` may use. One that needs more is read as naming no receiver and asking nothing (the same answer
    /// for every caller: the call is never started with less), so a listing that pays a royalty cannot sell it at all, and one that pays none
    /// sells it with none.
    uint256 public constant ROYALTY_GAS = 100_000;
    /// The longest a listing can be good for, from now: a listing that ends too far off is refused (a listing that never ended would
    /// come back to life if the card ever returned to its seller).
    uint256 public constant MAX_LISTING_LIFE = 366 days;
    /// The gas each order in a `fillMany` batch may use, so one order (a seller contract's signature check, a collection's transfer)
    /// cannot use up the batch.
    uint256 public constant FILL_GAS = 1_500_000;

    bytes32 internal constant LISTING_TYPEHASH = keccak256(
        "Listing(address collection,uint256 tokenId,address seller,uint256 priceTac,uint256 priceEth,bytes32 tacCommit,bytes32 ethCommit,address payTo,uint64 expiry,uint256 nonce,uint16 feeBps,uint16 royaltyBps)"
    );

    /// TAC (the ERC-20), the confidential pool and TAC's and ETH's asset ids there.
    address public immutable TAC;
    IShopPool public immutable POOL;
    bytes32 public immutable TAC_ASSET;
    bytes32 public immutable ETH_ASSET;
    /// Where the TAC fee and the ETH fee are paid (the protocol reserve; the buyback that turns ETH into TAC for it).
    address public immutable TAC_FEE_TO;
    address public immutable ETH_FEE_TO;
    /// The Tacit chain, so a fill or refund can pay out an exit credited to a box in the same call (zero: none).
    address public immutable CHAIN;

    bytes32 internal immutable BOX_INIT_HASH = keccak256(type(ShopBox).creationCode);

    /// The fee rate the shop asks of a new listing, which the owner may change within `MAX_FEE_BPS`. It is not what any
    /// LISTING pays: each listing signs its own rate and pays that, so a change here reaches only listings signed after it
    /// (and stops a listing that signed a lower rate from selling, until its seller lists again).
    uint16 public feeBps;
    /// Collections the owner has allowed, and whether every collection is allowed (one way: it never closes).
    mapping(address => bool) public allowed;
    bool public open;
    /// A listing that is sold or called back, by its id.
    mapping(bytes32 => bool) public done;
    /// A seller's listings under this nonce are no longer good.
    mapping(address => uint256) public minNonce;

    bool transient _pulling;

    constructor(
        address owner_,
        address tac,
        IShopPool pool,
        bytes32 tacAsset,
        bytes32 ethAsset,
        address tacFeeTo,
        address ethFeeTo,
        address chain,
        uint256 feeBps_,
        address[] memory collections
    ) {
        if (owner_ == address(0) || tac.code.length == 0 || address(pool).code.length == 0) revert BadConfig();
        if (tacFeeTo == address(0) || ethFeeTo == address(0) || (chain != address(0) && chain.code.length == 0)) revert BadConfig();
        if (tacAsset == 0 || ethAsset == 0 || tacAsset == ethAsset || feeBps_ > MAX_FEE_BPS) revert BadConfig();
        _initializeOwner(owner_);
        TAC = tac;
        POOL = pool;
        TAC_ASSET = tacAsset;
        ETH_ASSET = ethAsset;
        TAC_FEE_TO = tacFeeTo;
        ETH_FEE_TO = ethFeeTo;
        CHAIN = chain;
        feeBps = uint16(feeBps_);
        for (uint256 i; i < collections.length; ++i) {
            allowed[collections[i]] = true;
            emit Allowed(collections[i]);
        }
    }

    /// ETH is taken only while a box is handing over what it holds (the transient `_pulling`). ETH forced here another way (a
    /// self-destruct) stays here for good: nothing sweeps it, as the owner has no power over money.
    receive() external payable {
        if (!_pulling) revert Stray();
    }

    // Ownable's calls are payable; ETH sent with one would stay here for good, so none is taken.
    function transferOwnership(address newOwner) public payable override {
        _noValue();
        super.transferOwnership(newOwner);
    }

    function renounceOwnership() public payable override {
        _noValue();
        super.renounceOwnership();
    }

    function requestOwnershipHandover() public payable override {
        _noValue();
        super.requestOwnershipHandover();
    }

    function cancelOwnershipHandover() public payable override {
        _noValue();
        super.cancelOwnershipHandover();
    }

    function completeOwnershipHandover(address pendingOwner) public payable override {
        _noValue();
        super.completeOwnershipHandover(pendingOwner);
    }

    function _noValue() internal view {
        if (msg.value != 0) revert Stray();
    }

    /*//////////////////////////////////////////////////////////////
                                  OWNER
    //////////////////////////////////////////////////////////////*/

    /// @notice Allows one more collection. Nothing removes one.
    function allow(address collection) external onlyOwner {
        allowed[collection] = true;
        emit Allowed(collection);
    }

    /// @notice Sets the fee rate asked of listings signed from now on, never above `MAX_FEE_BPS`. It changes no listing already
    ///         signed: each pays the rate its seller signed, which is what lets a seller's note commit to their proceeds.
    function setFee(uint16 bps) external onlyOwner {
        if (bps > MAX_FEE_BPS) revert BadConfig();
        feeBps = bps;
        emit FeeSet(bps);
    }

    /// @notice Lets any ERC-721 sell, for good.
    function openToAll() external onlyOwner {
        open = true;
        emit Opened();
    }

    /*//////////////////////////////////////////////////////////////
                                  SELLER
    //////////////////////////////////////////////////////////////*/

    /// @notice Publishes a signed listing as an event, so a shelf can be read from the chain alone. Anyone may post it (the seller,
    ///         or a relay posting it for the seller, who then pays no gas to list); it changes nothing a sale reads, and it is
    ///         refused unless the listing could sell now: signed, unexpired, not done or called back, an allowed collection, and
    ///         a price in at least one currency, and a royalty within what the listing allows.
    function post(Listing calldata l, bytes calldata sig) external {
        bytes32 id = listingId(l);
        _sane(l, id);
        if ((l.priceTac == 0 || l.priceTac % UNIT != 0) && (l.priceEth == 0 || l.priceEth % UNIT != 0)) revert NotForSale();
        if (!_sigOk(l.seller, id, sig)) revert BadSignature();
        if (l.priceTac != 0 && l.priceTac % UNIT == 0) { _checkFee(l, l.priceTac); _checkRoyalty(l, l.priceTac); }
        if (l.priceEth != 0 && l.priceEth % UNIT == 0) { _checkFee(l, l.priceEth); _checkRoyalty(l, l.priceEth); }
        emit Listed(id, l.collection, l.tokenId, l, sig);
    }

    /// @notice Calls a listing back (the seller's, the same struct it signed). A sale already filled stays filled.
    function cancel(Listing calldata l) external {
        if (msg.sender != l.seller) revert NotSeller();
        bytes32 id = listingId(l);
        if (done[id]) revert Done();
        done[id] = true;
        emit Called(id);
    }

    /// @notice Calls back every listing of the caller's whose nonce is below `nonce`. The highest nonce is never a floor (a listing
    /// cannot use it either), so a later call can always raise it further.
    function cancelBelow(uint256 nonce) external {
        if (nonce <= minNonce[msg.sender] || nonce == type(uint256).max) revert NotHigher();
        minNonce[msg.sender] = nonce;
        emit CalledBelow(msg.sender, nonce);
    }

    /*//////////////////////////////////////////////////////////////
                                   SALE
    //////////////////////////////////////////////////////////////*/

    /// @notice Completes a buy: the box named by `o` is collected, the card goes to `o.recipient`, the seller is paid
    ///         `price - fee - royalty` (wrapped into the pool under the listing's note, or in public if the pool refuses it), the fee
    ///         goes to its address, and a payment above the price goes to `o.refundTo`. Anyone may call it. It reverts, and
    ///         moves nothing, unless the listing is good, the box holds at least the price, and the card arrives.
    function fill(Listing calldata l, bytes calldata sig, Order calldata o) external nonReentrant {
        (bytes32 id, uint256 price) = _take(l, sig, o.eth);
        if (o.listing != id || o.pay != price || o.refundTo == address(0) || o.refundTo == address(this)) {
            revert BadOrder();
        }
        if (block.timestamp > o.deadline) revert Late();

        bytes32 key = keccak256(abi.encode(o));
        uint256 got = _collect(key, o.eth);
        if (got < price) revert Underpaid(got, price);
        _deliver(l, id, key, o.recipient, o.eth, price);
        _send(o.eth, got - price, o.refundTo);
    }

    /// @notice Fills several paid orders in one transaction (a keeper's batch). One that cannot fill is skipped, not
    ///         reverted, so a sold or moved card never holds up the others; each may use at most FILL_GAS, and the batch stops
    ///         (the rest unfilled) once what is left cannot cover one more. → which filled.
    function fillMany(Listing[] calldata ls, bytes[] calldata sigs, Order[] calldata os) external returns (bool[] memory ok) {
        if (ls.length != sigs.length || ls.length != os.length) revert BadOrder();
        ok = new bool[](ls.length);
        for (uint256 i; i < ls.length; ++i) {
            if (gasleft() < FILL_GAS + FILL_GAS / 32 + 50_000) break;
            try this.fill{gas: FILL_GAS}(ls[i], sigs[i], os[i]) {
                ok[i] = true;
            } catch {}
        }
    }

    /// @notice Buys in one transaction with public ETH (msg.value = the ETH price): the card goes to `recipient`, the seller
    ///         is paid into the pool as with `fill`. For a wallet that holds ETH openly; shielded ETH pays through an order.
    function buy(Listing calldata l, bytes calldata sig, address recipient) external payable nonReentrant {
        (bytes32 id, uint256 price) = _take(l, sig, true);
        if (msg.value != price) revert Underpaid(msg.value, price);
        _deliver(l, id, bytes32(0), recipient, true, price);
    }

    /// @notice Buys in one transaction with public TAC, pulled from the caller. With `permitDeadline` non-zero the caller's
    ///         EIP-2612 permit for the price (spender: this shop) is used first, so no separate approval is needed; a permit
    ///         someone already used is passed over, and the pull then needs the allowance it set.
    function buyWithTac(
        Listing calldata l,
        bytes calldata sig,
        address recipient,
        uint256 permitDeadline,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external nonReentrant {
        (bytes32 id, uint256 price) = _take(l, sig, false);
        if (permitDeadline != 0) {
            try IShopPermit(TAC).permit(msg.sender, address(this), price, permitDeadline, v, r, s) {} catch {}
        }
        SafeTransferLib.safeTransferFrom(TAC, msg.sender, address(this), price);
        _deliver(l, id, bytes32(0), recipient, false, price);
    }

    /// @notice Pays back what an order's box holds: once the order's deadline has passed, or at once when its listing is already
    ///         sold or called back. Anyone may call it; it can only go to the order's refund note or refund address. The order's
    ///         `pay` goes back into the pool under `o.refundCommit` when the box holds at least that much; only what is beyond it
    ///         (or all of it, when the box holds less) goes to `o.refundTo` in public.
    function refund(Order calldata o) external nonReentrant {
        if (block.timestamp <= o.deadline && !done[o.listing]) revert NotYet();
        _refund(o);
    }

    /// @notice Pays back an order's box at once when the order can no longer fill, shown by its listing and the chain: the
    ///         listing has ended, is sold or called back (one by one or with `cancelBelow`), is from a collection the shop does not
    ///         sell, or has no price the order can pay; or the seller no longer holds the card, or the shop may no longer move it.
    ///         (A contract seller whose ERC-1271 check stops agreeing is not seen here: such an order waits for its deadline.)
    ///         Anyone may call it; the money goes where `refund` sends it.
    function refundDead(Listing calldata l, Order calldata o) external nonReentrant {
        if (listingId(l) != o.listing) revert BadOrder();
        if (_canFill(l, o)) revert NotYet();
        _refund(o);
    }

    /// @notice Sends anything other than ETH and TAC that reached an order's box (a token sent there by mistake) to the order's
    ///         refund address. Anyone may call it, at any time.
    function rescue(Order calldata o, address token) external nonReentrant {
        if (token == address(0) || token == TAC || o.refundTo == address(0) || o.refundTo == address(this)) revert BadOrder();
        bytes32 key = keccak256(abi.encode(o));
        address box = _box(key);
        if (box.code.length == 0) new ShopBox{salt: key}();
        uint256 before = SafeTransferLib.balanceOf(token, address(this));
        ShopBox(payable(box)).pull(token);
        uint256 amount = SafeTransferLib.balanceOf(token, address(this)) - before;
        if (amount == 0) revert Nothing();
        SafeTransferLib.safeTransfer(token, o.refundTo, amount);
        emit Rescued(key, token, amount);
    }

    /*//////////////////////////////////////////////////////////////
                                  VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @notice The id of a listing: its EIP-712 digest, which the seller signs.
    function listingId(Listing calldata l) public view returns (bytes32) {
        return _hashTypedData(
            keccak256(
                abi.encode(
                    LISTING_TYPEHASH,
                    l.collection,
                    l.tokenId,
                    l.seller,
                    l.priceTac,
                    l.priceEth,
                    l.tacCommit,
                    l.ethCommit,
                    l.payTo,
                    l.expiry,
                    l.nonce,
                    l.feeBps,
                    l.royaltyBps
                )
            )
        );
    }

    /// @notice The key an order's box is created under.
    function orderKey(Order calldata o) external pure returns (bytes32) {
        return keccak256(abi.encode(o));
    }

    /// @notice The address to pay an order to (not created until the first fill or refund).
    function boxOf(Order calldata o) external view returns (address) {
        return _box(keccak256(abi.encode(o)));
    }

    /// @notice What `collection` asks for a sale of `tokenId` at `price`, and to whom: the least a listing at that price must pay to sell
    ///         (a listing pays its own `royaltyBps` of the price, which a seller's app sets from this). Nothing, and no receiver, when the
    ///         collection names none or names one the shop would never pay (itself, or the zero address).
    function royaltyOn(address collection, uint256 tokenId, uint256 price) external view returns (address to, uint256 amount) {
        return _royalty(collection, tokenId, price);
    }

    /// @notice What a listing at `price` with `royaltyBps` pays as a royalty: the amount a sale takes off the seller's proceeds, so a seller's
    ///         app can work out the note to commit to (price less `feeOn(price)` less this) without trusting its own arithmetic.
    function royaltyDue(uint256 price, uint16 royaltyBps) external pure returns (uint256 royalty) {
        if (royaltyBps > MAX_ROYALTY_BPS) revert BadListing();
        royalty = price * royaltyBps / 10_000;
        royalty -= royalty % UNIT;
    }

    /// @notice What a fee on `price` would be at the rate the shop asks right now: the least a listing at that price must sign to sell.
    function feeOn(uint256 price) external view returns (uint256 fee) {
        fee = price * feeBps / 10_000;
        fee -= fee % UNIT;
    }

    /// @notice What a listing at `price` with `feeBps_` pays as a fee: the amount a sale takes off the seller's proceeds, so a seller's app
    ///         can work out the note to commit to (price less this less `royaltyDue`) without trusting its own arithmetic.
    function feeDue(uint256 price, uint16 feeBps_) external pure returns (uint256 fee) {
        if (feeBps_ > MAX_FEE_BPS) revert BadListing();
        fee = price * feeBps_ / 10_000;
        fee -= fee % UNIT;
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("TacitShop", "2");
    }

    /*//////////////////////////////////////////////////////////////
                                 INTERNAL
    //////////////////////////////////////////////////////////////*/

    /// @dev Checks a listing can sell now in the chosen currency and marks it sold (the caller reverts the whole call if the
    ///      sale then fails). → its id and price.
    function _take(Listing calldata l, bytes calldata sig, bool eth) internal returns (bytes32 id, uint256 price) {
        id = listingId(l);
        _sane(l, id);
        if (!_sigOk(l.seller, id, sig)) revert BadSignature();
        price = eth ? l.priceEth : l.priceTac;
        if (price == 0 || price % UNIT != 0) revert NotForSale();
        done[id] = true;
    }

    /// @dev What a listing must be to post or sell: within its life (ended listings and ones that end too far off are refused),
    ///      not sold or called back, not under its seller's floor, from a collection the shop sells, and whole.
    function _sane(Listing calldata l, bytes32 id) internal view {
        if (block.timestamp > l.expiry) revert Expired();
        if (l.expiry > block.timestamp + MAX_LISTING_LIFE) revert BadListing();
        if (done[id]) revert Done();
        if (l.nonce < minNonce[l.seller]) revert Cancelled();
        if (!open && !allowed[l.collection]) revert NotAllowed();
        if (l.seller == address(0) || l.payTo == address(0) || l.payTo == address(this) || l.nonce == type(uint256).max) revert BadListing();
        if (l.royaltyBps > MAX_ROYALTY_BPS || l.feeBps > MAX_FEE_BPS) revert BadListing();
    }

    /// @dev Whether `sig` is the signer's for `id`. An account with no code: its key. An account with code: its ERC-1271 answer
    ///      when it gives one; only when it gives none (no such function, a revert, nothing returned) its own key, as an EIP-7702
    ///      account whose delegate has no ERC-1271 signs. An explicit refusal from ERC-1271 stands.
    function _sigOk(address signer, bytes32 id, bytes calldata sig) internal view returns (bool) {
        if (signer.code.length != 0) {
            bytes memory data = abi.encodeWithSelector(0x1626ba7e, id, sig);
            bool ok;
            uint256 size;
            bytes32 w;
            assembly ("memory-safe") {
                ok := staticcall(gas(), signer, add(data, 0x20), mload(data), 0x00, 0x20)
                size := returndatasize()
                w := mload(0x00)
            }
            if (ok && size >= 32) return bytes4(w) == bytes4(0x1626ba7e);
        }
        return ECDSA.tryRecoverCalldata(id, sig) == signer;
    }

    /// @dev Whether the order could fill now, as far as its listing and the chain show without the signature (see refundDead).
    function _canFill(Listing calldata l, Order calldata o) internal view returns (bool) {
        if (done[o.listing] || block.timestamp > l.expiry || l.expiry > block.timestamp + MAX_LISTING_LIFE) return false;
        if (l.nonce < minNonce[l.seller] || l.nonce == type(uint256).max || (!open && !allowed[l.collection])) return false;
        if (feeBps > l.feeBps || l.feeBps > MAX_FEE_BPS) return false;
        if (l.royaltyBps > MAX_ROYALTY_BPS || l.seller == address(0) || l.payTo == address(0) || l.payTo == address(this)) return false;
        uint256 price = o.eth ? l.priceEth : l.priceTac;
        if (price == 0 || price % UNIT != 0 || o.pay != price || block.timestamp > o.deadline) return false;
        uint256 royalty = price * l.royaltyBps / 10_000;
        royalty -= royalty % UNIT;
        (address asks, uint256 asked) = _royalty(l.collection, l.tokenId, price);
        if (asked > royalty) return false;
        if (royalty != 0 && asks == address(0)) return false;
        (bool ok, uint256 owner) = _word(l.collection, abi.encodeWithSelector(IShopNft.ownerOf.selector, l.tokenId));
        if (!ok || owner != uint256(uint160(l.seller))) return false;
        (bool okAll, uint256 all) = _word(l.collection, abi.encodeWithSelector(0xe985e9c5, l.seller, address(this)));
        if (okAll && all == 1) return true;
        (bool okOne, uint256 one) = _word(l.collection, abi.encodeWithSelector(0x081812fc, l.tokenId));
        return okOne && one == uint256(uint160(address(this)));
    }

    /// @dev A static call that reads one word and nothing more (a collection's answer is not trusted to be short or well formed).
    ///      → (whether it answered with at least a word, that word). A call that ran out of gas reverts this one, so a caller
    ///      cannot starve it into reading as "no".
    function _word(address target, bytes memory data) internal view returns (bool ok, uint256 w) {
        if (target.code.length == 0) return (false, 0);
        uint256 g = gasleft();
        assembly ("memory-safe") {
            ok := staticcall(gas(), target, add(data, 0x20), mload(data), 0x00, 0x20)
            if lt(returndatasize(), 0x20) { ok := 0 }
            w := mload(0x00)
        }
        if (!ok && gasleft() < g / 63) revert NotYet();
    }

    /// @dev Moves the card (checked at the recipient after), pays the fee and pays the seller. This contract holds `price` of
    ///      the currency when it is called.
    function _deliver(Listing calldata l, bytes32 id, bytes32 key, address recipient, bool eth, uint256 price) internal {
        // a card the recipient can only lose: the shop, the seller itself (a sale that moves nothing), the collection, or nobody
        if (recipient == address(0) || recipient == address(this) || recipient == l.seller || recipient == l.collection) revert BadOrder();
        // the seller must hold the card: a collection whose transferFrom ignored `from` could otherwise move another holder's
        // card through the shop's approval
        if (IShopNft(l.collection).ownerOf(l.tokenId) != l.seller) revert NotForSale();
        // asked while the seller still holds the card, as `post`, `royaltyOn` and `_canFill` all ask it: a collection whose answer turns on
        // who owns the card would otherwise answer the sale one way and every check of it another, and no refund could be had before the
        // order's deadline. (Between blocks a collection can still change its answer; this is what keeps one transaction honest with itself.)
        (address royaltyTo, uint256 royalty) = _checkRoyalty(l, price);
        IShopNft(l.collection).transferFrom(l.seller, recipient, l.tokenId);
        if (IShopNft(l.collection).ownerOf(l.tokenId) != recipient) revert NotDelivered();
        uint256 fee = _checkFee(l, price);
        _send(eth, fee, eth ? ETH_FEE_TO : TAC_FEE_TO);
        _send(eth, royalty, royaltyTo);
        // every term here is the listing's own (its price, this shop's fee rate, its royalty share), so this is the amount the seller's
        // note was signed to commit to, whatever the collection answered above
        bool shielded = _private(eth, price - fee - royalty, eth ? l.ethCommit : l.tacCommit, l.payTo);
        emit Sold(id, l.collection, l.tokenId, key, recipient, eth, price, fee, royalty, royaltyTo, shielded);
    }

    /// @dev What a sale at `price` pays as a fee: the listing's own share of the price, rounded down to the unit, so the seller's proceeds
    ///      stay a pure function of what they signed even though the owner can change the rate the shop asks. A listing that signed less
    ///      than the shop now asks cannot sell (its seller lists again at the new rate); one that signed more pays what it signed.
    function _checkFee(Listing calldata l, uint256 price) internal view returns (uint256 fee) {
        uint16 asked = feeBps;
        if (asked > l.feeBps) revert FeeTooHigh(asked, l.feeBps);
        fee = price * l.feeBps / 10_000;
        fee -= fee % UNIT;
    }

    /// @dev What a sale at `price` pays as a royalty, and to whom. The AMOUNT is the listing's own share of the price, rounded down to
    ///      the unit exactly as the fee is, so the seller's proceeds (price less fee and this) are a pure function of what the seller
    ///      signed: nothing a collection answers at the time of the sale can move them, which is what lets the seller's note commit to
    ///      them in advance. The collection's answer only bounds the sale: one that asks for more than the listing pays cannot sell
    ///      through it, and one that names no receiver for a listing that does pay a royalty cannot either (its `royaltyInfo` is gone,
    ///      refused, dishonest about its own receiver, or names this shop) — in both the sale reverts and the seller lists again.
    function _checkRoyalty(Listing calldata l, uint256 price) internal view returns (address to, uint256 royalty) {
        royalty = price * l.royaltyBps / 10_000;
        royalty -= royalty % UNIT;
        (address asks, uint256 asked) = _royalty(l.collection, l.tokenId, price);
        if (asked > royalty) revert RoyaltyTooHigh(asked, royalty);
        if (royalty != 0) {
            to = asks;
            if (to == address(0)) revert NoRoyaltyTo();
        }
    }

    /// @dev What the collection says its royalty is (ERC-2981 `royaltyInfo(tokenId, price)`): its receiver and amount, the amount rounded
    ///      down to the pool's unit (so a royalty under one unit asks for nothing, the receiver still named). No receiver and nothing when it
    ///      does not answer with two words, names the zero address or this shop, or has no code.
    ///      The call is started only with its whole gas available, so a caller cannot starve it into "no royalty"; only the two
    ///      words are copied, so what the collection returns can cost no more than they do. Not capped here: callers compare it with
    ///      what the listing allows.
    function _royalty(address collection, uint256 tokenId, uint256 price) internal view returns (address to, uint256 amount) {
        if (collection.code.length == 0) return (address(0), 0);
        if (gasleft() < ROYALTY_GAS + ROYALTY_GAS / 32 + 10_000) revert LowGas();
        bytes memory data = abi.encodeWithSelector(0x2a55205a, tokenId, price);
        uint256 g = ROYALTY_GAS;
        bool ok;
        uint256 a;
        uint256 b;
        assembly ("memory-safe") {
            ok := staticcall(g, collection, add(data, 0x20), mload(data), 0x00, 0x40)
            if lt(returndatasize(), 0x40) { ok := 0 }
            a := mload(0x00)
            b := mload(0x20)
        }
        if (!ok || a >> 160 != 0) return (address(0), 0);
        to = address(uint160(a));
        if (to == address(0) || to == address(this)) return (address(0), 0);
        amount = b - b % UNIT;
    }

    function _refund(Order calldata o) internal {
        if (o.refundTo == address(0) || o.refundTo == address(this)) revert BadOrder();
        bytes32 key = keccak256(abi.encode(o));
        uint256 own = _collect(key, o.eth);
        uint256 other = _collect(key, !o.eth);
        if (own == 0 && other == 0) revert Nothing();
        bool shielded;
        if (own != 0) {
            // the order's `pay` goes back into the pool whenever the box holds that much (a top-up by anyone cannot push it into the
            // open); only the excess, or all of it when the box holds less or `pay` is not on the grain, is paid in public
            if (own >= o.pay && o.pay != 0 && o.pay % UNIT == 0) {
                shielded = _private(o.eth, o.pay, o.refundCommit, o.refundTo);
                _send(o.eth, own - o.pay, o.refundTo);
            } else {
                _send(o.eth, own, o.refundTo);
            }
        }
        _send(!o.eth, other, o.refundTo);
        emit Refunded(key, o.eth ? own : other, o.eth ? other : own, shielded);
    }

    function _box(bytes32 key) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), key, BOX_INIT_HASH)))));
    }

    /// @dev Creates the box if it is not there, takes in what the chain owes it (TAC), and pulls what it holds of `eth ? ETH : TAC`.
    function _collect(bytes32 key, bool eth) internal returns (uint256 amount) {
        address box = _box(key);
        if (box.code.length == 0) new ShopBox{salt: key}();
        if (!eth && CHAIN != address(0)) {
            // only when the chain owes the box something (read so that no answer of the chain's can revert this); a failed withdraw
            // only means there is nothing more to take in from it
            (bool ok, uint256 owed) = _word(CHAIN, abi.encodeWithSelector(IShopChain.owed.selector, box));
            if (ok && owed != 0) try IShopChain(CHAIN).withdraw(box) {} catch {}
        }
        _pulling = true;
        amount = ShopBox(payable(box)).pull(eth ? address(0) : TAC);
        _pulling = false;
    }

    /// @dev ETH goes with a 100,000 gas stipend and, if the recipient will not take it that way, is forced to it (its receive code
    ///      then does not run): a `payTo` or `refundTo` that must react to ETH arriving is not a good one. TAC is a plain transfer.
    function _send(bool eth, uint256 amount, address to) internal {
        if (amount == 0) return;
        if (eth) SafeTransferLib.forceSafeTransferETH(to, amount);
        else SafeTransferLib.safeTransfer(TAC, to, amount);
    }

    /// @dev Into the pool as a deposit for `commit`, which the caller has fixed to exactly this amount; in public to `to` when
    ///      there is no commitment or the pool refuses the wrap (the deposit is refused whole, so nothing is left half done).
    ///      → whether it went into the pool.
    function _private(bool eth, uint256 amount, bytes32 commit, address to) internal returns (bool) {
        if (amount == 0) return false;
        if (commit != 0) {
            // a wrap that ran out of gas is not a refusal: it reverts this call, so a caller cannot starve the wrap into a public payment
            uint256 g = gasleft();
            if (eth) {
                try POOL.wrap{value: amount}(ETH_ASSET, amount, commit) {
                    return true;
                } catch {
                    if (gasleft() < g / 32) revert NotYet();
                }
            } else {
                try POOL.wrap(TAC_ASSET, amount, commit) {
                    return true;
                } catch {
                    if (gasleft() < g / 32) revert NotYet();
                }
            }
        }
        _send(eth, amount, to);
        return false;
    }
}
