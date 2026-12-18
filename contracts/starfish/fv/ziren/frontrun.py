#!/usr/bin/env python3
"""L2: a front-run with re-encoded (still accepted) calldata, then the honest prover resumes from the logs alone.

The entry decodes a wire or a chunk's hash section from commands, and a literal run of hashes may be split in two commands: the same
hashes, other calldata. Every state the entry records carries a running hash of the calldata consumed so far, so the re-encoding gives
another next state and another key. Every transaction's logs are checked as they land: topics, key = keccak(statement, index,
keccak(state)), the logged state = the returned state, the key pending, and StatementVerified on the last step.

The first state a flow records is index `S.first`: 0 for the first entry shape (`begin-steps-v3`), where `begin(bytes,bytes32)` records
state 0 and the first `step` is 0; 1 for the merged-begin entry that is deployed (`begin-steps-v5-merged-dfs`), where
`begin(bytes,bytes32,bytes)` also runs the first WHIR step on the chunk it is given, so the first `step` a flow sends is 1. Two checks,
each from a fresh snapshot:

  step   (every shape) begin honest, then the first step that consumes the state begin recorded is sent first by a front-runner with a
         re-encoded chunk: the honest step then reverts StateNotPending. If more steps follow, the honest prover reads the StateRecorded
         log of the front-runner's step (statement, index, key, state), checks the key is pending, and runs the remaining steps from the
         logged state. In the deployed entry that step is the last one (a statement settles in begin and one step): the front-runner's
         transaction then completes the statement itself (StatementVerified) and nothing is left to resume.
  begin  (merged shape only: the replacement for a step 0 front-run, which has no transaction of its own there) begin consumes no
         recorded state, so no front-run kills the honest begin. A front-runner's begin with a re-encoded wire lands first and records
         another state under another key; the honest begin still lands and records its own, both pending. The honest prover then
         resumes from the front-runner's begin log alone: its logged state, the honest chunks, the statement ends verified. (Chunk 0 of
         the deployed program holds one hash, so it has nothing to split; the wire is what a front-runner re-encodes.)

Also checked first: the entry this deploys is the deployed one (MEASURED.json's entry_address): the same runtime code, up to the
addresses of the modules its constructor creates (the kernel table and the proof cache, which follow the entry's own address).

usage: frontrun.py BUILD FIXTURE MEASURED.json RPC   (run through run.sh-style environment: GEN set; the entry is deployed by Stream)
"""
import json, sys
from pathlib import Path
from stream import Node, Stream, V3, MERGED_DFS, kh, sel, word

B, W, MEAS, RPC = sys.argv[1:5]
KNOWN = (V3, MERGED_DFS)
abi = json.load(open(Path(B) / 'native.json'))['two_step']['abi']
if abi not in KNOWN: sys.exit(f'!! the front-run harness does not drive this entry ABI: {abi} (it drives {", ".join(KNOWN)})')   # never a silent skip
node = Node(RPC); S = Stream(node, B, W, MEAS, abis=KNOWN)
T_REC = kh(b'StateRecorded(bytes32,uint256,bytes32,bytes)'); T_VER = kh(b'StatementVerified(bytes32)')
T0, N = S.first, S.n      # the index of the state begin records (and of the first step), and the number of steps the build lists


def logs_of(rec, topic):
    return [l for l in rec['logs'] if l['address'].lower() == S.entry.lower() and bytes.fromhex(l['topics'][0][2:]) == topic]


def check_recorded(rec, k, ret_state):
    (l,) = logs_of(rec, T_REC)
    t = [bytes.fromhex(x[2:]) for x in l['topics']]
    d = bytes.fromhex(l['data'][2:])
    size = S.steps[k]['state_bytes']
    assert t[1] == S.digest and t[2] == word(k), 'statement or index topic'
    assert d[:64] == word(32) + word(size) and d[64:64 + size] == ret_state and not any(d[64 + size:]), 'logged state is not the returned state'
    assert t[3] == S.key_of(k, ret_state), 'logged key is not keccak(statement, index, keccak(state))'
    assert S.flag('pending', t[3]), 'the logged key is not pending'
    return d[64:64 + size]


def state_from_log(rec, k):
    (l,) = logs_of(rec, T_REC)
    d = bytes.fromhex(l['data'][2:]); size = S.steps[k]['state_bytes']
    assert bytes.fromhex(l['topics'][2][2:]) == word(k)
    return d[64:64 + size]


def check_verified(rec):
    """A transaction that ended the statement: no state recorded, StatementVerified for this statement, the flag set."""
    assert not logs_of(rec, T_REC), 'the last step recorded a state'
    (l,) = logs_of(rec, T_VER); assert bytes.fromhex(l['topics'][1][2:]) == S.digest
    assert S.verified(S.digest), 'StatementVerified, but the statement is not verified'


def the_deployed_entry():
    """The entry Stream deployed is the deployed one: the same runtime code, up to the addresses of the modules its constructor creates."""
    deployed = json.load(open(MEAS))['entry_address']
    code = lambda a: bytes.fromhex(node.rpc('eth_getCode', [a, 'latest'])['result'][2:])
    mine, theirs = code(S.entry), code(deployed)
    assert theirs, ('no entry at MEASURED.json entry_address on this node', deployed)
    swaps = []
    for view in ('kernelTable()', 'proofCacheModule()'):
        ok, a = node.call(S.entry, sel(view)); ok2, b = node.call(deployed, sel(view))
        assert ok == ok2, (view, 'answered by only one of the two entries')
        if ok: swaps.append((a[-20:], b[-20:]))
    assert swaps, 'neither kernelTable() nor proofCacheModule() answered'
    for a, b in swaps: mine = mine.replace(a, b)
    assert mine == theirs, f'the entry this check deploys differs from the deployed one at {deployed}'
    return deployed, kh(theirs).hex()


def commands(buf, at, count, zero_runs):
    """The BE16 hash commands the entry's decoder reads from buf[at:] to fill `count` hashes: ([(offset, kind, n)], offset after them).
    kind: 'lit' (n literal hashes follow), 'zero' (n all-zero hashes; a wire's mode 4 only), 'ref' (one earlier hash of the stream)."""
    out = []; i = 0
    while i < count:
        c = int.from_bytes(buf[at:at + 2], 'big')
        if c & 0x8000: n = c & 0x7fff; out.append((at, 'lit', n)); at += 2 + 32 * n
        elif zero_runs and c & 0x4000: n = c & 0x3fff; out.append((at, 'zero', n)); at += 2
        else: n = 1; out.append((at, 'ref', 1)); at += 2
        i += n
        assert n > 0 and i <= count and at <= len(buf), 'malformed hash commands'
    return out, at


def split(buf, found):
    """The same buffer with the command `found` = (offset, kind, n >= 2) written as two commands (1 hash, then n - 1)."""
    at, kind, n = found
    if kind == 'zero': return buf[:at] + (0x4001).to_bytes(2, 'big') + (0x4000 + n - 1).to_bytes(2, 'big') + buf[at + 2:]
    lit = buf[at + 2:at + 2 + 32 * n]
    return buf[:at] + (0x8001).to_bytes(2, 'big') + lit[:32] + (0x8000 + n - 1).to_bytes(2, 'big') + lit[32:] + buf[at + 2 + 32 * n:]


def reencode_chunk(chunk, k):
    """Chunk k with the first literal run of 2 or more hashes of its hash section split in two commands (decodes to the same hashes)."""
    at = S.steps[k]['field_bytes']; found = None
    for _, count, _ in S.steps[k]['hashes']:
        cmds, at = commands(chunk, at, count, False)
        found = found or next((c for c in cmds if c[1] == 'lit' and c[2] >= 2), None)
    assert found, f'no literal run of 2 or more hashes in chunk {k}'
    return split(chunk, found), f'first literal run of {found[2]} hashes split in two'


def reencode_wire(wire):
    """begin's wire with a run of its hash section split in two commands: a literal run of 2 or more hashes, else a zero run."""
    assert wire[:5] == b'ZKET\x01' and wire[5] == 4, 'begin sends the wire with transport mode 4 (field runs, hash zero runs)'
    at = 38; done = 0
    while done < S.nf:    # the field commands: BE16, high bit set: n literal LE32 fields follow, clear: n zero fields
        c = int.from_bytes(wire[at:at + 2], 'big'); n = c & 0x7fff; assert n, 'malformed field commands'
        at += 2 + (4 * n if c & 0x8000 else 0); done += n
    cmds, end = commands(wire, at, S.nh, True)
    assert end == len(wire), 'trailing bytes after the wire\'s hash commands'
    found = next((c for kind in ('lit', 'zero') for c in cmds if c[1] == kind and c[2] >= 2), None)
    assert found, 'no run of 2 or more hashes in the wire'
    return split(wire, found), f'first {"literal" if found[1] == "lit" else "zero"} hash run of {found[2]} in the wire split in two'


def resume(state, k0):
    """The honest prover's remaining steps k0.. from `state`, read from a log: each is run and its own log checked."""
    cur = state
    for k in range(k0, N):
        d = S.step_data(k, cur, S.chunk(S.packet, k)); ok, o = node.call(S.entry, d); assert ok, ('the resumed step is refused', k, o)
        rec = node.send(S.entry, d); assert int(rec['status'], 16) == 1
        if k + 1 < N: cur = check_recorded(rec, k + 1, S.state_of(o, k + 1))
        else: check_verified(rec)
    assert S.verified(S.digest), 'resumed flow did not verify'


def front_run_step():
    snap = node.snapshot()
    try:
        data = S.begin_data(S.packet, S.digest)
        ok, out = node.call(S.entry, data); assert ok, ('honest begin refused', out)
        st = S.state_of(out, T0)
        rec = node.send(S.entry, data); assert int(rec['status'], 16) == 1
        check_recorded(rec, T0, st)
        honest = S.step_data(T0, st, S.chunk(S.packet, T0))
        ok, out = node.call(S.entry, honest); assert ok, ('honest step refused', T0, out)
        honest_next = S.state_of(out, T0 + 1) if T0 + 1 < N else None
        other, how = reencode_chunk(S.chunk(S.packet, T0), T0)
        evil = S.step_data(T0, st, other)
        ok, o = node.call(S.entry, evil); assert ok, ('the re-encoded chunk is refused', o)
        evil_next = S.state_of(o, T0 + 1) if T0 + 1 < N else None
        if evil_next is not None: assert evil_next != honest_next, 'same state: not a re-encoding'
        print(f'step {T0}: re-encoded chunk accepted ({how})' + ('; another running hash' if evil_next is not None else '; the last step records no state'))
        rec = node.send(S.entry, evil, sender=1); assert int(rec['status'], 16) == 1       # the front-runner
        ok, why = node.call(S.entry, honest)   # the honest tx is dead
        assert not ok and why == 'StateNotPending()', ('the honest step is not dead after the front-run', 'it still succeeds' if ok else why)
        print(f'step {T0}: the front-runner landed first; the honest step reverts {why}')
        if evil_next is not None:
            check_recorded(rec, T0 + 1, evil_next)
            cur = state_from_log(rec, T0 + 1); assert cur == evil_next
            resume(cur, T0 + 1)      # the honest prover resumes from the log alone
            print(f'step {T0}: resumed from the front-runner\'s StateRecorded log (index {T0 + 1}), statement verified')
        else:
            check_verified(rec)
            print(f'step {T0}: the front-runner\'s transaction completed the statement (StatementVerified): nothing left to resume')
    finally:
        node.revert(snap)


def front_run_begin():
    snap = node.snapshot()
    try:
        data = S.begin_data(S.packet, S.digest)
        ok, out = node.call(S.entry, data); assert ok, ('honest begin refused', out)
        st = S.state_of(out, T0)
        wire, how = reencode_wire(S.wire(S.packet))
        evil = S.begin_call(wire, S.digest, S.chunk(S.packet, 0))
        ok, o = node.call(S.entry, evil, sender=1); assert ok, ('the re-encoded wire is refused', o)
        evil_state = S.state_of(o, T0); assert evil_state != st, 'same state: not a re-encoding'
        print(f'begin: re-encoded wire accepted ({how}); another running hash, state and key')
        rec = node.send(S.entry, evil, sender=1); assert int(rec['status'], 16) == 1       # the front-runner's begin lands first
        check_recorded(rec, T0, evil_state)
        # begin consumes no recorded state: the honest begin still lands, under its own key
        honest_rec = node.send(S.entry, data); assert int(honest_rec['status'], 16) == 1, 'the front-run begin killed the honest begin'
        check_recorded(honest_rec, T0, st)
        assert S.key_of(T0, st) != S.key_of(T0, evil_state)
        print('begin: the honest begin still lands (it consumes no state); both records are pending, under different keys')
        cur = state_from_log(rec, T0); assert cur == evil_state
        resume(cur, T0)              # the honest prover resumes from the front-runner's begin log alone
        print(f'begin: resumed from the front-runner\'s StateRecorded log (index {T0}), statement verified')
    finally:
        node.revert(snap)


deployed, codehash = the_deployed_entry()
print(f'entry: same runtime code as the deployed one at {deployed} (code hash 0x{codehash}); ABI {S.layout["abi"]}, {N} steps, first state index {T0}')
front_run_step()
if S.merged: front_run_begin()
print('FRONTRUN-OK: ' + ('honest step reverted, resumed from the StateRecorded log, statement verified' if not S.merged else
      'the front-run step reverted the honest step and completed the statement; a front-run begin left the honest begin standing, and the '
      'honest prover resumed from the front-runner\'s StateRecorded log to a verified statement'))
