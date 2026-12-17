// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Script, console2} from "forge-std/Script.sol";
import {TacitV2Boxes, ILiveTacitChain} from "../src/TacitV2Boxes.sol";

interface IBalanceOf {
    function balanceOf(address who) external view returns (uint256);
}

/// @notice Completes a deposit box from its owner's signed completion, as a keeper or the dapp does it once a v1 payout has paid the
///         box (docs/TACITBLOCKS-V2.md, "Zaps, and moving in from v1"). Anyone may run it for any completion it holds: the owner's
///         signature fixes the deposit, the tip and who gets it, and a TAC box collects what the live Tacit chain owes it in the same
///         call.
///
///         From the environment: BOXES (the boxes contract), and the completion as the wallet gives it (`complete_box`, or
///         `completeBox` in a browser): ASSET (1 ETH, 2 TAC, 3 DAI, 4 wstETH), OWNER, SHARES, AMOUNT (value units, 1e-8 of the
///         token), BODY, REFUND, TIP (base units of the token; default 0), TIP_TO (default: whoever sends the call), VALID_UNTIL (unix
///         seconds) and SIGNATURE (r ‖ s ‖ v, 65 bytes, in hex). Without --broadcast it prints the box, what it needs and holds,
///         what the live chain owes it, whom the signature names and whether it was taken before, and simulates the call, so a box
///         that cannot complete yet shows why.
contract CompleteV1Migration is Script {
    struct Completion {
        bytes32 asset;
        address owner;
        uint256 shares;
        uint256 amount;
        bytes32 body;
        address refund;
        uint256 tip;
        address tipTo;
        uint64 validUntil;
        bytes signature;
    }

    function run() external {
        TacitV2Boxes boxes = TacitV2Boxes(payable(vm.envAddress("BOXES")));
        Completion memory c = Completion(
            bytes32(vm.envUint("ASSET")),
            vm.envAddress("OWNER"),
            vm.envUint("SHARES"),
            vm.envUint("AMOUNT"),
            vm.envBytes32("BODY"),
            vm.envAddress("REFUND"),
            vm.envOr("TIP", uint256(0)),
            vm.envOr("TIP_TO", address(0)),
            uint64(vm.envUint("VALID_UNTIL")),
            vm.envBytes("SIGNATURE")
        );
        _show(boxes, c);
        vm.startBroadcast();
        boxes.complete(c.asset, c.owner, c.shares, c.amount, c.body, c.refund, c.tip, c.tipTo, c.validUntil, c.signature);
        vm.stopBroadcast();
    }

    function _show(TacitV2Boxes boxes, Completion memory c) internal view {
        address box = boxes.boxOf(c.asset, c.owner);
        address token = boxes.CHAIN().tokenOf(c.asset);
        console2.log("box", box);
        console2.log("needs (base units)", c.amount * boxes.CHAIN().UNIT() + c.tip);
        console2.log("holds", token == address(0) ? box.balance : IBalanceOf(token).balanceOf(box));
        ILiveTacitChain live = boxes.LIVE();
        if (token != address(0) && token == boxes.LIVE_TAC()) console2.log("live chain owes it", live.owed(box));
        bytes32 digest = boxes.completeDigest(c.owner, c.asset, c.shares, c.amount, c.body, c.refund, c.tip, c.tipTo, c.validUntil);
        console2.log("signed by", _signer(digest, c.signature));
        console2.log("taken before", boxes.used(c.owner, digest));
    }

    /// @dev Whom `signature` names for `digest`, as ecrecover reads it (the contract also refuses a high s or a v not 27 or 28).
    function _signer(bytes32 digest, bytes memory signature) internal pure returns (address) {
        if (signature.length != 65) return address(0);
        (bytes32 r, bytes32 s) = abi.decode(signature, (bytes32, bytes32));
        return ecrecover(digest, uint8(signature[64]), r, s);
    }
}
