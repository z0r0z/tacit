#!/usr/bin/env python3
"""In-EVM check of the hand-scheduled E5 product (`times`, Yul `verbatim_2i_1o`) against the Yul function it replaces.

The generator replaces the packed E5 `times` of a kernel by `stack_schedule.yul_function()`, a block of raw EVM instructions that solc cannot
see. The Python tests in the generator model that schedule; this test runs it in the EVM:
  1. every kernel of BUILD that contains `verbatim_2i_1o(` is read, its `function times(` text is extracted and must be exactly
     `stack_schedule.yul_function()` (so one harness covers all of them); the kernels that use it are counted;
  2. the original `function times(` is taken from a kernel of ORIGINAL_BUILD (a build without the schedule) and must hash to the value the
     schedule was derived from;
  3. one Yul contract holds both functions, compiled the way the generator compiles a kernel with that helper (`compact`, runs 1); for each
     pair of operands it computes both products in the EVM and counts differences; the outputs are also compared in Python with an independent
     big-integer implementation of F[X]/(X^5+X^2-1) on canonical operands;
  4. operands: random canonical, random arbitrary 256-bit, random mixed, and every pair of boundary operands (lanes 0, 1, 2, p-2, p-1, p,
     2^31, 2^32-1, all lanes equal or a single lane set);
  5. a control: the same harness with one byte of the schedule changed must show differences (the test is sensitive).

usage: scheduled_times_evm.py BUILD ORIGINAL_BUILD SOLC RPC [SEED]   (GEN = the generator's native directory)
"""
import hashlib, importlib.util, os, random, sys, tempfile
from pathlib import Path

sys.dont_write_bytecode = True
GEN = Path(os.environ['GEN']); sys.path.insert(0, str(GEN))
import stack_schedule as S  # noqa: E402
from stream import Node, word  # noqa: E402

BUILD, ORIG, SOLC, RPC = sys.argv[1:5]
seed = int(sys.argv[5]) if len(sys.argv) > 5 else 1
rng = random.Random(seed)
spec = importlib.util.spec_from_file_location('native_compile', GEN / 'compile.py'); G = importlib.util.module_from_spec(spec); spec.loader.exec_module(G)

# 1. the kernels that use the schedule
sched = S.yul_function(); users = []
for f in sorted(Path(BUILD).glob('Kernel_*.yul')):
    text = f.read_text()
    if 'verbatim_2i_1o(' not in text: continue
    assert G.block(text, 'function times(') == sched.rstrip('\n') or G.block(text, 'function times(').strip() == sched.strip(), f'{f.name}: times is not the pinned schedule'
    users.append(f.name)
assert users, 'no kernel of this build uses the scheduled product'
print(f'{len(users)} kernels use the scheduled product; each holds exactly stack_schedule.yul_function()', flush=True)

# 2. the original function
original = None
for f in sorted(Path(ORIG).glob('Kernel_*.yul')):
    text = f.read_text()
    if 'verbatim_2i_1o(' in text or 'function times(' not in text: continue
    cand = G.block(text, 'function times(')
    if hashlib.sha256(''.join(cand.split()).encode()).hexdigest() == S.YUL_TIMES_SHA256: original = cand; break
assert original, 'no original `times` in ORIGINAL_BUILD that matches the pinned hash'


def harness(sched_fn):
    return f'''object "T" {{
  code {{ datacopy(0,dataoffset("R"),datasize("R")) return(0,datasize("R")) }}
  object "R" {{ code {{
    {original.replace('function times(', 'function times_o(', 1)}
    {sched_fn.replace('function times(', 'function times_s(', 1)}
    let n := shr(6,calldatasize())
    let bad := 0
    mstore(0,0)
    for {{ let i := 0 }} lt(i,n) {{ i := add(i,1) }} {{
      let a := calldataload(shl(6,i))
      let b := calldataload(add(shl(6,i),32))
      let s := times_s(a,b)
      if iszero(eq(times_o(a,b),s)) {{ bad := add(bad,1) }}
      mstore(add(32,shl(5,i)),s)
    }}
    mstore(0,bad)
    return(0,add(32,shl(5,n)))
  }} }}
}}'''


node = Node(RPC); cache = Path(tempfile.mkdtemp()); results = {}


def deploy(sched_fn):
    built = G.compile_yul(SOLC, harness(sched_fn), 'T', cache, 'compact', 900, True, 1)
    rec = node.send(None, bytes.fromhex(built['bytecode']), 16_000_000)
    assert int(rec['status'], 16) == 1
    return rec['contractAddress']


def run(addr, pairs):
    out_all = []; bad = 0
    for i in range(0, len(pairs), 1200):
        chunk = pairs[i:i + 1200]
        ok, out = node.call(addr, b''.join(word(a) + word(b) for a, b in chunk), 16_000_000)
        assert ok, out
        bad += int.from_bytes(out[:32], 'big'); out_all += [int.from_bytes(out[32 + 32 * j:64 + 32 * j], 'big') for j in range(len(chunk))]
    return bad, out_all


P = S.P
lane_vals = [0, 1, 2, P - 2, P - 1, P, 1 << 31, (1 << 32) - 1]
bound = [sum(v << (32 * i) for i in range(5)) for v in lane_vals] + [v << (32 * i) for i in range(5) for v in lane_vals]
canon = lambda: sum(rng.randrange(P) << (32 * i) for i in range(5))
pairs = [(a, b) for a in bound for b in bound]
pairs += [(canon(), canon()) for _ in range(3000)]
pairs += [(rng.getrandbits(256), rng.getrandbits(256)) for _ in range(3000)]
pairs += [(canon(), rng.getrandbits(256)) for _ in range(500)] + [(rng.getrandbits(256), canon()) for _ in range(500)]
addr = deploy(sched)
bad, outs = run(addr, pairs)
canonical = lambda x: x < 1 << 160 and all(((x >> (32 * i)) & 0xffffffff) < P for i in range(5))
ref_bad = sum(1 for (a, b), o in zip(pairs, outs) if canonical(a) and canonical(b) and o != S.reference(a, b))
print(f'{len(pairs)} operand pairs: EVM scheduled vs EVM Yul differences {bad}; scheduled vs big-integer reference on canonical operands {ref_bad}', flush=True)
assert bad == 0 and ref_bad == 0
# 5. the control
hexs = S.verbatim_hex(); i = 2 * (len(hexs) // 4); mutated_hex = hexs[:i] + ('%02x' % (int(hexs[i:i + 2], 16) ^ 1)) + hexs[i + 2:]
mutated = sched.replace(hexs, mutated_hex); assert mutated != sched
try:
    mbad, _ = run(deploy(mutated), pairs[:2000])
except AssertionError:
    mbad = -1   # the mutated code does not even run: also a detected change
print(f'control (one schedule byte changed): {mbad} differences in 2000 pairs', flush=True)
assert mbad != 0, 'the harness did not notice a changed schedule'
print('SCHEDULED-TIMES-OK', {'kernels': users, 'pairs': len(pairs)}, flush=True)
