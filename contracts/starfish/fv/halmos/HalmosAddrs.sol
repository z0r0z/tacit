// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// The fixed addresses the Halmos fixture's mocks sit at, shared by GenFixture.s.sol and the checks.
abstract contract HalmosAddrs {
    uint256 constant T0 = 1_800_000_000;
    address constant V0 = address(0xF0001);
    address constant V1 = address(0xF0002);
    address constant TURNS = address(0xF0003);
    address constant TAC = address(0xF0004);
    address constant DAI = address(0xF0005);
    address constant WST = address(0xF0006);
    address constant HASHER = address(0xF0007);
    address constant GOV = address(0x60F);
}
