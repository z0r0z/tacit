// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TidePool, ITurns, ITacitV2Hasher} from "./TidePool.sol";

interface IV2FactoryTacSpx {
    function getPair(address, address) external view returns (address);
}

library TacSpx {
    address internal constant TAC = address(bytes20(hex"a1313eb9f3a445606d9583bcac3ebeb56a858279"));
    address internal constant SPX = address(bytes20(hex"e0f63a424a4439cbe457d80e4f4b51ad25b2c56c"));
    address internal constant LP = address(bytes20(hex"213bc9633cb834926ae1728bf427b1c69ca9bc4c"));
    address internal constant FACTORY = 0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f;

    function assets() internal returns (address[4] memory) {
        require(block.chainid == 1 && IV2FactoryTacSpx(FACTORY).getPair(TAC, SPX) == LP, "wrong pair");
        return [address(new DisabledAsset()), LP, address(new DisabledAsset()), address(new DisabledAsset())];
    }
}

// Tide requires four distinct contracts. Empty slots cannot accept deposits.
contract DisabledAsset {
    function balanceOf(address) external pure returns (uint256) { return 0; }
    fallback() external { revert(); }
}

/// Dedicated chain with raw Uniswap V2 LP in slot 2. No ETH conversion or shared state with SPX/ETH.
contract TacSpxPool is TidePool {
    constructor(address[] memory verifiers, address governance, bytes32 spendVk, ITurns turns,
        uint256 window, uint256 forceDelay, bytes32 emptyRoot, ITacitV2Hasher hasher,
        uint256 minForcedLen, uint256 forceFee)
        TidePool(verifiers, governance, spendVk, turns, window, forceDelay, TacSpx.assets(),
            emptyRoot, hasher, minForcedLen, forceFee) {}
}
