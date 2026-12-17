// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

interface IStarfishChain {
    function DAI() external view returns (address);
    function WSTETH() external view returns (address);
    function DAI_ASSET() external view returns (bytes32);
    function WSTETH_ASSET() external view returns (bytes32);
    function TAC_ASSET() external view returns (bytes32);
    function tacToken() external view returns (address);
    function UNIT() external view returns (uint256);
    function deposit(bytes32 asset, uint256 shares, uint256 amount, bytes32 body, address refund) external payable;
}

interface IToken {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IZRouterSweep {
    function sweep(address token, uint256 id, uint256 amount, address to) external payable;
}

interface IPrecisionPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function hook() external view returns (address);
    function quoteTransition(address sender, address tokenIn, uint256 amountIn) external view returns (uint256, bool);
    function swapExactIn(address tokenIn, uint256 amountIn, uint256 minOut, address to) external payable returns (uint256);
}

interface ITacitAmm {
    function quoteSwap(bytes32 assetIn, bytes32 assetOut, uint32 feeBps, uint256 amountIn) external view returns (uint256);
    function swapPublic(bytes32 assetIn, bytes32 assetOut, uint32 feeBps, uint256 amountIn, uint256 minOut, uint64 deadline, address to)
        external payable returns (uint256);
}

/// @title TacitV2SwapZap2
/// @notice Deposits DAI, TAC or wstETH into TacitBlocksV2 (Starfish) paid for in ETH, in one transaction: ETH is swapped through
///         zRouter for the deposit's token, exactly the deposit goes to the chain, and unspent ETH and any token bought above
///         the deposit go back to the caller. The caller is the deposit's refund address: a deposit no block takes in is
///         reclaimed to it, in the deposit's token.
///
///         `route` is zRouter calldata, as zQuoter's `buildBestSwap` returns it for an exact-output ETH to token swap with this
///         contract as recipient. Only one swap call is taken (V2/Sushi, V3, V4, zAMM, or zRouter's exact wstETH mint), and its
///         recipient, direction and tokens are checked, so a route cannot be a multicall, a sweep or a call to any other venue
///         entry, and a zAMM route cannot name a hook. `msg.value` is the most the swap can spend, and it is the only bound on
///         price: the route is the caller's, so a route through a mispriced pool can spend up to all of `msg.value`. Callers
///         set it to the most they accept to pay.
///
///         TAC takes no zRouter calldata. It is bought from two venues fixed at deployment: the hookless ETH/TAC Precision pool
///         and the Tacit public AMM's ETH/TAC 0.30% pool. Its `route` is empty (all from the Precision pool) or one word, the
///         share of the ETH in basis points that goes to the AMM; venue, pair, fee tier and recipient are not the caller's to
///         choose. Both venues sell exact-input only, so the input is sized from their own quotes, never above msg.value, and
///         what is bought above the deposit goes back to the caller. TAC is refused once the chain's TAC token is no longer the
///         pool's.
///
///         Everything is accounted by balance change over the call. This contract holds nothing between calls and leaves no
///         allowance; ETH or tokens sent to it outside a call are not paid to anyone. No owner and no admin function.
contract TacitV2SwapZap2 {
    struct Deposit {
        bytes32 asset;
        uint256 shares;
        uint256 amount; // value units (UNIT base units each), as TacitBlocksV2.deposit takes it
        bytes32 body;
        address refund; // must be the caller
    }

    bytes4 internal constant SWAP_V2 = bytes4(keccak256("swapV2(address,bool,address,address,uint256,uint256,uint256)"));
    bytes4 internal constant SWAP_V3 = bytes4(keccak256("swapV3(address,bool,uint24,address,address,uint256,uint256,uint256)"));
    bytes4 internal constant SWAP_V4 =
        bytes4(keccak256("swapV4(address,bool,uint24,int24,address,address,uint256,uint256,uint256)"));
    bytes4 internal constant SWAP_VZ =
        bytes4(keccak256("swapVZ(address,bool,uint256,address,address,uint256,uint256,uint256,uint256,uint256)"));
    bytes4 internal constant EXACT_WSTETH = bytes4(keccak256("ethToExactWSTETH(address,uint256)"));

    IStarfishChain public immutable CHAIN;
    address public immutable ZROUTER;
    address public immutable DAI;
    address public immutable WSTETH;
    address public immutable TAC;
    IPrecisionPool public immutable TAC_POOL;
    ITacitAmm public immutable TAC_AMM;
    bytes32 internal constant CETH_ID = 0x3cba71e1114af183cdeacc6b8457a474d17529fd28704480ca799d0d03126f34;
    bytes32 internal constant TAC_ID = 0xf0bbe868af10c6c67652a99709bf32048d1aa7194efe3e9a1ef1bde43f94762b;
    uint32 internal constant AMM_FEE_BPS = 30;
    bytes32 internal immutable TAC_ASSET;
    bytes32 internal immutable DAI_ASSET;
    bytes32 internal immutable WSTETH_ASSET;
    uint256 public immutable UNIT;

    bool private transient locked;

    error BadTarget();
    error BadAsset(bytes32 asset);
    error BadRefund();
    error BadRoute();
    error Expired();
    error Short();
    error TokenCallFailed();
    error EthReturnFailed();
    error Reentered();

    constructor(IStarfishChain chain, address zRouter, IPrecisionPool tacPool, ITacitAmm tacAmm) {
        if (address(chain).code.length == 0 || zRouter.code.length == 0 || address(tacPool).code.length == 0 || address(tacAmm).code.length == 0) revert BadTarget();
        TAC_AMM = tacAmm;
        if (tacPool.token0() != address(0) || tacPool.hook() != address(0) || tacPool.token1() != chain.tacToken()) revert BadTarget();
        TAC_POOL = tacPool;
        TAC = tacPool.token1();
        TAC_ASSET = chain.TAC_ASSET();
        CHAIN = chain;
        ZROUTER = zRouter;
        DAI = chain.DAI();
        WSTETH = chain.WSTETH();
        DAI_ASSET = chain.DAI_ASSET();
        WSTETH_ASSET = chain.WSTETH_ASSET();
        UNIT = chain.UNIT();
    }

    /// @dev zRouter returns unspent ETH here during a swap.
    receive() external payable {}

    /// @notice The least ETH that buys `amount` base units of TAC now with `ammBps` of it sent to the Tacit AMM leg. For
    ///         quoting by eth_call: it searches, so it is not meant to be called in a transaction. Reverts `Short` if the venues
    ///         cannot sell that much.
    function tacCost(uint256 amount, uint256 ammBps) external view returns (uint256) {
        if (ammBps > 10_000) revert BadRoute();
        uint256 lo;
        uint256 hi = 1;
        while (!_tacEnough(hi, ammBps, amount)) {
            lo = hi;
            hi <<= 1;
            if (hi > type(uint96).max) revert Short();
        }
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) >> 1;
            if (_tacEnough(mid, ammBps, amount)) hi = mid;
            else lo = mid;
        }
        (uint256 out, bool room) = _tacQuote(hi, ammBps);
        if (!room || out < amount) revert Short();
        return hi;
    }

    /// @dev The AMM leg of `ethIn`: its share, floored to the AMM's ETH unit.
    function _ammPart(uint256 ethIn, uint256 ammBps) internal view returns (uint256) {
        return ethIn * ammBps / 10_000 / UNIT * UNIT;
    }

    function _tacQuote(uint256 ethIn, uint256 ammBps) internal view returns (uint256 out, bool room) {
        uint256 amm = _ammPart(ethIn, ammBps);
        room = true;
        if (ethIn > amm) (out, room) = TAC_POOL.quoteTransition(address(this), address(0), ethIn - amm);
        if (amm != 0) {
            try TAC_AMM.quoteSwap(CETH_ID, TAC_ID, AMM_FEE_BPS, amm) returns (uint256 o) {
                out += o;
            } catch {
                room = false;
            }
        }
    }

    /// @dev Monotone in `ethIn`: true once the output suffices or a venue's range is used up.
    function _tacEnough(uint256 ethIn, uint256 ammBps, uint256 amount) internal view returns (bool) {
        (uint256 out, bool room) = _tacQuote(ethIn, ammBps);
        return !room || out >= amount;
    }

    /// @dev Buys at least `base` TAC with as little of `maxIn` as a few quotes find. Output is concave in input, so scaling the
    ///      input by base/output still buys `base`; each candidate is quoted before it is taken. The legs take no minimum of
    ///      their own: the caller checks what arrived against `base`.
    function _buyTac(uint256 base, uint256 maxIn, uint256 ammBps) internal {
        if (base == 0 || maxIn == 0) revert Short();
        (uint256 out, bool room) = _tacQuote(maxIn, ammBps);
        if (!room || out < base) revert Short();
        uint256 ethIn = maxIn;
        for (uint256 i; i < 4 && out > base; ++i) {
            uint256 next = (ethIn * base + out - 1) / out;
            if (next >= ethIn) break;
            (uint256 o, bool r) = _tacQuote(next, ammBps);
            if (!r || o < base) break;
            (ethIn, out) = (next, o);
        }
        uint256 amm = _ammPart(ethIn, ammBps);
        if (ethIn > amm) TAC_POOL.swapExactIn{value: ethIn - amm}(address(0), ethIn - amm, 0, address(this));
        if (amm != 0) TAC_AMM.swapPublic{value: amm}(CETH_ID, TAC_ID, AMM_FEE_BPS, amm, 0, 0, address(this));
    }

    /// @notice Buys `d.amount` units of `d.asset` (DAI, TAC or wstETH) with at most msg.value through `route` and deposits them
    ///         for the caller. Reverts as a whole, swap included, if the swap costs more than msg.value or the chain refuses
    ///         the deposit (over the cap, a rate that moved, retired or frozen).
    function depositWithEth(Deposit calldata d, uint256 deadline, bytes calldata route) external payable {
        if (locked) revert Reentered();
        locked = true;
        if (block.timestamp > deadline) revert Expired();
        if (d.refund != msg.sender || msg.sender == address(this) || msg.sender == ZROUTER) revert BadRefund();
        address token;
        if (d.asset == DAI_ASSET) token = DAI;
        else if (d.asset == WSTETH_ASSET) token = WSTETH;
        else if (d.asset == TAC_ASSET && CHAIN.tacToken() == TAC) token = TAC;
        else revert BadAsset(d.asset);
        uint256 ammBps;
        if (token == TAC) {
            if (route.length == 32) {
                ammBps = uint256(bytes32(route));
                if (ammBps == 0 || ammBps > 10_000) revert BadRoute();
            } else if (route.length != 0) {
                revert BadRoute();
            }
        } else {
            _checkRoute(token, route);
        }

        uint256 ethBefore = address(this).balance - msg.value;
        uint256 tokenBefore = IToken(token).balanceOf(address(this));
        uint256 routerEthBefore = ZROUTER.balance;

        bool ok;
        if (token == TAC) {
            _buyTac(d.amount * UNIT, msg.value, ammBps);
        } else {
            bytes memory ret;
            (ok, ret) = ZROUTER.call{value: msg.value}(route);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(ret, 0x20), mload(ret))
                }
            }
        }

        uint256 got = IToken(token).balanceOf(address(this)) - tokenBefore;
        uint256 base = d.amount * UNIT;
        if (got < base) revert Short();

        _call(token, abi.encodeCall(IToken.approve, (address(CHAIN), base)));
        CHAIN.deposit(d.asset, d.shares, d.amount, d.body, d.refund);
        if (IToken(token).allowance(address(this), address(CHAIN)) != 0) {
            _call(token, abi.encodeCall(IToken.approve, (address(CHAIN), 0)));
        }
        if (got > base) _call(token, abi.encodeCall(IToken.transfer, (msg.sender, got - base)));

        // every accepted swap refunds its own unspent ETH; should one leave some in the router, it is taken back
        uint256 routerEth = ZROUTER.balance;
        if (routerEth > routerEthBefore) {
            IZRouterSweep(ZROUTER).sweep(address(0), 0, routerEth - routerEthBefore, address(this));
        }
        uint256 back = address(this).balance - ethBefore;
        if (back != 0) {
            assembly ("memory-safe") {
                ok := call(gas(), caller(), back, 0, 0, 0, 0)
            }
            if (!ok) revert EthReturnFailed();
        }
        locked = false;
    }

    /// @dev `route` must be one exact-output swap of ETH for `token`, paid to this contract. Argument words by entry:
    ///      V2: to, exactOut, tokenIn, tokenOut. V3 and zAMM: to, exactOut, fee, tokenIn, tokenOut.
    ///      V4: to, exactOut, fee, spacing, tokenIn, tokenOut. The wstETH mint: to, exactOut amount.
    function _checkRoute(address token, bytes calldata route) internal view {
        if (route.length < 68) revert BadRoute();
        bytes4 sel = bytes4(route[:4]);
        if (_word(route, 0) != uint160(address(this))) revert BadRoute();
        if (sel == EXACT_WSTETH) {
            if (token != WSTETH || route.length != 68) revert BadRoute();
            return;
        }
        uint256 k;
        if (sel == SWAP_V2 && route.length == 4 + 7 * 32) k = 2;
        else if (sel == SWAP_V3 && route.length == 4 + 8 * 32) k = 3;
        else if (sel == SWAP_V4 && route.length == 4 + 9 * 32) k = 4;
        else if (sel == SWAP_VZ && route.length == 4 + 10 * 32) k = 3;
        else revert BadRoute();
        if (_word(route, 1) != 1 || _word(route, k) != 0 || _word(route, k + 1) != uint160(token)) revert BadRoute();
        // zAMM: plain token pairs only, no ERC-6909 ids, and a plain fee (above 10000 the word is a hook that runs mid-swap)
        if (sel == SWAP_VZ && (_word(route, 2) > 10_000 || _word(route, 5) != 0 || _word(route, 6) != 0)) revert BadRoute();
    }

    function _word(bytes calldata data, uint256 i) internal pure returns (uint256) {
        return uint256(bytes32(data[4 + 32 * i:36 + 32 * i]));
    }

    function _call(address token, bytes memory data) internal {
        (bool ok, bytes memory ret) = token.call(data);
        if (!ok || (ret.length != 0 && !abi.decode(ret, (bool)))) revert TokenCallFailed();
    }
}
