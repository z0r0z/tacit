"""A PQSB SegWit lock (EspressoSystems/PQSB, `qsb2`, MIT) derived from a 32-byte seed, for a Praxis lock that encrypts
the seed instead of a secp256k1 key (`praxis seed` / `praxis open-seed`).

`qsb2`'s `TagLock.level` draws its secrets from Python's `secrets` module. Here the same code runs with that module
swapped for a stream of SHA-256 blocks keyed by the seed, so the maker and the opener derive the same lock, byte for
byte, from the seed alone. The maker derives only the script (to fund it) and forgets the seed; the opener derives
the whole `lock.json` and spends it with `python3 -m qsb2 p2wsh spend`.

    python3 seedlock.py address <seed file> --level 88 --network signet --qsb2 <implementation-app dir>
    python3 seedlock.py lock    <seed file> --level 88 --network signet --qsb2 <dir> --out lock.json   (secrets: 0600)

The stream: block i = SHA-256("tacit-praxis/pqsb-keys/v1" || seed || u16be level || u64be i). randbelow(n) takes
ceil(bits(n)/8) bytes, masks them to bits(n) bits and draws again while the value is n or more; shuffle is
Fisher-Yates from the last place down with randbelow(i + 1).
"""
import argparse
import hashlib
import json
import os
import sys

TAG = b'tacit-praxis/pqsb-keys/v1'


class Stream:
    def __init__(self, seed, level):
        if len(seed) != 32: raise ValueError('the seed is 32 bytes')
        self.key = TAG + seed + level.to_bytes(2, 'big')
        self.i, self.buf = 0, b''

    def take(self, n):
        while len(self.buf) < n:
            self.buf += hashlib.sha256(self.key + self.i.to_bytes(8, 'big')).digest()
            self.i += 1
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def randbelow(self, n):
        if n < 1: raise ValueError('randbelow needs n >= 1')
        k = n.bit_length()
        while True:
            x = int.from_bytes(self.take((k + 7) // 8), 'big') & ((1 << k) - 1)
            if x < n: return x

    def shuffle(self, x):
        for i in range(len(x) - 1, 0, -1):
            j = self.randbelow(i + 1)
            x[i], x[j] = x[j], x[i]


class _Secrets:
    """what qsb2.p2wsh uses of the `secrets` module, from the stream"""
    def __init__(self, stream): self.s = stream
    def randbelow(self, n): return self.s.randbelow(n)
    def SystemRandom(self): return self.s


def derive(seed, level, qsb2_dir):
    """the TagLock of `level` the seed gives"""
    if qsb2_dir not in sys.path: sys.path.insert(0, qsb2_dir)
    from qsb2 import p2wsh, p2wsh_tags
    saved = p2wsh.secrets
    p2wsh.secrets = _Secrets(Stream(seed, level))
    try:
        return p2wsh_tags.TagLock.level(level)
    finally:
        p2wsh.secrets = saved


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['address', 'lock'])
    ap.add_argument('seed_file')
    ap.add_argument('--level', type=int, required=True)
    ap.add_argument('--network', default='signet')
    ap.add_argument('--qsb2', required=True, help='the implementation-app directory of a PQSB checkout')
    ap.add_argument('--out')
    a = ap.parse_args()
    seed = bytes.fromhex(open(a.seed_file).read().strip())
    lock = derive(seed, a.level, a.qsb2)
    from qsb2 import p2wsh_tags
    from qsb2.tx import p2wsh_address
    # the same seed must give the same lock: derive it twice
    again = derive(seed, a.level, a.qsb2)
    if again.script != lock.script: raise SystemExit('the derivation is not deterministic')
    wsh = hashlib.sha256(lock.script).digest()
    print(json.dumps(dict(level=a.level, network=a.network, script_bytes=len(lock.script), ops=lock.ops(),
                          witness_script_sha256=wsh.hex(), script_pubkey='0020' + wsh.hex(),
                          address=p2wsh_address(a.network, lock.script))))
    if a.mode == 'lock':
        if not a.out: raise SystemExit('lock needs --out')
        fd = os.open(a.out, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, 'w') as f: json.dump(p2wsh_tags.to_json(lock, a.network), f)


if __name__ == '__main__':
    main()
