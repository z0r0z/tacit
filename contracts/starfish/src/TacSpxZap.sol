// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacSpx, TacSpxPool} from "./TacSpxPool.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";

interface ITacSpxPair {
    function getReserves() external view returns (uint112, uint112, uint32);
    function totalSupply() external view returns (uint256);
    function mint(address) external returns (uint256);
}

/// V1 exits settle independently to the owner. This contract never holds funds between steps.
contract TacSpxZap {
    using SafeTransferLib for address;
    TacSpxPool public immutable CHAIN;
    address public constant LP = TacSpx.LP;
    bytes32 public constant ASSET = bytes32(uint256(2));
    uint256 public constant LP_PER_UNIT = 1e10;
    struct Deposit { bytes32 asset; uint256 shares; uint256 units; bytes32 body; address refund; }

    constructor(TacSpxPool pool) {
        require(pool.TOKEN2() == LP && pool.UNIT() == LP_PER_UNIT);
        CHAIN = pool;
    }

    function depositLp(Deposit calldata d) external {
        uint256 amount = d.units * LP_PER_UNIT;
        LP.safeTransferFrom(msg.sender, address(this), amount);
        _deposit(d, amount);
    }

    // TAC sorts before SPX. Only consume the proportional amounts, rounding up by at most one base unit.
    function quote(uint256 maxTac, uint256 maxSpx) public view returns (uint256 tac, uint256 spx, uint256 lp) {
        (uint256 a, uint256 b,) = ITacSpxPair(LP).getReserves();
        require(a != 0 && b != 0 && maxTac != 0 && maxSpx != 0, "empty");
        if (maxTac * b <= maxSpx * a) {
            tac = maxTac;
            spx = (tac * b + a - 1) / a;
        } else {
            spx = maxSpx;
            tac = (spx * a + b - 1) / b;
        }
        uint256 supply = ITacSpxPair(LP).totalSupply();
        uint256 x = tac * supply / a;
        uint256 y = spx * supply / b;
        lp = x < y ? x : y;
    }

    function migrate(Deposit calldata d, uint256 maxTac, uint256 maxSpx, uint256 deadline) external {
        require(block.timestamp <= deadline, "expired");
        (uint256 tac, uint256 spx,) = quote(maxTac, maxSpx);
        TacSpx.TAC.safeTransferFrom(msg.sender, LP, tac);
        TacSpx.SPX.safeTransferFrom(msg.sender, LP, spx);
        uint256 minted = ITacSpxPair(LP).mint(address(this));
        uint256 amount = d.units * LP_PER_UNIT;
        require(minted >= amount, "LP minimum");
        _deposit(d, amount);
        if (minted > amount) LP.safeTransfer(msg.sender, minted - amount);
    }

    function _deposit(Deposit calldata d, uint256 amount) private {
        require(d.asset == ASSET && d.refund == msg.sender && amount != 0, "deposit");
        LP.safeApprove(address(CHAIN), amount);
        CHAIN.deposit(ASSET, d.shares, d.units, d.body, msg.sender);
    }
}
