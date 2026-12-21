// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2StableZap2, ICurveNg} from "../src/TacitV2StableZap2.sol";

interface IWETH9 {
    function deposit() external payable;
}

interface IERC20Like {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function nonces(address) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IQuoter2 {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams memory params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

interface IPermit2Domain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

/// @notice Live mainnet canary for TacitV2StableZap2, real funds: wraps a little ETH into DAI and USDC through Uniswap V3, buys USDe
///         (Curve USDe/DAI) and BOLD (Curve BOLD/USDC) from them, then deposits each into the live Starfish beta core through the
///         deployed TacitV2StableZap2, exactly as a wallet would (one Permit2 signature per leg).
contract CanaryStableZap2 is Script {
    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant ZAP2 = 0x0000000000028bA55dCfb437AeddE0Bd7aE7d5d2;
    address constant SWAP_ROUTER = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    address constant QUOTER = 0x61fFE014bA17989E743c5F6cB21bF9697530B21e;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant USDE = 0x4c9EDD5852cd905f086C759E8383e09bff1E68B3;
    address constant BOLD = 0x6440f144b7e50D6a8439336510312d2F54beB01D;
    address constant USDE_POOL = 0xF36a4BA50C603204c3FC6d2dA8b78A7b69CBC67d;
    address constant BOLD_POOL = 0xEFc6516323FbD28e80B85A497B65A86243a54B3E;

    uint256 public LEG = vm.envOr("CANARY_LEG_WEI", uint256(0.00025 ether));

    TacitBlocksV2 chain_ = TacitBlocksV2(payable(CHAIN_ADDR));
    TacitV2StableZap2 zap = TacitV2StableZap2(ZAP2);
    bytes32 daiAsset;
    address canary;
    uint256 key;
    uint256 bodies;

    function run() external {
        key = vm.envUint("CANARY_KEY");
        canary = vm.addr(key);
        daiAsset = chain_.DAI_ASSET();

        // Quotes before the broadcast (Quoter2 is not `view`).
        uint256 daiQuote = _quote(WETH, DAI, 3000, LEG);
        uint256 usdcQuote = _quote(WETH, USDC, 500, LEG);
        uint256 usdeQuote = ICurveNg(USDE_POOL).get_dy(1, 0, daiQuote);
        uint256 boldQuote = ICurveNg(BOLD_POOL).get_dy(1, 0, usdcQuote);
        console2.log("quotes: dai", daiQuote, "usde", usdeQuote);
        console2.log("quotes: usdc", usdcQuote, "bold", boldQuote);

        uint256 usdeBefore = IERC20Like(USDE).balanceOf(canary);
        uint256 boldBefore = IERC20Like(BOLD).balanceOf(canary);

        vm.startBroadcast(key);

        // USDe: ETH -> WETH -> DAI (Uniswap V3), DAI -> USDe (Curve), then the zap.
        IWETH9(WETH).deposit{value: LEG}();
        uint256 daiOut = _swap(WETH, DAI, 3000, LEG, daiQuote * 97 / 100);
        IERC20Like(DAI).approve(USDE_POOL, daiOut);
        ICurveNg(USDE_POOL).exchange(1, 0, daiOut, usdeQuote * 97 / 100);
        uint256 usdeOut = IERC20Like(USDE).balanceOf(canary) - usdeBefore;
        console2.log("got USDe", usdeOut);
        _depositViaPermit2(USDE, usdeOut, 1);

        // BOLD: ETH -> WETH -> USDC (Uniswap V3), USDC -> BOLD (Curve), then the zap.
        IWETH9(WETH).deposit{value: LEG}();
        uint256 usdcOut = _swap(WETH, USDC, 500, LEG, usdcQuote * 97 / 100);
        IERC20Like(USDC).approve(BOLD_POOL, usdcOut);
        ICurveNg(BOLD_POOL).exchange(1, 0, usdcOut, boldQuote * 97 / 100);
        uint256 boldOut = IERC20Like(BOLD).balanceOf(canary) - boldBefore;
        console2.log("got BOLD", boldOut);
        _depositViaPermit2(BOLD, boldOut, 2);

        vm.stopBroadcast();
    }

    function _quote(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) internal returns (uint256 out) {
        (out,,,) = IQuoter2(QUOTER).quoteExactInputSingle(
            IQuoter2.QuoteExactInputSingleParams(tokenIn, tokenOut, amountIn, fee, 0)
        );
    }

    function _swap(address tokenIn, address tokenOut, uint24 fee, uint256 amountIn, uint256 minOut)
        internal
        returns (uint256 out)
    {
        IERC20Like(tokenIn).approve(SWAP_ROUTER, amountIn);
        out = ISwapRouter02(SWAP_ROUTER).exactInputSingle(
            ISwapRouter02.ExactInputSingleParams(tokenIn, tokenOut, fee, canary, amountIn, minOut, 0)
        );
    }

    function _shareCountFor(uint256 amount) internal view returns (uint256) {
        (uint64 pool_, uint64 shares) = chain_.pools(daiAsset);
        uint256 v = 1e8;
        return (amount * (uint256(shares) + v)) / (uint256(pool_) + v);
    }

    function _body() internal returns (bytes32) {
        uint256 topBits = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
        return bytes32(uint256(keccak256(abi.encode("stable-zap2-canary", block.timestamp, ++bodies))) & ~topBits);
    }

    function _permit2Sig(address token, uint256 amountIn, uint256 nonce, uint256 deadline) internal view returns (bytes memory) {
        bytes32 permitted = keccak256(abi.encode(keccak256("TokenPermissions(address token,uint256 amount)"), token, amountIn));
        bytes32 data = keccak256(
            abi.encode(
                keccak256(
                    "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
                ),
                permitted, address(zap), nonce, deadline
            )
        );
        (uint8 v, bytes32 r, bytes32 s) =
            vm.sign(key, keccak256(abi.encodePacked("\x19\x01", IPermit2Domain(PERMIT2).DOMAIN_SEPARATOR(), data)));
        return abi.encodePacked(r, s, v);
    }

    function _depositViaPermit2(address token, uint256 amountIn, uint256 tag) internal {
        IERC20Like(token).approve(PERMIT2, type(uint256).max);
        uint256 dy = zap.quote(token, amountIn);
        uint256 minDy = dy * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shares = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 nonce = uint256(keccak256(abi.encode("stable-zap2-canary", token, block.timestamp))) >> 8;
        uint256 deadline = block.timestamp + 1800;
        zap.depositStableWithPermit2(
            TacitV2StableZap2.Deposit(daiAsset, shares, amount, body, canary), token, amountIn, minDy, nonce, deadline,
            _permit2Sig(token, amountIn, nonce, deadline)
        );
        console2.log("zap deposit leg", tag, "amount-units", amount);
    }
}
