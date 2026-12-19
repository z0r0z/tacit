// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

// The adversarial suites at forge's default invariant size, so a plain `forge test` runs them and a harness that has fallen behind
// the contracts fails the build. The recorded campaigns run them from fv/adversarial (see fv/RESULTS.md).
import "../../fv/adversarial/TacitBlocksV2Adversarial.t.sol";
import "../../fv/adversarial/PeripheryAdversarial.t.sol";
