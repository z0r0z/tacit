#!/usr/bin/env python3
"""L2: a step front-run with a re-encoded (still accepted) chunk, then the honest prover resumes from the logs alone.

begin honest; step 0 is sent first with a chunk whose hash section has one byte flipped that the entry still accepts (a different
running hash, so a different next state and key); the honest step 0 then reverts StateNotPending. The honest prover reads the
StateRecorded log of the front-runner's step (statement, index 1, key, state), checks the key is the one pending holds, and runs the
remaining steps from the logged state: the statement ends verified. Also checks every begin/step log: topics, key = keccak(statement,
index, keccak(state)), state = the returned state, and StatementVerified on the last step.

usage: frontrun.py BUILD FIXTURE MEASURED.json RPC   (run through run.sh-style environment: GEN set, entry deployed by Stream)
"""
import sys
from stream import Node, Stream, kh, word

B, W, MEAS, RPC = sys.argv[1:5]
node = Node(RPC); S = Stream(node, B, W, MEAS)
T_REC = kh(b'StateRecorded(bytes32,uint256,bytes32,bytes)'); T_VER = kh(b'StatementVerified(bytes32)')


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


snap = node.snapshot()
try:
    if S.first:
        # merged build: chunk 0 travels inside begin, so there is no first step to re-encode; a front-runner can only send begin
        # (the same bytes, since a begin has one honest encoding here), and the honest prover resumes from the StateRecorded log.
        data = S.begin_data(S.packet, S.digest)
        ok, out = node.call(S.entry, data, sender=1); assert ok
        rec = node.send(S.entry, data, sender=1); assert int(rec['status'], 16) == 1
        cur = check_recorded(rec, S.first, S.begin_state(out))
        for k in range(S.first, S.n):
            d = S.step_data(k, cur, S.chunk(S.packet, k)); ok, o = node.call(S.entry, d); assert ok, (k, o)
            rec = node.send(S.entry, d); assert int(rec['status'], 16) == 1
            if k + 1 < S.n: cur = check_recorded(rec, k + 1, S.state_of(o, k + 1))
        assert S.verified(S.digest), 'resumed flow did not verify'
        print('FRONTRUN-OK: merged begin sent by another sender, honest prover resumed from the StateRecorded log, statement verified')
        sys.exit(0)
    data = S.begin_data(S.packet, S.digest)
    ok, out = node.call(S.entry, data); assert ok
    st0 = S.begin_state(out)
    rec = node.send(S.entry, data); assert int(rec['status'], 16) == 1
    check_recorded(rec, 0, st0)
    honest0 = S.step_data(0, st0, S.chunk(S.packet, 0))
    ok, out = node.call(S.entry, honest0); assert ok
    honest1_state = S.state_of(out, 1)
    # a re-encoded chunk 0 the entry accepts: the first literal run of 2 or more hashes in the hash section is split in two commands,
    # which decodes to the same hashes but is other calldata, so another running hash, state and key
    chunk = S.chunk(S.packet, 0); fb = S.steps[0]['field_bytes']; at = fb; other = None
    # only the dictionary part of the hash section can be re-encoded (a depth-first build's multiproof payload is canonical)
    dict_hashes = sum(cnt for _, cnt, _ in S.steps[0]['hashes']); seen = 0
    while at < len(chunk) and seen < dict_hashes:
        cmd = int.from_bytes(chunk[at:at + 2], 'big')
        if cmd & 0x8000:
            n = cmd & 0x7fff; lit = chunk[at + 2:at + 2 + 32 * n]; seen += n
            if n >= 2:
                other = chunk[:at] + (0x8001).to_bytes(2, 'big') + lit[:32] + (0x8000 + n - 1).to_bytes(2, 'big') + lit[32:] + chunk[at + 2 + 32 * n:]
                break
            at += 2 + 32 * n
        else:
            at += 2; seen += 1
    if other is None and S.dfs:
        # nothing to re-encode: the encoding is unique, so the front-runner can only send the honest chunk (same state), from another sender
        other = chunk
    assert other, 'no literal run of 2 or more in chunk 0'
    evil = S.step_data(0, st0, other)
    ok, o = node.call(S.entry, evil); assert ok, ('the re-encoded chunk is refused', o)
    evil_state = S.state_of(o, 1)
    if other == chunk: assert evil_state == honest1_state; print('depth-first build: the chunk has one encoding; the front-runner sends the same chunk')
    else:
        assert evil_state != honest1_state, 'same state: not a re-encoding'
        print('re-encoded chunk accepted (first literal run split in two); another running hash')
    rec = node.send(S.entry, evil, sender=1); assert int(rec['status'], 16) == 1       # the front-runner
    check_recorded(rec, 1, evil_state)
    ok, why = node.call(S.entry, honest0); assert not ok and why == 'StateNotPending()', why   # the honest tx is dead
    # the honest prover resumes from the log alone
    cur = state_from_log(rec, 1); assert cur == evil_state
    for k in range(1, S.n):
        d = S.step_data(k, cur, S.chunk(S.packet, k)); ok, o = node.call(S.entry, d); assert ok, (k, o)
        rec = node.send(S.entry, d); assert int(rec['status'], 16) == 1
        if k + 1 < S.n: cur = check_recorded(rec, k + 1, S.state_of(o, k + 1))
        else:
            (l,) = logs_of(rec, T_VER); assert bytes.fromhex(l['topics'][1][2:]) == S.digest
    assert S.verified(S.digest), 'resumed flow did not verify'
    print('FRONTRUN-OK: honest step reverted, resumed from the StateRecorded log, statement verified')
finally:
    node.revert(snap)
