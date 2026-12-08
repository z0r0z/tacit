// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "solady/tokens/ERC20.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {IBlockVerifier, ITurns} from "../src/TacitBlocksV2.sol";

/// Mocks and signing helpers for the zap and box tests: their own, so these tests stand apart from the chain's.

interface IBalance {
    function balanceOf(address who) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
}

interface IDomain {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function nonces(address owner) external view returns (uint256);
}

/// The three signed approvals the zap takes, signed as a wallet signs them: EIP-2612, DAI's permit, and a Permit2 signature
/// transfer, each over the domain the token (or Permit2) reports.
abstract contract Signatures is Test {
    bytes32 internal constant PERMIT_TYPEHASH = keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)");
    bytes32 internal constant DAI_PERMIT_TYPEHASH = keccak256("Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)");
    bytes32 internal constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    bytes32 internal constant PERMIT_TRANSFER_FROM_TYPEHASH = keccak256(
        "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
    );

    function _permit2612(address token, uint256 pk, address spender, uint256 value, uint256 deadline)
        internal
        view
        returns (uint8, bytes32, bytes32)
    {
        address owner = vm.addr(pk);
        bytes32 inner = keccak256(abi.encode(PERMIT_TYPEHASH, owner, spender, value, IDomain(token).nonces(owner), deadline));
        return vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", IDomain(token).DOMAIN_SEPARATOR(), inner)));
    }

    function _daiPermit(address dai, uint256 pk, address spender, uint256 expiry)
        internal
        view
        returns (uint256 nonce, uint8 v, bytes32 r, bytes32 s)
    {
        address holder = vm.addr(pk);
        nonce = IDomain(dai).nonces(holder);
        bytes32 inner = keccak256(abi.encode(DAI_PERMIT_TYPEHASH, holder, spender, nonce, expiry, true));
        (v, r, s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", IDomain(dai).DOMAIN_SEPARATOR(), inner)));
    }

    function _permit2Sig(address permit2, uint256 pk, address token, uint256 amount, address spender, uint256 nonce, uint256 deadline)
        internal
        view
        returns (bytes memory)
    {
        bytes32 permitted = keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, token, amount));
        bytes32 inner = keccak256(abi.encode(PERMIT_TRANSFER_FROM_TYPEHASH, permitted, spender, nonce, deadline));
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, keccak256(abi.encodePacked("\x19\x01", IDomain(permit2).DOMAIN_SEPARATOR(), inner)));
        return abi.encodePacked(r, s, v);
    }
}

contract AcceptingVerifier is IBlockVerifier {
    function verify(bytes calldata, bytes calldata) external pure returns (bool) {
        return true;
    }
}

contract NoTurns is ITurns {
    function turn() external pure returns (address) {
        return address(0);
    }
}

/// An ERC-20 with EIP-2612 and Solady's standing Permit2 allowance, as TAC is.
contract PermitToken is ERC20 {
    string internal _name;
    string internal _symbol;

    constructor(string memory name_, string memory symbol_) {
        _name = name_;
        _symbol = symbol_;
    }

    function name() public view override returns (string memory) {
        return _name;
    }

    function symbol() public view override returns (string memory) {
        return _symbol;
    }

    function mint(address to, uint256 a) external {
        _mint(to, a);
    }
}

/// wstETH as the zap uses it: EIP-2612, and ETH sent to it minted as wstETH at `rate` stETH a wstETH, rounding down.
contract MockWstEth is PermitToken {
    uint256 public rate = 1.25e18;

    constructor() PermitToken("Wrapped liquid staked Ether 2.0", "wstETH") {}

    function setRate(uint256 r) external {
        rate = r;
    }

    receive() external payable {
        _mint(msg.sender, msg.value * 1e18 / rate);
    }

    function getStETHByWstETH(uint256 w) external view returns (uint256) {
        return w * rate / 1e18;
    }
}

/// DAI's permit and allowance rules: a permit allows all or nothing by the holder's nonce, and an allowance of all is never spent.
contract MockDai {
    bytes32 public constant PERMIT_TYPEHASH = keccak256("Permit(address holder,address spender,uint256 nonce,uint256 expiry,bool allowed)");
    bytes32 public immutable DOMAIN_SEPARATOR;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    mapping(address => uint256) public nonces;

    constructor() {
        DOMAIN_SEPARATOR = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("Dai Stablecoin"),
                keccak256("1"),
                block.chainid,
                address(this)
            )
        );
    }

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        return transferFrom(msg.sender, to, a);
    }

    function transferFrom(address f, address to, uint256 a) public returns (bool) {
        require(balanceOf[f] >= a, "Dai/insufficient-balance");
        if (f != msg.sender && allowance[f][msg.sender] != type(uint256).max) {
            require(allowance[f][msg.sender] >= a, "Dai/insufficient-allowance");
            allowance[f][msg.sender] -= a;
        }
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }

    function permit(address holder, address spender, uint256 nonce, uint256 expiry, bool allowed, uint8 v, bytes32 r, bytes32 s)
        external
    {
        bytes32 digest = keccak256(
            abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR, keccak256(abi.encode(PERMIT_TYPEHASH, holder, spender, nonce, expiry, allowed)))
        );
        require(holder != address(0), "Dai/invalid-address-0");
        require(holder == ecrecover(digest, v, r, s), "Dai/invalid-permit");
        require(expiry == 0 || block.timestamp <= expiry, "Dai/permit-expired");
        require(nonce == nonces[holder]++, "Dai/invalid-nonce");
        allowance[holder][spender] = allowed ? type(uint256).max : 0;
    }
}

/// Permit2's `permitTransferFrom` as the zap calls it: the owner's EIP-712 signature over the permit and its spender (the caller),
/// a nonce used once, a deadline, then a transferFrom of the owner's token. Placed at Permit2's address with `vm.etch`, so the domain
/// is computed from where it runs.
contract MockPermit2 {
    bytes32 internal constant TOKEN_PERMISSIONS_TYPEHASH = keccak256("TokenPermissions(address token,uint256 amount)");
    bytes32 internal constant PERMIT_TRANSFER_FROM_TYPEHASH = keccak256(
        "PermitTransferFrom(TokenPermissions permitted,address spender,uint256 nonce,uint256 deadline)TokenPermissions(address token,uint256 amount)"
    );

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

    mapping(address => mapping(uint256 => bool)) public used;

    error SignatureExpired();
    error InvalidAmount();
    error InvalidNonce();
    error InvalidSigner();

    function DOMAIN_SEPARATOR() public view returns (bytes32) {
        return keccak256(
            abi.encode(keccak256("EIP712Domain(string name,uint256 chainId,address verifyingContract)"), keccak256("Permit2"), block.chainid, address(this))
        );
    }

    function permitTransferFrom(
        PermitTransferFrom calldata permit,
        SignatureTransferDetails calldata details,
        address owner,
        bytes calldata signature
    ) external {
        if (block.timestamp > permit.deadline) revert SignatureExpired();
        if (details.requestedAmount > permit.permitted.amount) revert InvalidAmount();
        if (used[owner][permit.nonce]) revert InvalidNonce();
        used[owner][permit.nonce] = true;
        bytes32 hash = keccak256(
            abi.encode(
                PERMIT_TRANSFER_FROM_TYPEHASH,
                keccak256(abi.encode(TOKEN_PERMISSIONS_TYPEHASH, permit.permitted.token, permit.permitted.amount)),
                msg.sender,
                permit.nonce,
                permit.deadline
            )
        );
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", DOMAIN_SEPARATOR(), hash));
        if (signature.length != 65) revert InvalidSigner();
        (bytes32 r, bytes32 s) = abi.decode(signature[:64], (bytes32, bytes32));
        address signer = ecrecover(digest, uint8(signature[64]), r, s);
        if (signer == address(0) || signer != owner) revert InvalidSigner();
        SafeTransferLib.safeTransferFrom(permit.permitted.token, owner, details.to, details.requestedAmount);
    }
}

/// The live Tacit chain as a box sees it: exits credit `owed`, and anyone sends a credit on with `withdraw`.
contract MockLiveChain {
    address public immutable TAC;
    mapping(address => uint256) public owed;

    constructor(address tac) {
        TAC = tac;
    }

    /// What a landed exit does; the TAC behind it is minted here for the test.
    function credit(address to, uint256 amount) external {
        PermitToken(TAC).mint(address(this), amount);
        owed[to] += amount;
    }

    /// A live chain that cannot pay what it owes (an insolvent or drained pool): every withdrawal reverts while set.
    bool public broke;

    function setBroke(bool b) external {
        broke = b;
    }

    function withdraw(address to) external {
        require(!broke, "cannot pay");
        uint256 amount = owed[to];
        owed[to] = 0;
        SafeTransferLib.safeTransfer(TAC, to, amount);
    }
}

/// Pays ETH as the v1 pools pay a withdrawal: `forceSafeTransferETH`, to an address with or without code.
contract EthPayout {
    function pay(address to) external payable {
        SafeTransferLib.forceSafeTransferETH(to, msg.value);
    }
}
