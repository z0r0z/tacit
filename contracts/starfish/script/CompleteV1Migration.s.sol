// SPDX-License-Identifier: MIT
pragma solidity 0.8.37;

import {Script, console2} from "forge-std/Script.sol";
import {TacitV2Boxes} from "../src/TacitV2Boxes.sol";
import {TacitV2MigrationBoxes, ILiveTacitChain} from "../src/TacitV2MigrationBoxes.sol";

interface IBalanceOf {
    function balanceOf(address who) external view returns (uint256);
}

/// @notice Completes a deposit box that a v1 payout paid, as a keeper or the dapp does it (docs/TACITBLOCKS-V2.md, "Zaps, and moving
///         in from v1"). Anyone may run it for any box whose intent it has.
///
///         - A `TacitV2Boxes` box (BOXES set): when its asset is TAC and the live Tacit chain owes the box (an exit to it landed),
///           `withdraw(box)` on the live chain first (anyone may send a credit on), then `complete(intent)`.
///         - A `TacitV2MigrationBoxes` box (MIGRATION set): `complete(intent)`, which sends a TAC box's live credit on itself and pays
///           the intent's tip to the caller, or to the address the intent names.
///
///         From the environment: BOXES or MIGRATION; LIVE (the live TacitBlocks, for a TAC box of BOXES); the intent: ASSET (1 ETH,
///         2 TAC, 3 DAI, 4 wstETH), SHARES, AMOUNT (value units, 1e-8 of the token), BODY, REFUND, DEADLINE, and for a migration box
///         TIP (base units) and TIP_TO (default: whoever completes). Without --broadcast it prints the box, what it holds and what
///         the live chain owes it, and simulates the calls, so a box that cannot complete yet shows why.
contract CompleteV1Migration is Script {
    function run() external {
        address migration = vm.envOr("MIGRATION", address(0));
        bytes32 asset = bytes32(vm.envUint("ASSET"));
        uint256 shares = vm.envUint("SHARES");
        uint256 amount = vm.envUint("AMOUNT");
        bytes32 body = vm.envBytes32("BODY");
        address refund = vm.envAddress("REFUND");
        uint64 deadline = uint64(vm.envUint("DEADLINE"));
        if (migration != address(0)) {
            TacitV2MigrationBoxes m = TacitV2MigrationBoxes(payable(migration));
            TacitV2MigrationBoxes.Intent memory i = TacitV2MigrationBoxes.Intent(
                asset, shares, amount, body, refund, deadline, vm.envOr("TIP", uint256(0)), vm.envOr("TIP_TO", address(0))
            );
            address box = m.boxOf(i);
            _show(box, m.CHAIN().tokenOf(asset), address(m.LIVE()), amount * m.CHAIN().UNIT() + i.tip);
            vm.startBroadcast();
            m.complete(i);
            vm.stopBroadcast();
        } else {
            TacitV2Boxes b = TacitV2Boxes(payable(vm.envAddress("BOXES")));
            ILiveTacitChain live = ILiveTacitChain(vm.envOr("LIVE", address(0)));
            TacitV2Boxes.Intent memory i = TacitV2Boxes.Intent(asset, shares, amount, body, refund, deadline);
            address box = b.boxOf(i);
            address token = b.CHAIN().tokenOf(asset);
            _show(box, token, address(live), amount * b.CHAIN().UNIT());
            bool collect = address(live) != address(0) && token != address(0) && token == live.TAC() && live.owed(box) != 0;
            vm.startBroadcast();
            if (collect) live.withdraw(box);
            b.complete(i);
            vm.stopBroadcast();
        }
    }

    function _show(address box, address token, address live, uint256 needs) internal view {
        console2.log("box", box);
        console2.log("needs (base units)", needs);
        console2.log("holds", token == address(0) ? box.balance : IBalanceOf(token).balanceOf(box));
        if (live != address(0) && token != address(0) && token == ILiveTacitChain(live).TAC()) {
            console2.log("live chain owes it", ILiveTacitChain(live).owed(box));
        }
    }
}
