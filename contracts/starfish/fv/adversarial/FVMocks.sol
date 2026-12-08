// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {TacitBlocksV2, IBlockVerifier, ITurns} from "../../src/TacitBlocksV2.sol";

/// Deploys the chain under test: the contract in src/, or, when FV_CHAIN_JSON names a compiled artifact (a mutant in test/fv/mut),
/// that artifact's creation code.
function fvDeploy(Vm vm, bytes memory args) returns (address a) {
    string memory path = vm.envOr("FV_CHAIN_JSON", string(""));
    bytes memory code = bytes(path).length == 0 ? type(TacitBlocksV2).creationCode : vm.parseJsonBytes(vm.readFile(path), ".bytecode.object");
    bytes memory init = bytes.concat(code, args);
    assembly {
        a := create(0, add(init, 32), mload(init))
    }
    require(a != address(0), "deploy failed");
}

/// A verifier whose answer the caller of the harness picks: `accept`, and, when `pinned` is set, only for the public values whose
/// hash is `want`. It models any verifier, broken or not.
contract FVVerifier is IBlockVerifier {
    bool public accept;
    bool public pinned;
    bytes32 public want;

    function set(bool a, bool p, bytes32 w) external {
        (accept, pinned, want) = (a, p, w);
    }

    function verify(bytes calldata publicValues, bytes calldata) external view returns (bool) {
        if (pinned && keccak256(publicValues) != want) return false;
        return accept;
    }
}

contract FVTurns is ITurns {
    address public lead;

    function setLead(address l) external {
        lead = l;
    }

    function turn() external view returns (address) {
        return lead;
    }
}

/// A plain token with a mint anyone may call and a total supply.
contract FVToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    uint256 public totalSupply;

    function mint(address to, uint256 a) external {
        balanceOf[to] += a;
        totalSupply += a;
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        return true;
    }
}

/// Exodus hashes whose tree checks the harness decides: `ownerOf` and `nullifier` are injective stand-ins (keccak), and
/// `noteRoot`/`nfRoot` return whatever root the harness sets, so any note opening and any non-membership witness can be made to
/// pass. It models the hash assumptions broken outright.
contract FVHasher {
    bytes32 public noteRootAnswer;
    bytes32 public nfRootAnswer;

    function setRoots(bytes32 n, bytes32 f) external {
        (noteRootAnswer, nfRootAnswer) = (n, f);
    }

    function ownerOf(bytes32 bindKey, bytes32 nullifierKey) external pure returns (bytes32) {
        return keccak256(abi.encode("owner", bindKey, nullifierKey));
    }

    function nullifier(bytes32 nullifierKey, uint256 index) external pure returns (bytes32) {
        return keccak256(abi.encode("nf", nullifierKey, index)) >> 1;
    }

    function leaf(bytes32, uint256[6] calldata, uint256, uint256) external pure returns (bytes32) {
        return bytes32(uint256(1));
    }

    function noteRoot(bytes32, uint256, bytes32[32] calldata) external view returns (bytes32) {
        return noteRootAnswer;
    }

    function nfRoot(bytes32, bytes32, uint256, bytes32[32] calldata) external view returns (bytes32) {
        return nfRootAnswer;
    }
}

/// An address with code that, on receiving ETH, tries to re-enter every state-changing call of the chain and records any that
/// went through.
contract FVReenterer {
    address public chain;
    bool public reentered;
    bytes[] internal tries;

    function setChain(address c) external {
        chain = c;
        tries.push(abi.encodeWithSignature("withdraw(bytes32,address)", bytes32(uint256(1)), address(this)));
        tries.push(abi.encodeWithSignature("withdraw(bytes32,address)", bytes32(uint256(2)), address(this)));
        tries.push(abi.encodeWithSignature("reclaim(bytes32,uint256,uint256,bytes32,address)", bytes32(uint256(1)), 1, 1, bytes32(0), address(this)));
        tries.push(abi.encodeWithSignature("force(bytes)", new bytes(65)));
    }

    receive() external payable {
        uint256 n = tries.length;
        for (uint256 i; i < n; ++i) {
            (bool ok,) = chain.call{gas: 20_000}(tries[i]);
            if (ok) reentered = true;
        }
    }
}
