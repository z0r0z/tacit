// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {PermitToken} from "./TacitV2PeripheryMocks.sol";

/// USDC as the zap sees it: EIP-2612 (real USDC has had it since 2023) and 6 decimals, otherwise an ordinary ERC20.
contract MockUsdc is PermitToken {
    constructor() PermitToken("USD Coin", "USDC") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }
}

/// USDT as it actually behaves: no permit, no bool returned from `approve`/`transfer`/`transferFrom` (so only a
/// SafeTransferLib-style caller can use it at all), and mainnet USDT's own guard against changing a non-zero allowance to a
/// different non-zero value without zeroing it first.
contract MockUsdt {
    string public constant name = "Tether USD";
    string public constant symbol = "USDT";
    uint8 public constant decimals = 6;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address spender, uint256 a) external {
        require(a == 0 || allowance[msg.sender][spender] == 0, "USDT: approve non-zero to non-zero");
        allowance[msg.sender][spender] = a;
    }

    function transfer(address to, uint256 a) external {
        _transfer(msg.sender, to, a);
    }

    function transferFrom(address f, address to, uint256 a) external {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) {
            require(al >= a, "USDT: insufficient allowance");
            allowance[f][msg.sender] = al - a;
        }
        _transfer(f, to, a);
    }

    function _transfer(address f, address to, uint256 a) internal {
        require(balanceOf[f] >= a, "USDT: insufficient balance");
        balanceOf[f] -= a;
        balanceOf[to] += a;
    }
}

/// USDS as the zap sees it: an ordinary 18-decimal, bool-returning ERC20 with no permit of its own — this zap only ever
/// takes it through Permit2.
contract MockUsds {
    string public constant name = "USDS Stablecoin";
    string public constant symbol = "USDS";
    uint8 public constant decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address spender, uint256 a) external returns (bool) {
        allowance[msg.sender][spender] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        _transfer(msg.sender, to, a);
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        uint256 al = allowance[f][msg.sender];
        if (al != type(uint256).max) {
            require(al >= a, "USDS: insufficient allowance");
            allowance[f][msg.sender] = al - a;
        }
        _transfer(f, to, a);
        return true;
    }

    function _transfer(address f, address to, uint256 a) internal {
        require(balanceOf[f] >= a, "USDS: insufficient balance");
        balanceOf[f] -= a;
        balanceOf[to] += a;
    }
}

/// Uniswap V3's swap callback, as `TacitV2StableZap` implements it: the interface `MockUniswapV3Pool` calls back on whoever
/// called `swap`, exactly as the real pool does.
interface IMockUniswapV3SwapCallback {
    function uniswapV3SwapCallback(int256 amount0Delta, int256 amount1Delta, bytes calldata data) external;
}

/// The one Uniswap V3 pool `TacitV2StableZap` swaps USDS through, as it uses it: `token0`/`token1` fixed at construction
/// (both 18 decimals here, so no scaling, unlike Curve's mock), a swap at `rateBps` (of 10,000, settable to try a worse
/// price), and the real pool's own order of operations — the output token is pushed to `recipient` first, then
/// `uniswapV3SwapCallback` is invoked on `msg.sender` (whoever called `swap`, never `recipient`) to collect the input, and
/// the pool's own balance of the input token is checked to have actually risen by the full amount before `swap` returns:
/// a callback that pays short, or that pays the wrong token, leaves this revert to catch it, exactly as the real pool would.
contract MockUniswapV3Pool {
    address public immutable token0;
    address public immutable token1;
    uint256 public rateBps = 9990; // a 0.1% all-in rate, standing in for the real pool's fee and concentrated-liquidity curve

    error NotPaid();

    constructor(address token0_, address token1_) {
        token0 = token0_;
        token1 = token1_;
    }

    function setRateBps(uint256 r) external {
        rateBps = r;
    }

    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1)
    {
        require(amountSpecified > 0, "mock: exact input only");
        uint256 amountIn = uint256(amountSpecified);
        uint256 amountOut = amountIn * rateBps / 10_000;
        address tokenIn = zeroForOne ? token0 : token1;
        address tokenOut = zeroForOne ? token1 : token0;

        uint256 beforeIn = _balanceOf(tokenIn, address(this));
        _push(tokenOut, recipient, amountOut);

        amount0 = zeroForOne ? int256(amountIn) : -int256(amountOut);
        amount1 = zeroForOne ? -int256(amountOut) : int256(amountIn);
        IMockUniswapV3SwapCallback(msg.sender).uniswapV3SwapCallback(amount0, amount1, data);

        if (_balanceOf(tokenIn, address(this)) < beforeIn + amountIn) revert NotPaid();
    }

    function _balanceOf(address token, address who) internal view returns (uint256 bal) {
        (, bytes memory ret) = token.staticcall(abi.encodeWithSignature("balanceOf(address)", who));
        bal = abi.decode(ret, (uint256));
    }

    function _push(address token, address to, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        require(ok, "push failed");
    }
}

/// Curve's 3pool, as `TacitV2StableZap` uses it: coin 0 (18 decimals) swaps for/from coins 1 and 2 (6 decimals each) at
/// `rateBps` (of 10,000; real exchange on mainnet, settable here to try a worse price), always reverting short of the
/// caller's own `minDy`, exactly as the real pool does. Liquidity is whatever it is minted; it holds nothing it did not
/// receive, and never more DAI than it was given.
contract MockCurve3Pool {
    address public immutable DAI;
    address public immutable USDC;
    address public immutable USDT;
    uint256 public rateBps = 9990; // a 0.1% all-in rate, standing in for the real pool's fee and amplification curve

    error SlippageTooHigh();

    constructor(address dai_, address usdc_, address usdt_) {
        DAI = dai_;
        USDC = usdc_;
        USDT = usdt_;
    }

    function setRateBps(uint256 r) external {
        rateBps = r;
    }

    function coins(uint256 i) external view returns (address) {
        if (i == 0) return DAI;
        if (i == 1) return USDC;
        if (i == 2) return USDT;
        revert();
    }

    function _token(int128 i) internal view returns (address) {
        if (i == 0) return DAI;
        if (i == 1) return USDC;
        if (i == 2) return USDT;
        revert();
    }

    function _scaleUp(int128 i) internal pure returns (uint256) {
        return i == 0 ? 1 : 1e12; // 6 decimals to 18
    }

    function get_dy(int128 i, int128 j, uint256 dx) public view returns (uint256) {
        uint256 inUnits = dx * _scaleUp(i);
        uint256 outUnits = inUnits * rateBps / 10_000;
        return j == 0 ? outUnits : outUnits / _scaleUp(j);
    }

    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external {
        uint256 dy = get_dy(i, j, dx);
        if (dy < minDy) revert SlippageTooHigh(); // the real pool's own floor: short of it, this call (and the whole tx) reverts
        _pull(_token(i), msg.sender, dx);
        _push(_token(j), msg.sender, dy);
    }

    function _pull(address token, address from, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("transferFrom(address,address,uint256)", from, address(this), amount));
        require(ok, "pull failed");
    }

    function _push(address token, address to, uint256 amount) internal {
        (bool ok,) = token.call(abi.encodeWithSignature("transfer(address,uint256)", to, amount));
        require(ok, "push failed");
    }
}
