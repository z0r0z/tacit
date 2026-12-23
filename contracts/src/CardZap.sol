// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";

/// The parts of TacitShop (contracts/src/TacitShop.sol) a zap uses: the listing it sells by, and a buy paid in TAC.
interface ICardShop {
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
    }

    function buyWithTac(Listing calldata l, bytes calldata sig, address recipient, uint256 permitDeadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// @title CardZap: pays for a TacitShop card with ETH, in one transaction
/// @notice For a card listed for TAC: a buyer who holds ETH sends it here with zRouter's own calldata for a swap into TAC (the legs the site's swap builds, with this
///         contract as the one the TAC is paid to). When the swap is done this contract buys the card with that TAC, the card going to the address the buyer names, and
///         sends back whatever is left: TAC the swap paid beyond the price, and any ETH the router did not use. Nothing is ever kept here, and there is no owner, no
///         setting and nothing to approve: it holds nothing between transactions and takes no token from anyone. It calls the router and the shop it was built with,
///         TAC, and the buyer it pays back. If the swap pays less than the price, or the shop refuses the purchase, everything reverts and the buyer keeps the ETH.
///         Send nothing here except through `buyWithEth`: whatever sits here when a purchase ends goes back to whoever made that purchase.
/// @dev    It has no fallback and answers no ERC-1271 call, and must stay that way: TAC gives Permit2 an unlimited allowance on every address, so a contract that held TAC
///         and approved signatures it should not would be emptied by one bad signature. A purchase runs the card's collection's own code (its transfer) while this
///         contract holds the swap's TAC: the guard here, and the shop's own, make any call back into either revert the whole purchase.
contract CardZap is ReentrancyGuard {
    using SafeTransferLib for address;

    address public immutable ZROUTER;
    address public immutable TAC;
    address public immutable SHOP;

    /// The card would go to this contract, the router or the shop, none of which can move it on.
    error BadRecipient();
    /// The listing has no TAC price: pay its ETH price at the shop itself.
    error NoTacPrice();

    constructor(address zrouter, address tac, address shop) {
        ZROUTER = zrouter;
        TAC = tac;
        SHOP = shop;
    }

    /// The router sends back ETH it did not use.
    receive() external payable {}

    /// `swapData` is the call to the router that turns the ETH sent here into at least the listing's TAC price, paid to this contract; `l` and `sig` are the listing
    /// as the seller signed it, and `to` where the card goes.
    function buyWithEth(bytes calldata swapData, ICardShop.Listing calldata l, bytes calldata sig, address to) external payable nonReentrant {
        if (to == address(this) || to == ZROUTER || to == SHOP) revert BadRecipient();
        uint256 price = l.priceTac;
        if (price == 0) revert NoTacPrice();
        (bool ok, bytes memory ret) = ZROUTER.call{value: msg.value}(swapData);
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(ret, 0x20), mload(ret))
            }
        }
        TAC.safeApprove(SHOP, price);
        ICardShop(SHOP).buyWithTac(l, sig, to, 0, 0, bytes32(0), bytes32(0));
        TAC.safeApprove(SHOP, 0);
        uint256 left = TAC.balanceOf(address(this));
        if (left != 0) TAC.safeTransfer(msg.sender, left);
        left = address(this).balance;
        if (left != 0) msg.sender.safeTransferETH(left);
    }
}
