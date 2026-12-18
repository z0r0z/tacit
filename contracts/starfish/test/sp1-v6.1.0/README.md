SP1's on-chain Groth16 verifier for circuit version v6.1.0 (what `sp1-sdk` 6.10 proves to), copied from
succinctlabs/sp1-contracts tag `v6.1.0` (`2ac5ecbbe473421a963d67e55f182e9a36576f7c`: `contracts/src/ISP1Verifier.sol`, `contracts/src/v6.1.0/SP1VerifierGroth16.sol`,
`contracts/src/v6.1.0/Groth16Verifier.sol`; MIT). Only `script/LandBlock.s.sol` uses it, to land a block on a local node with a real
SP1 proof beside the Ziren one.
One change: `Groth16Verifier.sol`'s `pragma solidity 0.8.20` is `^0.8.20` here, so it compiles with the project's solc.
