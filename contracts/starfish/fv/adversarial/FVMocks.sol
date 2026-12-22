// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {Vm} from "forge-std/Vm.sol";
import {TacitBlocksV2, IBlockVerifier, ITurns} from "../../src/TacitBlocksV2.sol";
import {ITacitV2Hasher} from "../../src/TacitV2Hasher.sol";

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

/// Deploys `creationCode` with `args`, or, when the env var `envName` names a compiled artifact (a mutant in fv/adversarial/mut),
/// that artifact's creation code instead.
function fvDeployAs(Vm vm, string memory envName, bytes memory creationCode, bytes memory args) returns (address a) {
    string memory path = vm.envOr(envName, string(""));
    bytes memory code = bytes(path).length == 0 ? creationCode : vm.parseJsonBytes(vm.readFile(path), ".bytecode.object");
    bytes memory init = bytes.concat(code, args);
    assembly {
        a := create(0, add(init, 32), mload(init))
    }
    require(a != address(0), "deploy failed");
}

/// An SP1 versioned verifier stand-in: `verifyProof` passes only for the (program key, values hash, proof hash) it was set to, and
/// `VERIFIER_HASH` is nonzero (a gateway has none).
contract FVSP1 {
    bytes32 public vk;
    bytes32 public pvHash;
    bytes32 public proofHash;
    bytes32 public constant VERIFIER_HASH = bytes32(uint256(0x5b1));

    function set(bytes32 k, bytes32 p, bytes32 q) external {
        (vk, pvHash, proofHash) = (k, p, q);
    }

    function verifyProof(bytes32 programVKey, bytes calldata publicValues, bytes calldata proofBytes) external view {
        require(programVKey == vk && keccak256(publicValues) == pvHash && keccak256(proofBytes) == proofHash, "bad proof");
    }
}

/// A gateway: it routes by version and has no VERIFIER_HASH.
contract FVSP1Gateway {
    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {}
}

/// A versioned verifier that reports a zero VERIFIER_HASH: not a pinned version either.
contract FVSP1ZeroHash {
    bytes32 public constant VERIFIER_HASH = bytes32(0);

    function verifyProof(bytes32, bytes calldata, bytes calldata) external pure {}
}

/// A receiver that needs more gas than the chain's push allows (PUSH_GAS = 10_000) but finishes if given more: a push that is
/// not bounded reaches it, a bounded one is refused and credited.
contract FVBurner {
    bytes32 internal x;

    receive() external payable {
        bytes32 h = x;
        for (uint256 i; i < 1000; ++i) {
            h = keccak256(abi.encode(h, i));
        }
        x = h;
    }
}

/// The chain with its internal constants readable: the suite restates them from the contract's documented rules, and one test holds
/// every restated value to the compiled one.
contract FVExposed is TacitBlocksV2 {
    constructor(address[] memory set, address gov, bytes32 vk, ITurns turns, address tac, address dai, address wst, bytes32 emptyRoot, ITacitV2Hasher hasher)
        TacitBlocksV2(set, gov, vk, turns, 600, 10 minutes, tac, dai, wst, emptyRoot, [uint256(0), 0, 0, 0], bytes32(0), hasher, 0, 0)
    {}

    function maxSpends() external pure returns (uint256) {
        return MAX_SPENDS;
    }

    function maxSkipRun() external pure returns (uint256) {
        return MAX_SKIP_RUN;
    }

    function exodusAfter() external pure returns (uint256) {
        return EXODUS_AFTER;
    }

    function stuckAfter() external pure returns (uint256) {
        return STUCK_AFTER;
    }

    function serviceTime() external pure returns (uint256) {
        return SERVICE_TIME;
    }

    function maxLag() external pure returns (uint256) {
        return MAX_LAG;
    }

    function dropDelay() external pure returns (uint256) {
        return DROP_DELAY;
    }

    function dropGrace() external pure returns (uint256) {
        return DROP_GRACE;
    }

    function feeGas() external pure returns (uint256) {
        return FORCE_FEE_GAS;
    }

    function feeCap() external pure returns (uint256) {
        return FORCE_FEE_CAP;
    }

    function feeMask() external pure returns (uint256) {
        return FEE_MASK;
    }

    function lagShift() external pure returns (uint256) {
        return LAG_SHIFT;
    }

    function lagMask() external pure returns (uint256) {
        return LAG_MASK;
    }
}
