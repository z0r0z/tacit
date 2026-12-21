// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// An ordinary 18-decimal, bool-returning ERC20 (what USDe and BOLD are to this zap): no permit, taken only through Permit2.
contract MockStable18 {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    constructor(string memory n, string memory s) {
        name = n;
        symbol = s;
    }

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
            require(al >= a, "ERC20: insufficient allowance");
            allowance[f][msg.sender] = al - a;
        }
        _transfer(f, to, a);
        return true;
    }

    function _transfer(address f, address to, uint256 a) internal {
        require(balanceOf[f] >= a, "ERC20: insufficient balance");
        balanceOf[f] -= a;
        balanceOf[to] += a;
    }
}

/// A Curve stable-ng pool of two coins, as `TacitV2StableZap2` uses it: `exchange(i, j, dx, minDy)` pays its caller, always
/// reverting short of `minDy` (unless `ignoreFloor`, a hostile pool), at `rateBps` (of 10,000) and scaled between the two
/// coins' own decimals. `hook` is an optional call made mid-swap, standing in for a malicious token or pool re-entering.
contract MockCurveNg {
    address public immutable C0;
    address public immutable C1;
    uint256 public immutable D0;
    uint256 public immutable D1;
    uint256 public rateBps = 9990;
    bool public ignoreFloor;
    uint256 public shortBps; // a hostile pool paying this many basis points less than it quoted (only with `ignoreFloor`)
    address public hookTarget;
    bytes public hookData;

    error SlippageTooHigh();

    constructor(address c0, address c1, uint256 d0, uint256 d1) {
        C0 = c0;
        C1 = c1;
        D0 = d0;
        D1 = d1;
    }

    function setRateBps(uint256 r) external {
        rateBps = r;
    }

    function setHostile(bool ignore, uint256 short_) external {
        ignoreFloor = ignore;
        shortBps = short_;
    }

    function setHook(address target, bytes calldata data) external {
        hookTarget = target;
        hookData = data;
    }

    function coins(uint256 i) external view returns (address) {
        if (i == 0) return C0;
        if (i == 1) return C1;
        revert();
    }

    function get_dy(int128 i, int128 j, uint256 dx) public view returns (uint256) {
        uint256 dIn = i == 0 ? D0 : D1;
        uint256 dOut = j == 0 ? D0 : D1;
        return dx * rateBps * (10 ** dOut) / (10_000 * (10 ** dIn));
    }

    function exchange(int128 i, int128 j, uint256 dx, uint256 minDy) external {
        uint256 dy = get_dy(i, j, dx);
        if (ignoreFloor) dy = dy * (10_000 - shortBps) / 10_000;
        else if (dy < minDy) revert SlippageTooHigh();
        _call(i == 0 ? C0 : C1, abi.encodeWithSignature("transferFrom(address,address,uint256)", msg.sender, address(this), dx));
        if (hookTarget != address(0)) {
            (bool ok, bytes memory r) = hookTarget.call(hookData);
            if (!ok) {
                assembly ("memory-safe") {
                    revert(add(r, 0x20), mload(r))
                }
            }
        }
        _call(j == 0 ? C0 : C1, abi.encodeWithSignature("transfer(address,uint256)", msg.sender, dy));
    }

    function _call(address token, bytes memory data) internal {
        (bool ok,) = token.call(data);
        require(ok, "token call failed");
    }
}
