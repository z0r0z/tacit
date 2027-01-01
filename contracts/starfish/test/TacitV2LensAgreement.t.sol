// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {TacitBlocksV2, ITurns} from "../src/TacitBlocksV2.sol";
import {TacitV2Lens} from "../src/TacitV2Lens.sol";
import {TacitBlocksV2Base} from "./TacitBlocksV2.t.sol";

contract LensHarness is TacitV2Lens {
    constructor(TacitBlocksV2 core) TacitV2Lens(core) {}

    function deadEnd(address a) external view returns (bool) {
        return _deadEnd(CORE, a);
    }
}

/// Where the lens restates the core, the two say the same; and the core keeps within EIP-170.
contract TacitV2LensAgreementTest is TacitBlocksV2Base {
    LensHarness h;

    function setUp() public override {
        super.setUp();
        h = new LensHarness(chain);
    }

    /// The core's own answer, seen from outside: `deposit` refuses a dead end as the refund address with `BadAddress(0)`.
    function _coreDeadEnd(address a) internal returns (bool) {
        uint256 snap = vm.snapshotState();
        vm.deal(address(this), 1 ether);
        bool dead;
        try chain.deposit{value: 1e8 * UNIT}(ETH, 1e8, 1e8, bytes32(uint256(0xb0d1)), a) {}
        catch (bytes memory e) {
            assertEq(keccak256(e), keccak256(abi.encodeWithSelector(TacitBlocksV2.BadAddress.selector, 0)), "refused for another reason");
            dead = true;
        }
        vm.revertToState(snap);
        return dead;
    }

    function test_theLensAndTheCoreNameTheSameDeadEnds() public {
        address[6] memory dead = [address(chain), chain.TAC(), chain.tacToken(), chain.SWITCHED_TAC(), chain.DAI(), chain.WSTETH()];
        for (uint256 i; i < 6; ++i) {
            assertTrue(h.deadEnd(dead[i]), "the lens");
            assertTrue(_coreDeadEnd(dead[i]), "the core");
        }
    }

    function testFuzz_theLensAndTheCoreAgreeOnAnyAddress(address a) public {
        vm.assume(a != address(0));
        assertEq(h.deadEnd(a), _coreDeadEnd(a));
    }

    /// The lens calls `turn()` by a literal selector.
    function test_theLensAsksForTheTurnByTheInterfacesSelector() public {
        assertEq(ITurns.turn.selector, bytes4(0x8b299903));
        bytes memory code = address(h).code;
        bool found;
        for (uint256 i; i + 4 <= code.length && !found; ++i) {
            found = code[i] == 0x8b && code[i + 1] == 0x29 && code[i + 2] == 0x99 && code[i + 3] == 0x03;
        }
        assertTrue(found, "the literal is in the lens");
    }

    /// The deployed core is 24,323 bytes: a change that leaves less than this under EIP-170's 24,576 is noticed here.
    function test_theCoreKeepsItsRoomUnderEip170() public view {
        assertLe(address(chain).code.length, 24_576 - 200);
    }
}
