// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitBlocksV2} from "../src/TacitBlocksV2.sol";
import {TacitV2StableZap} from "../src/TacitV2StableZap.sol";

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

/// @notice Live mainnet canary, real funds, no mocks or forks: wraps a little ETH into DAI, USDC, USDT and USDS
///         through Uniswap V3, then deposits each into the live Starfish beta core -- DAI directly, the other
///         three through the live, already-deployed TacitV2StableZap -- exactly as a wallet would.
contract CanaryStableZap is Script {
    address constant CHAIN_ADDR = 0x000000000000001a8f86d612db457d7c0252a282;
    address constant ZAP = 0x0000000000016243148c63Bf552735cb4C57c562;
    address constant SWAP_ROUTER = 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45;
    address constant QUOTER = 0x61fFE014bA17989E743c5F6cB21bF9697530B21e;
    address constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;
    address constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    address constant DAI = 0x6B175474E89094C44Da98b954EedeAC495271d0F;
    address constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;
    address constant USDS = 0xdC035D45d973E3EC169d2276DDab16f1e407384F;

    uint256 constant LEG = 0.0012 ether;

    TacitBlocksV2 chain_ = TacitBlocksV2(payable(CHAIN_ADDR));
    TacitV2StableZap zap = TacitV2StableZap(ZAP);
    bytes32 daiAsset;
    address canary;
    uint256 key;
    uint256 bodies;

    function run() external {
        key = vm.envUint("CANARY_KEY");
        canary = vm.addr(key);
        daiAsset = chain_.DAI_ASSET();

        uint256 daiQuote = _quote(WETH, DAI, 3000, LEG);
        uint256 usdcQuote = _quote(WETH, USDC, 500, LEG);
        uint256 usdtQuote = _quote(WETH, USDT, 3000, LEG);
        // Quoter2 is not `view` (it swaps-then-reverts to return its answer), so it must be called here, before
        // `vm.startBroadcast`, or forge would sign and send it as a real transaction that then reverts for real.
        // `daiQuote` stands in for `daiForUsds` below: both come from the same WETH->DAI leg at the same LEG size.
        uint256 usdsQuote = _quote(DAI, USDS, 3000, daiQuote);

        vm.startBroadcast(key);

        IWETH9(WETH).deposit{value: LEG}();
        uint256 daiOut = _swap(WETH, DAI, 3000, LEG, daiQuote * 97 / 100);
        console2.log("swapped", LEG, "wei ETH -> DAI got", daiOut);
        _depositDaiDirect(daiOut);

        IWETH9(WETH).deposit{value: LEG}();
        uint256 usdcOut = _swap(WETH, USDC, 500, LEG, usdcQuote * 97 / 100);
        console2.log("swapped", LEG, "wei ETH -> USDC got", usdcOut);
        _depositUsdcWithPermit(usdcOut);

        IWETH9(WETH).deposit{value: LEG}();
        uint256 usdtOut = _swap(WETH, USDT, 3000, LEG, usdtQuote * 97 / 100);
        console2.log("swapped", LEG, "wei ETH -> USDT got", usdtOut);
        _depositUsdtViaPermit2(usdtOut);

        IWETH9(WETH).deposit{value: LEG}();
        uint256 daiForUsds = _swap(WETH, DAI, 3000, LEG, daiQuote * 97 / 100);
        IERC20Like(DAI).approve(SWAP_ROUTER, daiForUsds);
        uint256 usdsOut = _swap(DAI, USDS, 3000, daiForUsds, usdsQuote * 97 / 100);
        console2.log("swapped", daiForUsds, "wei DAI -> USDS got", usdsOut);
        _depositUsdsViaPermit2(usdsOut);

        vm.stopBroadcast();
    }

    /// @dev A plain view-style quote, called before `vm.startBroadcast` so it never becomes a real transaction.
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

    /// The largest `shareCount` that `amount` buys without the chain's own `stale` check rejecting the deposit, at the
    /// live pool's current rate for DAI.
    function _shareCountFor(uint256 amount) internal view returns (uint256) {
        (uint64 pool_, uint64 shares) = chain_.pools(daiAsset);
        uint256 v = 1e8; // DAI's own `_virtual`
        return (amount * (uint256(shares) + v)) / (uint256(pool_) + v);
    }

    function _body() internal returns (bytes32) {
        uint256 topBits = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
        return bytes32(uint256(keccak256(abi.encode("stable-zap-canary", block.timestamp, ++bodies))) & ~topBits);
    }

    function _approveNoBool(address token, address spender, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("approve(address,uint256)", spender, amount));
        require(ok, "approve failed");
    }

    function _depositDaiDirect(uint256 daiOut) internal {
        uint256 amount = daiOut / chain_.UNIT();
        uint256 shares = _shareCountFor(amount);
        bytes32 body = _body();
        IERC20Like(DAI).approve(CHAIN_ADDR, amount * chain_.UNIT());
        chain_.deposit(daiAsset, shares, amount, body, canary);
        console2.log("DAI direct deposit: amount-units", amount);
    }

    function _depositUsdcWithPermit(uint256 amountIn) internal {
        uint256 dy = zap.quote(USDC, amountIn);
        uint256 minDy = dy * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shares = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 deadline = block.timestamp + 1800;
        bytes32 digest = keccak256(
            abi.encodePacked(
                "\x19\x01",
                IERC20Like(USDC).DOMAIN_SEPARATOR(),
                keccak256(
                    abi.encode(
                        keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                        canary, address(zap), amountIn, IERC20Like(USDC).nonces(canary), deadline
                    )
                )
            )
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        zap.depositUsdcWithPermit(
            TacitV2StableZap.Deposit(daiAsset, shares, amount, body, canary), amountIn, minDy, deadline, v, r, s
        );
        console2.log("USDC zap deposit: amount-units", amount);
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

    function _depositUsdtViaPermit2(uint256 amountIn) internal {
        _approveNoBool(USDT, PERMIT2, type(uint256).max);
        uint256 dy = zap.quote(USDT, amountIn);
        uint256 minDy = dy * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shares = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 nonce = uint256(keccak256("stable-zap-canary-usdt")) >> 8;
        uint256 deadline = block.timestamp + 1800;
        zap.depositStableWithPermit2(
            TacitV2StableZap.Deposit(daiAsset, shares, amount, body, canary), USDT, amountIn, minDy, nonce, deadline,
            _permit2Sig(USDT, amountIn, nonce, deadline)
        );
        console2.log("USDT zap deposit: amount-units", amount);
    }

    function _depositUsdsViaPermit2(uint256 amountIn) internal {
        IERC20Like(USDS).approve(PERMIT2, type(uint256).max);
        // This floor is for the zap's own internal USDS->DAI leg, the reverse of the swap above. Quoting that
        // reverse direction ahead of time would need `amountIn` itself, which only exists once the forward swap
        // has actually run inside this broadcast -- and Quoter2 can't be called here either, for the same reason
        // it had to move above `vm.startBroadcast`. DAI/USDS trade close to 1:1 and this leg is a few dollars, so
        // a flat 95% floor is wide enough never to revert here while still catching a badly broken pool.
        uint256 minDy = amountIn * 95 / 100;
        uint256 amount = (minDy / chain_.UNIT()) - 1;
        uint256 shares = _shareCountFor(amount);
        bytes32 body = _body();
        uint256 nonce = uint256(keccak256("stable-zap-canary-usds")) >> 8;
        uint256 deadline = block.timestamp + 1800;
        zap.depositStableWithPermit2(
            TacitV2StableZap.Deposit(daiAsset, shares, amount, body, canary), USDS, amountIn, minDy, nonce, deadline,
            _permit2Sig(USDS, amountIn, nonce, deadline)
        );
        console2.log("USDS zap deposit: amount-units", amount);
    }
}
