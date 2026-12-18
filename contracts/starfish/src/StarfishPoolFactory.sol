// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {StarfishPool} from "./StarfishPool.sol";
import {StarfishBoxes} from "./StarfishBoxes.sol";

/// @title StarfishPoolFactory
/// @notice Anyone may open the pool (and its deposit boxes) for an asset: one pool per asset, each with its own funds
///         and anonymity set. ETH is address(0). Every pool gets the factory's fixed verifier set, governance and empty
///         root. Rebasing tokens break a pool's accounting (use their wrapped form, e.g. wstETH, not stETH);
///         fee-on-transfer tokens are refused at deposit.
contract StarfishPoolFactory {
    address public immutable GOVERNANCE;
    bytes32 public immutable EMPTY_ROOT;
    address[] internal _verifiers;

    event PoolCreated(address indexed asset, address pool, address boxes);

    error Exists();

    constructor(address[] memory verifiers_, address governance_, bytes32 emptyRoot_) {
        _verifiers = verifiers_;
        GOVERNANCE = governance_;
        EMPTY_ROOT = emptyRoot_;
    }

    /// @notice The verifier set every pool from this factory is fixed to.
    function verifiers() external view returns (address[] memory) {
        return _verifiers;
    }

    /// @notice Opens the pool and boxes for `asset`.
    function create(address asset) external returns (address pool, address boxes) {
        bytes32 salt = bytes32(uint256(uint160(asset)));
        if (poolOf(asset).code.length != 0) revert Exists();
        pool = address(new StarfishPool{salt: salt}(_verifiers, GOVERNANCE, asset, EMPTY_ROOT));
        boxes = address(new StarfishBoxes{salt: salt}(pool));
        emit PoolCreated(asset, pool, boxes);
    }

    /// @notice Where `asset`'s pool is (or will be).
    function poolOf(address asset) public view returns (address) {
        bytes32 salt = bytes32(uint256(uint160(asset)));
        bytes32 init = keccak256(abi.encodePacked(type(StarfishPool).creationCode, abi.encode(_verifiers, GOVERNANCE, asset, EMPTY_ROOT)));
        return _create2(salt, init);
    }

    /// @notice Where `asset`'s deposit boxes are (or will be).
    function boxesOf(address asset) public view returns (address) {
        bytes32 salt = bytes32(uint256(uint160(asset)));
        bytes32 init = keccak256(abi.encodePacked(type(StarfishBoxes).creationCode, abi.encode(poolOf(asset))));
        return _create2(salt, init);
    }

    function _create2(bytes32 salt, bytes32 initHash) internal view returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), address(this), salt, initHash)))));
    }
}
