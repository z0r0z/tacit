// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {CollectionRequests} from "../src/CollectionRequests.sol";

interface ICreateX3Req {
    function deployCreate3(bytes32 salt, bytes memory initCode) external payable returns (address newContract);
    function computeCreate3Address(bytes32 guardedSalt, address deployer) external pure returns (address computedAddress);
}

/// @notice Deploys CollectionRequests to a plain CreateX CREATE3 address (no vanity mining: z said a plain deploy is fine). The salt is the usual deployer-guarded
///         form (its first 20 bytes the deployer 0x68575B07…, byte 21 zero for cross-chain redeploy, 11 arbitrary tail bytes from a label) so the same deployer and
///         key used for TacitShop and CardZap can send this too.
///           forge script script/DeployCollectionRequests.s.sol --rpc-url $RPC --sender 0x68575B073DE49a94e3E3ACf6F3A0d6E3b66267C7                 (simulate)
///           forge script script/DeployCollectionRequests.s.sol --rpc-url $RPC --broadcast --private-key $KEY                                     (deploy)
///         REQ_SALT / REQ_EXPECTED / REQ_OWNER / REQ_SINK / REQ_FEE override the defaults. Owner and sink default to the ops multisig, the same as the shop's own
///         fee destination. Fee defaults to 1000 TAC. After it lands: tell the dapp/worker where it is, if anything reads it (nothing does yet — this is the
///         request intake only; the owner still runs the shop's own `allow` separately once a request is accepted).
contract DeployCollectionRequests is Script {
    bytes32 constant SALT = 0x68575b073de49a94e3e3acf6f3a0d6e3b66267c7006ed08fcff3b03e8999e0fc;
    address constant EXPECTED = 0x549Bf3E2Ab56827FC0F3162cf414B796C09B3Ea8;
    ICreateX3Req constant CREATEX = ICreateX3Req(0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed);

    address constant OPS = 0x006CD14F36F65eCbB29b2519cCBe63A0DC8549F2;
    address constant TAC = 0xA1313eb9f3A445606D9583bcAc3ebeB56a858279;
    address constant SHOP = 0x0000000000013C24454E1172517f8aEa9856711f;
    uint256 constant FEE = 1000e18;

    function run() external returns (CollectionRequests req) {
        bytes32 salt = vm.envOr("REQ_SALT", SALT);
        address expected = vm.envOr("REQ_EXPECTED", EXPECTED);
        address owner = vm.envOr("REQ_OWNER", OPS);
        address sink = vm.envOr("REQ_SINK", OPS);
        uint256 fee = vm.envOr("REQ_FEE", FEE);
        require(owner.code.length > 0 || vm.envOr("REQ_OWNER_IS_EOA", false), "REQ_OWNER has no code here: name the multisig, or REQ_OWNER_IS_EOA=1");
        require(SHOP.code.length > 0 && TAC.code.length > 0, "the shop or TAC is not on this chain");

        bytes memory initCode = abi.encodePacked(type(CollectionRequests).creationCode, abi.encode(owner, TAC, SHOP, sink, fee));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        require(address(bytes20(salt)) == deployer, "this salt is not the deployer's: its first 20 bytes are another address");
        require(salt[20] == 0x00, "this salt's flag byte is not 0x00");
        address predicted = CREATEX.computeCreate3Address(keccak256(abi.encode(deployer, salt)), address(CREATEX));
        require(predicted == expected, "this salt's address is not the expected one");
        require(predicted.code.length == 0, "something is already at the expected address (spent)");
        address deployed = CREATEX.deployCreate3(salt, initCode);
        require(deployed == predicted, "did NOT land at the expected address");
        vm.stopBroadcast();

        req = CollectionRequests(deployed);
        require(req.owner() == owner && req.TAC() == TAC && req.SHOP() == SHOP && req.SINK() == sink && req.fee() == fee, "wiring mismatch");

        console2.log("CollectionRequests deployed at:", deployed, "block", block.number);
    }
}
