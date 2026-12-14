#!/usr/bin/env python3
"""The responses of the pinned closing module have one fixed shape: why the tail's response-shape guards cannot fire.

The generated WHIR tail checks, after each call of the closing module, `returndatasize == 64 + 32*count` and the ABI head words (offset 32, length count)
(and the canonical range of the base points it uses). The module is pinned by code hash, so these guards are redundant unless the module can answer a call the
tail makes with another shape. This test takes every call the tail makes to the closing module in the honest flow (begin and every step, from a call trace),
replays it, then replays it with random single-bit changes, whole-word replacements and random bytes in the arguments, and requires every answer to be a
revert or exactly the honest answer's shape (head word 32, length word = count, size 64 + 32*count; base points below p; the single-word `evaluate` answer).

usage: closing_shape_evm.py BUILD FIXTURE MEASURED.json RPC [VARIANTS_PER_CALL] [SEED]
"""
import json, random, sys
from stream import Node, Stream, word

B, W, MEAS, RPC = sys.argv[1:5]
VAR = int(sys.argv[5]) if len(sys.argv) > 5 else 120
rng = random.Random(int(sys.argv[6]) if len(sys.argv) > 6 else 1)
P = 0x7f000001
from Crypto.Hash import keccak
DOMAIN_POWERS = keccak.new(digest_bits=256, data=b'domainPowers(uint256,uint256[])').digest()[:4].hex()
node = Node(RPC); S = Stream(node, B, W, MEAS)
two = json.load(open(MEAS)); closing = two['closing_module_address'].lower(); whir = two['whir_address'].lower()


def calls(data):
    t = node.rpc('debug_traceCall', [{'from': node.accounts[0], 'to': S.entry, 'data': '0x' + data.hex(), 'gas': hex(16_777_216)}, 'latest',
                                     {'tracer': 'callTracer'}], 1800)['result']
    found = []
    def walk(fr):
        if fr.get('to', '').lower() == closing and fr.get('from', '').lower() == whir:
            found.append((bytes.fromhex(fr['input'][2:]), bytes.fromhex(fr.get('output', '0x')[2:])))
        for c in fr.get('calls', []) or []: walk(c)
    walk(t); return found


# honest flow, collecting the tail's closing calls
captured = []
begin = S.begin_data(S.packet, S.digest); captured += calls(begin)
ok, out = node.call(S.entry, begin); assert ok
assert int(node.send(S.entry, begin)['status'], 16) == 1
st = S.begin_state(out)
for k in range(S.first, S.n):
    d = S.step_data(k, st, S.chunk(S.packet, k)); captured += calls(d)
    ok, out = node.call(S.entry, d); assert ok
    assert int(node.send(S.entry, d)['status'], 16) == 1
    if k + 1 < S.n: st = S.state_of(out, k + 1)
assert captured, 'no closing calls traced'
kinds = {}
for inp, outp in captured: kinds.setdefault(inp[:4].hex(), []).append((inp, outp))
print(f'{len(captured)} closing calls of {len(kinds)} kinds in the honest flow', flush=True)


def shape_ok(out, honest):
    if len(honest) == 32: return len(out) == 32
    n = int.from_bytes(honest[32:64], 'big')
    return len(out) == len(honest) and out[:32] == word(32) and out[32:64] == word(n)


bad = 0; total = 0; refused = 0; canonical_bad = 0
for sel, lst in kinds.items():
    for inp, honest in lst:
        ok, out = node.call(closing, inp); assert ok and shape_ok(out, honest) and out == honest, 'honest call differs on replay'
        # Only what the proof or the transcript can change: a word that is not a small constant of the call's own shape (an offset, a length, a count)
        # in the honest request. The tail writes those from build constants.
        words = [4 + 32 * i for i in range((len(inp) - 4) // 32) if int.from_bytes(inp[4 + 32 * i:36 + 32 * i], 'big') >= 1 << 20]
        if not words: continue
        for _ in range(VAR):
            q = bytearray(inp); at = rng.choice(words); mode = rng.randrange(5)
            if mode == 0: q[at + rng.randrange(32)] ^= 1 << rng.randrange(8)
            elif mode == 1: q[at:at + 32] = bytes(rng.getrandbits(8) for _ in range(32))
            elif mode == 2: q[at:at + 32] = bytes(32)
            elif mode == 3: q[at:at + 32] = b'\xff' * 32
            else: q[at:at + 32] = word(P + rng.randrange(1 << 20))
            total += 1
            ok, out = node.call(closing, bytes(q))
            if not ok: refused += 1; continue
            if not shape_ok(out, honest): bad += 1; print('WRONG SHAPE', sel, len(out), flush=True)
            elif sel == DOMAIN_POWERS:
                vals = [int.from_bytes(out[64 + 32 * i:96 + 32 * i], 'big') for i in range((len(out) - 64) // 32)]
                if any(v >= P for v in vals): canonical_bad += 1; print('NON-CANONICAL BASE POINT', flush=True)
print('SUMMARY', {'calls': len(captured), 'kinds': len(kinds), 'variants': total, 'refused': refused, 'wrong_shape': bad, 'non_canonical': canonical_bad}, flush=True)
sys.exit(1 if bad or canonical_bad else 0)
