#!/usr/bin/env python3
"""ziren-calls.py against each streaming ABI, with stand-in generator modules: the shape of the calls it writes for the leader.

    python3 contracts/starfish/e2e/test_ziren_calls.py
"""
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / 'ziren-calls.py'
STUBS = {
    'reference.py': "import hashlib\ndef kh(b): return hashlib.sha256(b'kh' + b).digest()\n",
    'two_step.py': (
        "def begin_wire(raw, layout, fields, hashes, transport=True): return b'wire'\n"
        "def chunk_bytes(raw, layout, k, fields, dfs_payload=None): return b'chunk%d:' % k + (dfs_payload or b'plain')\n"
    ),
    'dfs_transport.py': (
        "def load(fixtures):\n"
        "    assert (fixtures / 'compiled' / 'program.json').exists(), fixtures\n"
        "    return None, 'approved', 'compiler'\n"
        "def segment_payloads(compiler, approved, raw, output, layout):\n"
        "    assert (compiler, approved, len(output)) == ('compiler', 'approved', 32)\n"
        "    return {k: b'dfs%d' % k for k in range(len(layout['steps']))}, {}\n"
    ),
}


def kh(b):
    return hashlib.sha256(b'kh' + b).digest()


def word(n):
    return n.to_bytes(32, 'big')


def pad(b):
    return b + bytes((-len(b)) % 32)


class Calls(unittest.TestCase):
    words = bytes(range(64))

    def run_for(self, abi, merged):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            gen, build, fx = d / 'gen', d / 'build', d / 'fixture'
            for p in (gen, build, fx / 'compiled'):
                p.mkdir(parents=True)
            for name, body in STUBS.items():
                (gen / name).write_text(body)
            (build / 'native.json').write_text(json.dumps({'proof_bytes': 3, 'two_step': {
                'abi': abi, 'merge_first': merged, 'steps': [{'state_bytes': 64}] * 3}}))
            (fx / 'compiled' / 'program.json').write_text(json.dumps({'metadata': {'field_count': 1, 'hash_count': 1}}))
            (fx / 'raw.bin').write_bytes(b'abc')
            (fx / 'public_values.bin').write_bytes(len(self.words).to_bytes(8, 'little') + self.words)
            r = subprocess.run([sys.executable, '-I', str(SCRIPT), '--generator', str(gen), '--build', str(build),
                                '--program', str(fx / 'compiled' / 'program.json'), '--raw', str(fx / 'raw.bin'),
                                '--public-values', str(fx / 'public_values.bin'), '--expect', '0x' + self.words.hex()],
                               capture_output=True, text=True)
            return r.returncode, [json.loads(x) for x in r.stdout.splitlines()], r.stderr

    def check(self, abi, merged, payload):
        code, calls, err = self.run_for(abi, merged)
        self.assertEqual(code, 0, err)
        digest = hashlib.sha256(self.words).digest()
        chunk = lambda k: b'chunk%d:' % k + payload(k)
        wire = b'wire'
        if merged:
            begin = (kh(b'begin(bytes,bytes32,bytes)')[:4] + word(96) + digest + word(160) + word(4) + pad(wire)
                     + word(len(chunk(0))) + pad(chunk(0)))
        else:
            begin = kh(b'begin(bytes,bytes32)')[:4] + word(64) + digest + word(4) + pad(wire)
        self.assertEqual(calls[0], {'data': '0x' + begin.hex()})
        first = 1 if merged else 0
        self.assertEqual(calls[1:], [{'step': k, 'chunk': '0x' + chunk(k).hex()} for k in range(first, 3)])

    def test_v3(self):
        self.check('begin-steps-v3', False, lambda k: b'plain')

    def test_v4_dfs(self):
        self.check('begin-steps-v4-dfs', False, lambda k: b'dfs%d' % k)

    def test_v5_merged(self):
        self.check('begin-steps-v5-merged', True, lambda k: b'plain')

    def test_v5_merged_dfs_the_final_entry(self):
        self.check('begin-steps-v5-merged-dfs', True, lambda k: b'dfs%d' % k)

    def test_unknown_abi_writes_nothing(self):
        code, calls, err = self.run_for('begin-steps-v9', True)
        self.assertNotEqual(code, 0)
        self.assertEqual(calls, [])
        self.assertIn('not a streaming build', err)


if __name__ == '__main__':
    unittest.main()
