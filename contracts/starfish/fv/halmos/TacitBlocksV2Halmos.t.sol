// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2} from "../../src/TacitBlocksV2.sol";
import {TacitBlocksV2Base} from "../../test/TacitBlocksV2.t.sol";

/// Function-level symbolic checks for the freeze contract. The inherited
/// fixture uses concrete verifier, token, turns and hasher stand-ins; the
/// checks below only assert guards and book invariants that do not depend on
/// a real proof.
contract TacitBlocksV2Halmos is TacitBlocksV2Base {
    function check_genesis_books_are_empty() public view {
        for (uint256 i; i < 4; ++i) {
            bytes32 asset = bytes32(i + 1);
            (uint64 pool, uint64 shares) = chain.pools(asset);
            assertEq(pool, 0);
            assertEq(shares, 0);
            assertEq(chain.inChain(asset), 0);
            assertEq(chain.pendingIn(asset), 0);
            assertEq(chain.totalOwed(asset), 0);
        }
    }

    function check_enabled_verifier_set_is_nonempty(uint256 index) public view {
        vm.assume(index < chain.VERIFIER_COUNT());
        assertTrue(chain.verifierAt(index).code.length != 0);

        uint256 enabled;
        uint8 disabled = chain.disabled();
        for (uint256 i; i < chain.VERIFIER_COUNT(); ++i) {
            if (disabled & uint8(1 << i) == 0) ++enabled;
        }
        assertGe(enabled, 1);
    }

    function check_caps_are_u64(bytes32 asset) public view {
        vm.assume(asset == chain.ETH_ASSET() || asset == chain.TAC_ASSET() || asset == chain.DAI_ASSET() || asset == chain.WSTETH_ASSET());
        assertLe(uint256(chain.capOf(asset)), type(uint64).max);
    }

    function check_dead_end_refunds_are_rejected() public {
        address[5] memory dead = [address(chain), chain.TAC(), chain.tacToken(), chain.DAI(), chain.WSTETH()];
        for (uint256 i; i < dead.length; ++i) {
            // (Halmos 0.3.3 has no `vm.expectRevert(bytes4)`)
            try chain.deposit{value: UNIT}(ETH, 1, 1, bytes32(i + 1), dead[i]) {
                assert(false);
            } catch (bytes memory err) {
                assertEq(bytes4(err), TacitBlocksV2.BadAddress.selector);
            }
        }
    }

    function check_oversized_forced_payload_is_rejected() public {
        bytes memory payload = new bytes(chain.MAX_FORCED_LEN() + 1);
        try chain.force(payload) {
            assert(false);
        } catch (bytes memory err) {
            assertEq(bytes4(err), TacitBlocksV2.BadPayload.selector);
        }
    }
}
