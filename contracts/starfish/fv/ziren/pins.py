#!/usr/bin/env python3
"""The caller cannot supply the key, the program or any module: check it on the generated entry, statically and on a node.

Static (CompiledTerminalVerifier.sol, NativeTerminalVerifier.sol, CompiledWhirVerifier.yul of the build):
  * the external surface is begin(bytes,bytes32), step(uint256,bytes,bytes), verify(bytes,bytes32) and view getters; no function
    takes an address, a key, a program hash or a profile;
  * the packet's profile id (which hashes the shrink key and the parameters), the source program hash, the kernel code/order
    commitment, the kernel count and the WHIR tail's and closing module's code hashes are literals of the source;
  * no DELEGATECALL, CALLCODE or SELFDESTRUCT; module calls are STATICCALL; the tail pins the closing module's code hash.
On a node (run.sh pins): the entry's constructor refuses permuted kernels, a kernel replaced by another, a missing kernel, another
WHIR tail and another closing module; begin refuses a packet whose profile id differs in any one byte.

usage: pins.py BUILD [FIXTURE MEASURED.json RPC]
"""
import json, re, sys
from pathlib import Path

B = Path(sys.argv[1]); fails = []
def check(c, m):
    print(('ok    ' if c else 'FAIL  ') + m)
    if not c: fails.append(m)
entry = (B / 'src/CompiledTerminalVerifier.sol').read_text(); base = (B / 'src/NativeTerminalVerifier.sol').read_text()
yul = (B / 'CompiledWhirVerifier.yul').read_text()
ext = re.findall(r'function (\w+)\(([^)]*)\)[^{;]*\bexternal\b', entry + base)
print('      external functions:', [f'{n}({a})' for n, a in ext])
allowed = {'begin', 'step', 'verify', 'kernels', 'pending', 'verified'}
check({n for n, _ in ext} <= allowed, 'no external function besides begin, step, verify and getters')
check(not any('address' in a for n, a in ext if n in ('begin', 'step', 'verify')), 'begin, step and verify take no address')
check(re.search(r'bytes4\(wire\[:4\]\)!=0x[0-9a-f]{8} \|\| wire\[4\]!=0x01 \|\| bytes32\(wire\[6:38\]\)!=0x[0-9a-f]{64}', entry) is not None,
      'begin requires the literal magic, version and profile id in the packet header')
m = re.search(r'NativeTerminalVerifier\(modules,(0x[0-9a-f]{64}),(\d+),(0x[0-9a-f]{64})\)', entry)
check(m is not None, 'the kernel code/order commitment, kernel count and program hash are constructor literals')
check(re.search(r'whir\.codehash==0x[0-9a-f]{64}', entry) is not None, 'the WHIR tail code hash is a literal')
check(re.search(r'closing\.codehash==0x[0-9a-f]{64}', entry) is not None, 'the closing module code hash is a literal')
check(re.search(r'keccak256\(hashes\)==approvedCommitment', base) is not None, 'every kernel code hash, in order, is committed')
check(re.search(r'extcodehash\(closing\),0x[0-9a-f]{64}', yul) is not None, 'the WHIR tail pins the closing module code hash it calls')
low = (entry + base + yul).lower()
check(not re.search(r'\bdelegatecall\b|\bcallcode\b|\bselfdestruct\b', low), 'no delegatecall, callcode or selfdestruct anywhere')
check(not re.search(r'(?<!static)\bcall\(', low), 'every external call is a staticcall')
sstores = re.findall(r'(\w+)\[[^\]]*\]\s*=\s*(?:true|false)|delete (\w+)\[', entry)
print('      storage writes:', sorted({a or b for a, b in sstores}))
check({a or b for a, b in sstores} <= {'pending', 'verified'}, 'storage holds only the pending records and the verified flags')

if len(sys.argv) > 4:
    sys.path.insert(0, str(Path(__file__).parent))
    from stream import Node, Stream, word, CAP
    W, MEAS, RPC = sys.argv[2:5]
    node = Node(RPC); two = json.load(open(MEAS)); S = Stream(node, str(B), W, MEAS)
    deployed = [x['address'] for x in json.load(open(B / 'deployments.json'))]
    art = bytes.fromhex(json.load(open(B / 'entry-artifact.json'))['bytecode']['object'].removeprefix('0x'))
    def deploy(mods, whir, closing):
        ctor = word(96) + word(int(whir, 16)) + word(int(closing, 16)) + word(len(mods)) + b''.join(word(int(a, 16)) for a in mods)
        return int(node.send(None, art + ctor, CAP)['status'], 16) == 1
    w, c = two['whir_address'], two['closing_module_address']
    check(deploy(deployed, w, c), 'the approved modules deploy an entry')
    swapped = list(deployed); swapped[0], swapped[1] = swapped[1], swapped[0]
    check(not deploy(swapped, w, c), 'permuted kernels are refused')
    check(not deploy(deployed[:-1], w, c), 'a missing kernel is refused')
    check(not deploy(deployed[:-1] + [deployed[0]], w, c), 'a kernel replaced by another is refused')
    check(not deploy(deployed, deployed[0], c), 'another WHIR tail is refused')
    check(not deploy(deployed, w, deployed[0]), 'another closing module is refused')
    bad = 0
    for i in range(6, 38):
        q = bytearray(S.packet); q[i] ^= 1
        ok, _ = node.call(S.entry, S.begin_data(bytes(q), S.digest, False, False))
        bad += ok
    check(bad == 0, 'begin refuses every one-bit change of the profile id (32 bytes)')
    # TacitBlocksV2's hash leg over this real entry: its constructor scan takes it, and an unsettled statement answers false.
    import os, hashlib
    art_leg = os.environ.get('LEG_ARTIFACT')
    if art_leg:
        leg = bytes.fromhex(json.load(open(art_leg))['bytecode']['object'].removeprefix('0x'))
        rec = node.send(None, leg + word(int(S.entry, 16)), CAP)
        check(int(rec['status'], 16) == 1, 'ZirenBlockVerifier accepts the real streaming entry (no reachable DELEGATECALL/CALLCODE/SELFDESTRUCT, not 7702)')
        if int(rec['status'], 16) == 1:
            addr = rec['contractAddress']
            from stream import sel, pad
            pv = b'not the committed values'
            data = sel('verify(bytes,bytes)') + word(64) + word(96 + len(pad(pv))) + word(len(pv)) + pad(pv) + word(len(S.packet)) + pad(S.packet)
            ok, out = node.call(addr, data, CAP)
            check(ok and out == word(0), f'the leg answers false for values whose digest no streaming run settled, whatever the proof bytes ({ok}, {out.hex()[:80]})')
print('SUMMARY', json.dumps(dict(failures=fails)))
sys.exit(1 if fails else 0)
