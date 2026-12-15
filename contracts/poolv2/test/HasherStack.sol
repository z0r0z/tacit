// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Poseidon2Hasher} from "../src/Poseidon2Hasher.sol";
import {Poseidon2H2, Poseidon2H3, Poseidon2Climb} from "../src/Poseidon2Parts.sol";

/// The hasher as it is deployed: its three parts, then the address the pool holds.
library HasherStack {
    function make() internal returns (Poseidon2Hasher) {
        return new Poseidon2Hasher(new Poseidon2H2(), new Poseidon2H3(), new Poseidon2Climb());
    }
}
