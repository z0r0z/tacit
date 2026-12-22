#!/usr/bin/env python3
"""solcheck.py <Verifier.sol> <proof.json> <work dir>: the generated Solidity verifier must accept the proof and revert on a changed input."""
import json
import os
import shutil
import subprocess
import sys

verifier, proof_path, work = sys.argv[1], sys.argv[2], sys.argv[3]
p = json.load(open(proof_path))
enc = p['encoded_proof'][192:]                       # after exit code, vk root and nonce
assert len(enc) == 8 * 64, len(enc)
words = ['uint256(0x%s)' % enc[i:i + 64] for i in range(0, len(enc), 64)]
inputs = ['uint256(%s)' % x for x in p['public_inputs']]
os.makedirs(work + '/src', exist_ok=True)
os.makedirs(work + '/test', exist_ok=True)
shutil.copy(verifier, work + '/src/Verifier.sol')
open(work + '/foundry.toml', 'w').write('[profile.default]\nsrc = "src"\ntest = "test"\n')
open(work + '/test/V.t.sol', 'w').write("""// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
import {Verifier} from "../src/Verifier.sol";
contract VTest {
    Verifier v = new Verifier();
    function proof() internal pure returns (uint256[8] memory) { return [%s]; }
    function input() internal pure returns (uint256[5] memory) { return [%s]; }
    function test_accepts() public view { v.verifyProof(proof(), input()); }
    function test_refuses_changed_input() public view {
        uint256[5] memory x = input();
        x[1] ^= 1;
        try v.verifyProof(proof(), x) { revert("accepted a changed input"); } catch {}
    }
}
""" % (', '.join(words), ', '.join(inputs)))
sys.exit(subprocess.call(['forge', 'test', '--root', work]))
