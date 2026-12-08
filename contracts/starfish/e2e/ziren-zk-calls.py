#!/usr/bin/env python3
"""The hash leg's settlement of one zero-knowledge shrink proof, as the v2 leader sends it (`starfish-leader/ziren.mjs`, `{out}.calls`).

    ziren-zk-calls.py --shrink <zk_shrink.bin> --public-values <committed bytes> --expect 0x<block's public values> \
        --out <dir> [--encoder <module.py>]

The proof file is decoded again here, strictly, by the reference decoder (`zk/zkwire.py`, which the on-chain decoder is written
against): a file it refuses is never encoded. The committed bytes must be the block's public values; the digest `begin` names is their
SHA-256, as `ZirenBlockVerifier` computes it from the landing's words.

The on-chain packet and its calls are the encoder's: a Python module with

    ENCODING = '<name>'
    def encode(proof: bytes, decoded: dict, proof_start: int, digest: bytes) -> (packet: bytes, calls: list[dict])

where `decoded` and `proof_start` are `zkwire.decode_all`'s and each call is one of the leader's (`{data}`, `{step, chunk}`, either
with an optional `gas`). An encoder may also be a command (`zk/zk-packet-encoder`, the generator's, is the default when present: its packet is the proof
re-encoded for the verifier, which it rebuilds byte for byte). Without one, the provisional `raw-v0` whose packet is the
proof's bytes after the key (the verifier pins the key by its id) cut into a `begin(head, digest)` and `step(k, state, chunk)`s of at
most one public-mempool transaction each: the transport the streaming verifier of main's shrink takes, until the zk verifier's
layout is fixed. Writes <dir>/packet.bin, <dir>/calls (one JSON object a line) and <dir>/encoding; every call is checked against the
mempool's limit first.
"""
import argparse
import hashlib
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
MEMPOOL_CALLDATA = 131_072 - 256
STATE_BOUND = 8_192
TX_GAS_CAP = 16_777_216


BEGIN = bytes.fromhex('855c6b8a')  # begin(bytes,bytes32)


word = lambda n: n.to_bytes(32, 'big')
pad = lambda b: b + bytes((-len(b)) % 32)


def begin_data(head, digest):
    return BEGIN + word(64) + digest + word(len(head)) + pad(head)


def step_size(chunk):
    # step(k, state, chunk): selector, index, two offsets, then each bytes with its length, padded, the state within its bound
    return 4 + 32 * 5 + len(pad(chunk)) + STATE_BOUND


class RawV0:
    """The provisional encoder: see the module documentation."""
    ENCODING = 'raw-v0'

    @staticmethod
    def encode(proof, decoded, proof_start, digest):
        packet = proof[proof_start:]
        head_room = MEMPOOL_CALLDATA - len(begin_data(b'', digest)) - 32
        step_room = (MEMPOOL_CALLDATA - step_size(b'')) // 32 * 32
        head, rest = packet[:head_room], packet[head_room:]
        calls = [{'data': '0x' + begin_data(head, digest).hex()}]
        for k in range(0, len(rest), step_room):
            calls.append({'step': k // step_room, 'chunk': '0x' + rest[k:k + step_room].hex()})
        return packet, calls


class Command:
    """An encoder that is a command, as the generator's `zk/zk-packet-encoder`: `<cmd> <zk_shrink.bin> <committed 0x> <out dir>`, which
    writes packet.bin and calls (and shape.json) there."""
    def __init__(s, path):
        s.path, s.ENCODING = path, path.name

    def encode(s, proof, decoded, proof_start, digest, shrink=None, committed=None):
        import subprocess, tempfile
        out = Path(tempfile.mkdtemp())
        subprocess.run([str(s.path), str(shrink), '0x' + committed.hex(), str(out)], check=True)
        calls = [json.loads(l) for l in (out / 'calls').read_text().splitlines() if l.strip()]
        return (out / 'packet.bin').read_bytes(), calls


GENERATOR = HERE / 'zk' / 'zk-packet-encoder'


def load_encoder(path):
    if path is None:
        path = GENERATOR if GENERATOR.exists() else None
    if path is None:
        return RawV0
    if path.suffix != '.py':
        return Command(path)
    spec = importlib.util.spec_from_file_location('zk_packet_encoder', path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def check_calls(calls):
    for i, c in enumerate(calls):
        if 'data' in c:
            n = len(bytes.fromhex(c['data'].removeprefix('0x')))
        elif 'step' in c and isinstance(c['step'], int) and c['step'] >= 0:
            n = step_size(bytes.fromhex(c['chunk'].removeprefix('0x')))
        else:
            sys.exit(f'call {i} is neither {{data}} nor {{step, chunk}}')
        if n > MEMPOOL_CALLDATA:
            sys.exit(f'call {i} carries {n} bytes, more than one public-mempool transaction holds')
        if 'gas' in c and not (isinstance(c['gas'], int) and 0 < c['gas'] <= TX_GAS_CAP):
            sys.exit(f'call {i} names {c["gas"]} gas, more than one transaction may carry')


def main():
    a = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    a.add_argument('--shrink', type=Path, required=True)
    a.add_argument('--public-values', type=Path, required=True)
    a.add_argument('--expect', required=True)
    a.add_argument('--out', type=Path, required=True)
    a.add_argument('--encoder', type=Path)
    args = a.parse_args()
    sys.path.insert(0, str(HERE / 'zk'))
    import zkwire

    proof = args.shrink.read_bytes()
    try:
        decoded, _, proof_start = zkwire.decode_all(proof)
    except zkwire.Bad as e:
        sys.exit(f'the reference decoder refuses the proof: {e}')
    committed = args.public_values.read_bytes()
    if committed != bytes.fromhex(args.expect.removeprefix('0x')):
        sys.exit('the proof committed other public values than the block')
    digest = hashlib.sha256(committed).digest()
    enc = load_encoder(args.encoder)
    if isinstance(enc, Command):
        packet, calls = enc.encode(proof, decoded, proof_start, digest, args.shrink, committed)
    else:
        packet, calls = enc.encode(proof, decoded, proof_start, digest)
    if not calls:
        sys.exit('the encoder wrote no call')
    check_calls(calls)
    args.out.mkdir(parents=True, exist_ok=True)
    (args.out / 'packet.bin').write_bytes(packet)
    (args.out / 'calls').write_text(''.join(json.dumps(c) + '\n' for c in calls))
    (args.out / 'encoding').write_text(enc.ENCODING + '\n')
    print(f'{enc.ENCODING}: packet {len(packet)} bytes, {len(calls)} calls, digest 0x{digest.hex()}', file=sys.stderr)


if __name__ == '__main__':
    main()
