// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {ERC20} from "solady/tokens/ERC20.sol";

/// An 18-decimal token anyone can mint (stands in for txBTC: 1 sat = 1e10 base units).
contract MockToken is ERC20 {
    function name() public pure override returns (string memory) {
        return "Mock txBTC";
    }

    function symbol() public pure override returns (string memory) {
        return "mtxBTC";
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// Takes 1% of every transfer (the pool must refuse it: not all of a shield arrives).
contract FeeToken is ERC20 {
    function name() public pure override returns (string memory) {
        return "Fee";
    }

    function symbol() public pure override returns (string memory) {
        return "FEE";
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function _afterTokenTransfer(address from, address to, uint256 amount) internal override {
        if (from != address(0) && to != address(0) && amount >= 100) _burn(to, amount / 100);
    }
}

/// A public venue with a settable price: ETH <-> MockToken at `rate` token base units per wei (scaled by 1e18).
contract MockVenue {
    MockToken public immutable token;
    uint256 public rate; // token base units per 1e18 wei
    bool public keepSome; // take less input than offered (exact-in broken)

    constructor(MockToken token_) {
        token = token_;
    }

    function setRate(uint256 r) external {
        rate = r;
    }

    function setKeepSome(bool k) external {
        keepSome = k;
    }

    function ethForToken() external payable {
        uint256 value = msg.value;
        if (keepSome) {
            value -= 1;
            (bool ok,) = msg.sender.call{value: 1}("");
            require(ok);
        }
        token.mint(msg.sender, value * rate / 1e18);
    }

    function tokenForEth(uint256 amountIn) external {
        token.transferFrom(msg.sender, address(this), amountIn);
        (bool ok,) = msg.sender.call{value: amountIn * 1e18 / rate}("");
        require(ok);
    }

    receive() external payable {}
}

/// A verifier that answers what it is told (for stateful fuzzing of the pool's own checks, never for proofs).
contract FlagVerifier {
    bool public answer = true;

    function set(bool a) external {
        answer = a;
    }

    function verifyProof(bytes calldata, uint256[8] calldata) external view returns (bool) {
        return answer;
    }
}

/// A recipient that refuses ETH.
contract RefusesEth {
    receive() external payable {
        revert("no");
    }
}

/// txBTC as PraxisPool issues it: 18 decimals, minted and burned only by its pool.
contract MockPraxisToken is ERC20 {
    address public immutable minter = msg.sender;

    function name() public pure override returns (string memory) {
        return "Mock txBTC";
    }

    function symbol() public pure override returns (string memory) {
        return "txBTC";
    }

    function mint(address to, uint256 amount) external {
        require(msg.sender == minter, "minter");
        _mint(to, amount);
    }

    function burn(address from, uint256 amount) external {
        require(msg.sender == minter, "minter");
        _burn(from, amount);
    }
}

/// PraxisLocks without Bitcoin: `claim` takes the reserver's word for a payment of `sats`.
contract MockPraxisLocks {
    struct Lock {
        address holder;
        uint64 sats;
        address reserver;
        bytes32 deposit;
        bytes32 redeemKey;
    }

    mapping(bytes32 => Lock) public locks;

    function reserve(bytes32 k) external {
        require(locks[k].reserver == address(0), "Taken");
        locks[k].reserver = msg.sender;
    }

    function claim(bytes32 k, uint64 sats) external {
        Lock storage l = locks[k];
        require(l.reserver == msg.sender, "NotReserver");
        require(l.deposit == 0, "AlreadyClaimed");
        l.holder = msg.sender;
        l.sats = sats;
        l.deposit = keccak256(abi.encode(k, sats));
    }

    function burn(bytes32 k, bytes32 redeemKey) external {
        Lock storage l = locks[k];
        require(l.holder == msg.sender, "NotHolder");
        require(redeemKey != 0, "Zero");
        l.holder = address(0);
        l.redeemKey = redeemKey;
    }
}

/// PraxisPool's pay-first deposit / redeem (praxis/sol/src/PraxisPool.sol) over MockPraxisLocks, with the same fields:
/// `height` stands in for the sats the payment carried and `rawTx` is `abi.encode(to, ref, salt)`, the account and the
/// 32-byte reference its OP_RETURN names (and anything else making the payment its own). The payment's id is
/// `keccak256(abi.encode(keccak256(rawTx), vout))`, shown once. A lock takes ONE payment of exactly `size` satoshis
/// (`WrongAmount` otherwise, `AlreadyPaid` for a second), which mints `size * UNIT_SCALE` to the account it names, so
/// `mintedOn` of a lock is `size * UNIT_SCALE` or zero; `redeem` burns that.
contract MockPraxisPool {
    uint256 public constant UNIT_SCALE = 1e10;
    MockPraxisLocks public immutable locks;
    MockPraxisToken public immutable token;
    uint64 public immutable size;
    struct Payment {
        address to;
        uint64 sats;
        bytes32 ref;
    }

    mapping(bytes32 => Payment) public paymentOf;
    mapping(bytes32 => uint256) public mintedOn;

    constructor(uint64 size_) {
        size = size_;
        locks = new MockPraxisLocks();
        token = new MockPraxisToken();
    }

    function list(bytes32 k) external {
        locks.reserve(k);
    }

    function _listed(bytes32 k) internal view returns (bool) {
        (,, address reserver,,) = locks.locks(k);
        return reserver == address(this);
    }

    function deposit(
        bytes32 k,
        bytes calldata,
        bytes calldata,
        uint256 height,
        bytes calldata rawTx,
        bytes32[] calldata,
        uint256,
        uint256 vout
    ) external returns (bytes32) {
        return _pay(k, height, rawTx, vout);
    }

    function _pay(bytes32 k, uint256 height, bytes memory rawTx, uint256 vout) internal returns (bytes32 paymentId) {
        require(_listed(k), "NotListed");
        (,,, bytes32 claimed, bytes32 redeemKey) = locks.locks(k);
        require(redeemKey == 0, "AlreadyRedeemed");
        (address to, bytes32 ref,) = abi.decode(rawTx, (address, bytes32, uint256));
        paymentId = keccak256(abi.encode(keccak256(rawTx), vout));
        require(paymentOf[paymentId].to == address(0), "AlreadyShown");
        require(to != address(0), "NoMint");
        require(mintedOn[k] == 0, "AlreadyPaid");
        require(height == size, "WrongAmount");
        paymentOf[paymentId] = Payment(to, uint64(height), ref);
        // the one payment is the lock's claim
        if (claimed == 0) locks.claim(k, uint64(height));
        mintedOn[k] = height * UNIT_SCALE;
        token.mint(to, height * UNIT_SCALE);
    }

    /// NOT a PraxisPool path: stands in for a pool that broke its own one-payment rule, so a test can show that the adapter's own
    /// balance check still refuses a redeem that would burn more than one lock's worth.
    function forceMint(bytes32 k, address to, uint256 amount) external {
        mintedOn[k] += amount;
        token.mint(to, amount);
    }

    function redeem(bytes32 k, bytes32 redeemKey) external {
        require(_listed(k), "NotListed");
        uint256 amount = mintedOn[k];
        require(amount != 0, "NotPaid");
        // a second redeem of one lock: PraxisLocks refuses the second key
        token.burn(msg.sender, amount);
        locks.burn(k, redeemKey);
        mintedOn[k] = 0;
    }
}

/// TacitBlocksV2.deposit's checks and accounting (origin/starfish-spec contracts/starfish/src/TacitBlocksV2.sol:687-713),
/// with the share pools left at genesis (pool = shares = 0, so a deposit is stale when amount < shareCount) and caps,
/// freeze and retirement settable.
contract MockTacitBlocksV2 {
    uint256 public constant UNIT = 1e10;
    uint256 internal constant BODY_TOP_BITS = 0xc0000000c0000000c0000000c0000000c0000000c0000000c0000000c0000000;
    bytes32 public constant ETH_ASSET = bytes32(uint256(1));
    address public immutable TAC;
    address public immutable DAI;
    address public immutable WSTETH;
    bool public frozen;
    address public successor;
    mapping(bytes32 => uint256) public capOf; // units
    mapping(bytes32 => uint256) public inChain;
    mapping(bytes32 => uint256) public pendingIn;
    mapping(bytes32 => address) public pendingRefund;

    event Deposited(bytes32 indexed asset, uint256 shares, uint256 amount, bytes32 body, address refund, address indexed from);

    constructor(address tac, address dai, address wsteth) {
        TAC = tac;
        DAI = dai;
        WSTETH = wsteth;
        for (uint256 a = 1; a <= 4; ++a) {
            capOf[bytes32(a)] = type(uint64).max;
        }
    }

    function setCap(bytes32 asset, uint256 units) external {
        capOf[asset] = units;
    }

    function setFrozen(bool f) external {
        frozen = f;
    }

    function setSuccessor(address s) external {
        successor = s;
    }

    function tokenOf(bytes32 asset) public view returns (address) {
        if (asset == ETH_ASSET) return address(0);
        if (asset == bytes32(uint256(2))) return TAC;
        if (asset == bytes32(uint256(3))) return DAI;
        if (asset == bytes32(uint256(4))) return WSTETH;
        revert("BadAsset");
    }

    function depositKey(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund)
        public
        pure
        returns (bytes32)
    {
        require(asset != 0 && uint256(asset) <= 4, "BadAsset");
        require(amount != 0 && amount <= type(uint64).max && shareCount != 0 && shareCount <= type(uint64).max, "BadValue");
        require(uint256(body) & BODY_TOP_BITS == 0, "BadBody");
        return keccak256(abi.encode(asset, shareCount, body, amount, refund));
    }

    function deposit(bytes32 asset, uint256 shareCount, uint256 amount, bytes32 body, address refund) external payable {
        require(!frozen, "Frozen");
        require(successor == address(0), "Retired");
        require(refund != address(0) && refund != address(this) && refund != TAC && refund != DAI && refund != WSTETH, "BadAddress");
        bytes32 key = depositKey(asset, shareCount, amount, body, refund);
        require(pendingRefund[key] == address(0), "DepositPending");
        require(amount >= shareCount, "BadValue"); // stale at the genesis rate
        require(inChain[asset] + pendingIn[asset] + amount <= capOf[asset], "OverCap"); // as V2: held + pendingIn + amount
        uint256 base = amount * UNIT;
        address token = tokenOf(asset);
        if (token == address(0)) {
            require(msg.value == base, "BadValue");
        } else {
            require(msg.value == 0, "BadValue");
            uint256 before = ERC20(token).balanceOf(address(this));
            ERC20(token).transferFrom(msg.sender, address(this), base);
            require(ERC20(token).balanceOf(address(this)) - before == base, "BadValue");
        }
        pendingIn[asset] += amount;
        pendingRefund[key] = refund;
        emit Deposited(asset, shareCount, amount, body, refund, msg.sender);
    }
}
