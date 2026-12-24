// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacSpx} from "./TacSpxPool.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

interface IRefillPair {
    function burn(address to) external returns (uint256, uint256);
    function swap(uint256, uint256, address, bytes calldata) external;
    function getReserves() external view returns (uint112, uint112, uint32);
}

interface IRefillWeth {
    function withdraw(uint256) external;
}

/// Only the caller's earned LP is used. No pool permissions, keeper key or arbitrary router calls.
contract TacSpxRefill {
    using SafeTransferLib for address;
    address internal constant SPX_ETH = address(bytes20(hex"52c77b0cb827afbad022e6d6caf2c44452edbc39"));
    address internal constant WETH = 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2;

    receive() external payable { require(msg.sender == WETH); }

    function out(uint256 amount, uint256 reserveIn, uint256 reserveOut) private pure returns (uint256) {
        return amount * 997 * reserveOut / (reserveIn * 1000 + amount * 997);
    }

    function refill(uint256 lp, uint256 minWei, uint256 deadline) external returns (uint256 received) {
        require(block.chainid == 1 && block.timestamp <= deadline && minWei != 0 && lp != 0);
        // A V2 burn consumes the pair's entire LP balance. Never sweep another holder's pending burn.
        require(TacSpx.LP.balanceOf(TacSpx.LP) == 0);
        TacSpx.LP.safeTransferFrom(msg.sender, TacSpx.LP, lp);
        (uint256 tac, uint256 spx) = IRefillPair(TacSpx.LP).burn(address(this));
        (uint256 a, uint256 b,) = IRefillPair(TacSpx.LP).getReserves();
        uint256 extra = out(tac, a, b);
        TacSpx.TAC.safeTransfer(TacSpx.LP, tac);
        IRefillPair(TacSpx.LP).swap(0, extra, address(this), "");
        (a, b,) = IRefillPair(SPX_ETH).getReserves();
        received = out(spx + extra, b, a);
        require(received >= minWei, "ETH floor");
        TacSpx.SPX.safeTransfer(SPX_ETH, spx + extra);
        IRefillPair(SPX_ETH).swap(received, 0, address(this), "");
        IRefillWeth(WETH).withdraw(received);
        SafeTransferLib.safeTransferETH(msg.sender, received);
    }
}
