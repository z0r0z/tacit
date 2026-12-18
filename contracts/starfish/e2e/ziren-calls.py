#!/usr/bin/env python3
"""The hash leg's settlement of one proof, as the v2 leader sends it (`starfish-leader/ziren.mjs`, the prover's `{out}.calls`).

One JSON object a line: `{"data": ...}`, the calldata of `begin` (`begin(packet, digest)`, or with a merged build
`begin(packet, digest, chunk)`, which takes segment 0 itself), then `{"step": k, "chunk": ...}` for each later segment of
the streaming build's WHIR tail, which the leader sends as `step(k, state, chunk)` with the state the call before it returned. Every
value is 0x hex.

    ziren-calls.py --generator <OPSuccinct>/contracts/ziren-shrink-verifier/native --build <build> \
        --program <fixtures>/compiled/program.json --raw <proof's raw.bin> --public-values <proof's public_values.bin> \
        [--expect 0x<the block's public values>]

`--build` is the streaming build of the verifier (`build-native.py --two-step`; its `native.json` names one of the ABIs below) and
`--program` the compiled program it was built from: both fix the packet's shape (field and hash counts, which WHIR-only values each
segment reads). `--raw` and `--public-values` are what OPSuccinct's `export_fixture replay <shrink> <out> --derived` wrote for this
proof; its `public_values.bin` is an 8-byte little-endian length and then the committed bytes. The digest `begin` names is SHA-256 of
the committed bytes alone, as `ZirenBlockVerifier` computes it from the landing's words; with `--expect` a proof that committed other
bytes than the block's is refused before any call is written. Nothing here checks the proof: the verifier does, in `begin` and each
`step`.
"""
import argparse
import hashlib
import json
import sys
from pathlib import Path

# The public mempool's limit on one transaction (RLP) less what a transaction adds to its calldata at most (the leader's own margin).
MEMPOOL_CALLDATA = 131_072 - 256
# The streaming builds this writes calls for. `merged`: segment 0 rides in `begin` and steps are numbered from 1. `dfs`: a segment's
# chunk carries the generator's depth-first payload.
ABIS = ('begin-steps-v3', 'begin-steps-v4-dfs', 'begin-steps-v5-merged', 'begin-steps-v5-merged-dfs')
# What the leader allows a carried state when it sizes a step before the call before it has returned.
STATE_BOUND = 8_192


def main():
    a = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    a.add_argument('--generator', type=Path, required=True)
    a.add_argument('--build', type=Path, required=True)
    a.add_argument('--program', type=Path, required=True)
    a.add_argument('--raw', type=Path, required=True)
    a.add_argument('--public-values', type=Path, required=True)
    a.add_argument('--expect', help="the block's public values, 0x hex")
    args = a.parse_args()
    sys.path.insert(0, str(args.generator))
    from reference import kh  # the generator's Keccak-256
    from two_step import begin_wire, chunk_bytes

    manifest = json.loads((args.build / 'native.json').read_text())
    layout = manifest.get('two_step')
    if not layout or layout.get('abi') not in ABIS:
        sys.exit(f'not a streaming build this writes calls for: native.json names no two_step with an ABI of {", ".join(ABIS)}')
    meta = json.loads(args.program.read_text())['metadata']
    raw = args.raw.read_bytes()
    if len(raw) != manifest['proof_bytes']:
        sys.exit(f'a {len(raw)}-byte packet, but this build verifies {manifest["proof_bytes"]}-byte ones: another program or build')
    framed = args.public_values.read_bytes()
    if len(framed) < 8 or int.from_bytes(framed[:8], 'little') != len(framed) - 8:
        sys.exit('public values: not an 8-byte little-endian length and then that many bytes, as export_fixture writes them')
    committed = framed[8:]
    if args.expect is not None and committed != bytes.fromhex(args.expect.removeprefix('0x')):
        sys.exit('the proof committed other public values than the block')
    digest = hashlib.sha256(committed).digest()

    word = lambda n: n.to_bytes(32, 'big')
    pad = lambda b: b + bytes((-len(b)) % 32)
    payloads = {}
    if layout['abi'].endswith('dfs'):
        import dfs_transport
        _, approved, compiler = dfs_transport.load(args.program.resolve().parent.parent)
        payloads, _ = dfs_transport.segment_payloads(compiler, approved, raw, digest, layout)
    chunk_of = lambda k: chunk_bytes(raw, layout, k, meta['field_count'], payloads.get(k))
    merged = bool(layout.get('merge_first'))
    wire = begin_wire(raw, layout, meta['field_count'], meta['hash_count'], True)
    if merged:
        chunk = chunk_of(0)
        begin = (kh(b'begin(bytes,bytes32,bytes)')[:4] + word(96) + digest + word(96 + 32 + len(pad(wire)))
                 + word(len(wire)) + pad(wire) + word(len(chunk)) + pad(chunk))
    else:
        begin = kh(b'begin(bytes,bytes32)')[:4] + word(64) + digest + word(len(wire)) + pad(wire)
    if len(begin) > MEMPOOL_CALLDATA:
        sys.exit(f'begin carries {len(begin)} bytes, more than one public-mempool transaction holds')
    lines = [{'data': '0x' + begin.hex()}]
    for k, step in enumerate(layout['steps']):
        if merged and k == 0:
            continue
        chunk = chunk_of(k)
        # step(k, state, chunk): selector, index, two offsets, then each bytes with its length, padded
        size = 4 + 32 * 5 + len(pad(chunk)) + len(pad(bytes(step['state_bytes'])))
        if step['state_bytes'] > STATE_BOUND or size > MEMPOOL_CALLDATA:
            sys.exit(f'step {k} carries {size} bytes (a {step["state_bytes"]}-byte state), more than one public-mempool transaction holds')
        lines.append({'step': k, 'chunk': '0x' + chunk.hex()})
    sys.stdout.write(''.join(json.dumps(line) + '\n' for line in lines))


if __name__ == '__main__':
    main()
