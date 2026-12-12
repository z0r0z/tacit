// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {PraxisLocks, ISignetRelay} from "./PraxisLocks.sol";

/// @title PraxisWshLocks
/// @notice DRAFT, not deployed. PraxisLocks for locks paid to a P2WSH output (`OP_0 PUSH32 sha256(witnessScript)`), as
/// a PQSB lock is (praxis/pqsb/): a lock is named by its witness script's hash, and nothing about it is an elliptic-curve
/// key. Reserving, claiming by SPV, transferring and burning are PraxisLocks' own; only the script a payment must pay
/// differs. The taproot locks stay on their own PraxisLocks, which this does not change.
contract PraxisWshLocks is PraxisLocks {
    constructor(ISignetRelay relay_, uint256 confirmations_, uint256 delay_, address reserver_)
        PraxisLocks(relay_, confirmations_, delay_, reserver_)
    {}

    function _scriptPrefix() internal pure override returns (bytes2) {
        return 0x0020;
    }
}
