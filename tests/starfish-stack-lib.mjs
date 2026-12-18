// What the anvil test and the local stack share: the stand-in contracts beyond the project's own, built in a project of their own, and the script
// that writes the hash leg's settlement calls beside a native proof as the real prover writes them.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const MOCKS = `// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// Stands in for the streaming build of the verifier OPSuccinct's generator makes for Ziren's compact shrink (ABI begin-steps-v3), checked over
/// three transactions: \`begin\` records a state for step 0 and returns it, each \`step(k, state, chunk)\` takes the record for its state at its
/// index, folds its chunk in and records the next state (the last marks the digest verified), and \`verify\` reads that mark whatever proof it is
/// handed. It proves nothing: any packet and chunks but empty ones pass.
contract StreamingShrink {
    uint256 public constant STEPS = 2;
    mapping(bytes32 => bool) public recorded;
    mapping(bytes32 => bool) public verified;

    error StateNotRecorded();
    error Rejected();

    function begin(bytes calldata packet, bytes32 digest) external returns (bytes memory state) {
        if (packet.length == 0) revert Rejected();
        state = abi.encode(digest, keccak256(packet));
        recorded[keccak256(abi.encodePacked(digest, uint256(0), keccak256(state)))] = true;
    }

    function step(uint256 k, bytes calldata state, bytes calldata chunk) external returns (bytes memory next) {
        (bytes32 digest, bytes32 folded) = abi.decode(state, (bytes32, bytes32));
        bytes32 key = keccak256(abi.encodePacked(digest, k, keccak256(state)));
        if (!recorded[key]) revert StateNotRecorded();
        delete recorded[key];
        if (chunk.length == 0) revert Rejected();
        if (k + 1 == STEPS) {
            verified[digest] = true;
            return next;
        }
        next = abi.encode(digest, keccak256(abi.encodePacked(folded, chunk)));
        recorded[keccak256(abi.encodePacked(digest, k + 1, keccak256(next)))] = true;
    }

    function verify(bytes calldata, bytes32 digest) external view returns (bool) {
        return verified[digest];
    }
}

/// An ERC-20 for a local chain: anyone mints, 18 decimals, named, with the standard events.
contract StackToken {
    string public name;
    string public symbol;
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    constructor(string memory n, string memory s) {
        name = n;
        symbol = s;
    }

    function mint(address to, uint256 a) external {
        totalSupply += a;
        balanceOf[to] += a;
        emit Transfer(address(0), to, a);
    }

    function approve(address s, uint256 a) external returns (bool) {
        allowance[msg.sender][s] = a;
        emit Approval(msg.sender, s, a);
        return true;
    }

    function transfer(address to, uint256 a) external returns (bool) {
        balanceOf[msg.sender] -= a;
        balanceOf[to] += a;
        emit Transfer(msg.sender, to, a);
        return true;
    }

    function transferFrom(address f, address to, uint256 a) external returns (bool) {
        if (allowance[f][msg.sender] != type(uint256).max) allowance[f][msg.sender] -= a;
        balanceOf[f] -= a;
        balanceOf[to] += a;
        emit Transfer(f, to, a);
        return true;
    }
}

/// Makes a call for whoever calls it, its own calldata carrying other bytes beside the call it makes.
contract Relay {
    function relay(address target, bytes calldata, bytes calldata data) external {
        (bool ok, bytes memory ret) = target.call(data);
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
`;

/// Builds the stand-ins in `dir/mocks`; their artifacts are in `dir/mocks/out/Mocks.sol/`.
export function buildMocks(dir) {
  const mocks = join(dir, 'mocks');
  mkdirSync(join(mocks, 'src'), { recursive: true });
  writeFileSync(join(mocks, 'foundry.toml'), '[profile.default]\nsrc = "src"\nout = "out"\nsolc = "0.8.39"\nevm_version = "prague"\noptimizer = true\nbytecode_hash = "none"\ncbor_metadata = false\n');
  writeFileSync(join(mocks, 'src/Mocks.sol'), MOCKS);
  execFileSync('forge', ['build', '--root', mocks], { stdio: ['ignore', 'ignore', 'inherit'] });
  return join(mocks, 'out/Mocks.sol');
}

/// Writes `dir/calls.mjs`: the hash leg's settlement calls, written beside the prover's answer as the real prover writes them: begin(packet,
/// digest) with a packet the size of the real build's (61 KB), then steps 0 and 1 with chunks of 75 KB and 92 KB, all made from the answer's proof.
export function writeCallsFile(dir, root) {
  const callsFile = join(dir, 'calls.mjs');
  writeFileSync(callsFile, `import { readFileSync, writeFileSync } from 'node:fs';
import { calldataOf, bytesOf, hexOf } from ${JSON.stringify(pathToFileURL(join(root, 'starfish-leader/abi.mjs')).href)};
import { sha256 } from ${JSON.stringify(pathToFileURL(join(root, 'dapp/vendor/tacit-deps.min.js')).href)};
const out = process.argv[2];
const [proof, words] = readFileSync(out, 'utf8').trim().split('\\n');
const fill = (n, salt) => { const s = bytesOf(proof), b = new Uint8Array(n); for (let i = 0; i < n; i++) b[i] = s[i % s.length] ^ ((i + salt) & 0xff); return b; };
const begin = calldataOf('begin(bytes,bytes32)', ['bytes', 'bytes32'], [fill(61_000, 0), hexOf(sha256(bytesOf(words)))]);
const lines = [{ data: hexOf(begin) }, { step: 0, chunk: hexOf(fill(75_000, 1)) }, { step: 1, chunk: hexOf(fill(92_000, 2)) }];
writeFileSync(out + '.calls', lines.map((l) => JSON.stringify(l)).join('\\n') + '\\n');
`);
  return callsFile;
}
