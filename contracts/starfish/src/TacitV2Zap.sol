// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {TacitBlocksV2} from "./TacitBlocksV2.sol";

/// @notice EIP-2612's permit, which TAC (the live token and the one `switchTac` makes) and wstETH have.
interface IERC2612 {
    function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external;
}

/// @notice DAI's own permit: by the holder's nonce, allowing all or nothing.
interface IDaiPermit {
    function permit(address holder, address spender, uint256 nonce, uint256 expiry, bool allowed, uint8 v, bytes32 r, bytes32 s)
        external;
}

interface IERC20Allowance {
    function allowance(address owner, address spender) external view returns (uint256);
}

/// @notice Permit2's signature transfers: a one-time signed pull, with no standing allowance in Permit2.
interface ISignatureTransfer {
    struct TokenPermissions {
        address token;
        uint256 amount;
    }

    struct PermitTransferFrom {
        TokenPermissions permitted;
        uint256 nonce;
        uint256 deadline;
    }

    struct SignatureTransferDetails {
        address to;
        uint256 requestedAmount;
    }

    function permitTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata transferDetails,
        address owner,
        bytes calldata signature
    ) external;
}

/// @notice wstETH's price in stETH, which is ETH one for one. ETH sent to wstETH itself is staked with Lido and the wstETH minted to the
/// sender.
interface IWstEth {
    function getStETHByWstETH(uint256 wstEthAmount) external view returns (uint256);
}

/// @title TacitV2Zap
/// @notice Deposits into TacitBlocksV2 in one transaction, with a signature in place of an approval: the wallet's prepared deposit
///         (`deposit(asset, shares, amount, body, refund)`'s arguments, the body naming the spend that takes it in) and one
///         signed approval of exactly what it costs, by EIP-2612 (TAC, wstETH), DAI's own permit, or a Permit2 signature
///         transfer (any of the chain's tokens); or ETH, staked and wrapped by wstETH into exactly the deposit's wstETH, what is
///         minted above it going to the deposit's refund address. An ETH deposit is the chain's own `deposit`, one transaction
///         already.
///
///         A permit is tried and then the allowance checked, so a permit someone else submitted first still lets the deposit
///         through, and one that never came stops it with `NotAllowed`. The zap takes tokens only from the caller, holds nothing
///         between calls (each deposit moves exactly what it costs, from the caller to the chain), and allows the chain exactly
///         the deposit, which the chain's pull spends to zero. It chooses nothing: the deposit is the wallet's, and a reclaim
///         goes to its refund address. No owner and no admin function.
contract TacitV2Zap {
    /// @notice A deposit as the wallet prepares it: `deposit(asset, shares, amount, body, refund)` on the chain, `amount` in
    ///         value units (1e-8 of the asset's token).
    struct Deposit {
        bytes32 asset;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
    }

    /// @notice The chain every deposit goes to.
    TacitBlocksV2 public immutable CHAIN;
    /// @notice Permit2, for signature transfers.
    ISignatureTransfer public immutable PERMIT2;
    /// @notice DAI and wstETH, as the chain holds them.
    address public immutable DAI;
    address public immutable WSTETH;
    bytes32 internal immutable WSTETH_ASSET;
    /// @notice One value unit in base units (the chain's).
    uint256 public immutable UNIT;

    bool private transient locked;

    error BadTarget();
    error BadAsset(bytes32 asset);
    error NotAToken();
    error NotAllowed();
    error ShortWsteth();
    error BadRefund();
    error Reentered();

    modifier nonReentrant() {
        if (locked) revert Reentered();
        locked = true;
        _;
        locked = false;
    }

    /// @param chain The TacitBlocksV2 deposits go to; its tokens and unit are read from it once.
    /// @param permit2 Permit2's address (the same on every chain).
    constructor(TacitBlocksV2 chain, address permit2) {
        if (address(chain).code.length == 0 || permit2.code.length == 0) revert BadTarget();
        CHAIN = chain;
        PERMIT2 = ISignatureTransfer(permit2);
        DAI = chain.DAI();
        WSTETH = chain.WSTETH();
        WSTETH_ASSET = chain.WSTETH_ASSET();
        UNIT = chain.UNIT();
    }

    /// @notice Deposits `d`, pulling what it costs (`d.amount` units of its token) from the caller with an EIP-2612 permit of
    ///         exactly that to this zap. A permit that fails (one already submitted, or none signed) is passed over, and the
    ///         deposit goes through if the caller's allowance here covers it.
    function depositWithPermit(Deposit calldata d, uint256 deadline, uint8 v, bytes32 r, bytes32 s) external nonReentrant {
        (address token, uint256 base) = _costOf(d);
        try IERC2612(token).permit(msg.sender, address(this), base, deadline, v, r, s) {} catch {}
        _pull(token, base);
        _deposit(token, d, base);
    }

    /// @notice Deposits `d` of DAI with DAI's own permit to this zap (`allowed` true). DAI's permit allows all of the holder's DAI,
    ///         and this zap pulls only from its caller, so only the holder can spend that allowance, and only on its own deposits.
    ///         A permit that fails is passed over, as in `depositWithPermit`.
    function depositWithDaiPermit(Deposit calldata d, uint256 nonce, uint256 expiry, uint8 v, bytes32 r, bytes32 s)
        external
        nonReentrant
    {
        (address token, uint256 base) = _costOf(d);
        if (token != DAI) revert BadAsset(d.asset);
        try IDaiPermit(token).permit(msg.sender, address(this), nonce, expiry, true, v, r, s) {} catch {}
        _pull(token, base);
        _deposit(token, d, base);
    }

    /// @notice Deposits `d`, taking exactly what it costs from the caller through a Permit2 `PermitTransferFrom` the caller signed
    ///         for this zap as spender (any of the chain's tokens; Permit2 needs the token's approval once, which TAC gives it
    ///         already). The signature is spent by this one call: it names this zap, and the zap pulls for its caller alone.
    function depositWithPermit2(Deposit calldata d, uint256 nonce, uint256 deadline, bytes calldata signature) external nonReentrant {
        (address token, uint256 base) = _costOf(d);
        PERMIT2.permitTransferFrom(
            ISignatureTransfer.PermitTransferFrom(ISignatureTransfer.TokenPermissions(token, base), nonce, deadline),
            ISignatureTransfer.SignatureTransferDetails(address(this), base),
            msg.sender,
            signature
        );
        _deposit(token, d, base);
    }

    /// @notice Deposits `d` of wstETH from ETH: the whole msg.value is staked and wrapped by wstETH itself, exactly `d.amount`
    ///         units of what it mints are deposited, and the rest goes to `d.refund`. The amount is fixed beforehand (the spend's
    ///         body commits to it), so msg.value must buy at least that much (`wstethCost`).
    function depositEthAsWsteth(Deposit calldata d) external payable nonReentrant {
        if (d.asset != WSTETH_ASSET) revert BadAsset(d.asset);
        uint256 base = d.amount * UNIT;
        uint256 before = SafeTransferLib.balanceOf(WSTETH, address(this));
        SafeTransferLib.safeTransferETH(WSTETH, msg.value);
        uint256 got = SafeTransferLib.balanceOf(WSTETH, address(this)) - before;
        if (got < base) revert ShortWsteth();
        _deposit(WSTETH, d, base);
        if (got > base) SafeTransferLib.safeTransfer(WSTETH, d.refund, got - base);
    }

    /// @notice The least ETH `depositEthAsWsteth` takes for a deposit of `amount` value units of wstETH now: one wei above wstETH's
    ///         own price, as Lido's share count rounds down. The rate moves when Lido's oracle reports, so a wallet sends a little
    ///         more, and the rest comes back to the refund address as wstETH.
    function wstethCost(uint256 amount) external view returns (uint256) {
        return IWstEth(WSTETH).getStETHByWstETH(amount * UNIT) + 1;
    }

    /// @dev The token `d` moves in and what it costs, in base units. ETH has no token: the chain takes it directly.
    function _costOf(Deposit calldata d) internal view returns (address token, uint256 base) {
        token = CHAIN.tokenOf(d.asset);
        if (token == address(0)) revert NotAToken();
        base = d.amount * UNIT;
    }

    /// @dev Takes `base` of `token` from the caller, once its allowance here covers it (a permit tried just before may have
    ///      failed because it was already used, which leaves its allowance).
    function _pull(address token, uint256 base) internal {
        if (IERC20Allowance(token).allowance(msg.sender, address(this)) < base) revert NotAllowed();
        SafeTransferLib.safeTransferFrom(token, msg.sender, address(this), base);
    }

    /// @dev Makes deposit `d` with `base` of `token` held here: the chain is allowed exactly `base` and pulls it, and an allowance a
    ///      token leaves standing after a pull is cleared. Not refunded to this zap, which could not pass a reclaim on.
    function _deposit(address token, Deposit calldata d, uint256 base) internal {
        if (d.refund == address(this)) revert BadRefund();
        SafeTransferLib.safeApprove(token, address(CHAIN), base);
        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);
        if (IERC20Allowance(token).allowance(address(this), address(CHAIN)) != 0) SafeTransferLib.safeApprove(token, address(CHAIN), 0);
    }
}
