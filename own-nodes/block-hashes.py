#!/usr/bin/env python3
"""A SHA3-256 of every Bitcoin block from genesis, kept in one append-only file.

If SHA-256 is ever broken, block hashes, txids and merkle roots stop naming one block. This file still does: bytes
32*h to 32*h+32 are the SHA3-256 of block h as bitcoind serialises it (witness data included), taken while SHA-256 held.
The coins at any height follow from the blocks, so the file is also enough to check the state a fork would start from.

    block-hashes.py --out FILE                 append up to --depth blocks behind the tip (first run: from genesis)
    block-hashes.py --out FILE --verify        compare your own node with the record; names the first height that differs

It reads bitcoind's REST interface (rest=1) and writes nothing to the node. It never rewrites an entry: when the chain
no longer holds the last recorded block, it appends nothing and exits 2, and a person decides. Prints JSON.

One entry by hand:  bitcoin-cli getblock $(bitcoin-cli getblockhash H) 0 | xxd -r -p | openssl dgst -sha3-256
"""
import argparse
import fcntl
import hashlib
import http.client
import json
import os
import sys
import urllib.parse

N = 32  # bytes per block


class Rest:
    """One kept-alive connection to bitcoind's REST interface."""

    def __init__(self, base):
        u = urllib.parse.urlsplit(base)
        self.host, self.port, self.path = u.hostname, u.port or 80, u.path.rstrip('/')
        self.conn = None

    def get(self, path):
        for attempt in (1, 2):
            try:
                if self.conn is None:
                    self.conn = http.client.HTTPConnection(self.host, self.port, timeout=300)
                self.conn.request('GET', self.path + path)
                r = self.conn.getresponse()
                body = r.read()
                break
            except (OSError, http.client.HTTPException):
                # the node closes idle connections: once more on a fresh one
                self.conn = None
                if attempt == 2:
                    raise
        if r.status != 200:
            raise RuntimeError(f'GET {path}: {r.status} {body[:200]!r}')
        return body

    def tip(self):
        return json.loads(self.get('/chaininfo.json'))['blocks']

    def block_hash(self, height):
        return json.loads(self.get(f'/blockhashbyheight/{height}.json'))['blockhash']

    def entry(self, block_hash):
        return hashlib.sha3_256(self.get(f'/block/{block_hash}.bin')).digest()


def verify(node, record):
    entries, tip = len(record) // N, node.tip()
    for h in range(min(entries, tip + 1)):
        if node.entry(node.block_hash(h)) != record[N * h:N * h + N]:
            return {'ok': False, 'first_difference': h, 'checked': h}, 2
        if h % 10000 == 0:
            print(f'verified to {h} of {entries - 1}', file=sys.stderr, flush=True)
    return {'ok': True, 'checked': min(entries, tip + 1), 'entries': entries}, 0


def extend(node, f, depth, to):
    size = f.seek(0, os.SEEK_END)
    entries = size // N
    last = node.tip() - depth if to is None else to
    if entries:
        f.seek(N * (entries - 1))
        held = f.read(N)
        if node.tip() < entries - 1 or node.entry(node.block_hash(entries - 1)) != held:
            print(f'THE CHAIN DOES NOT HOLD THE RECORDED BLOCK {entries - 1}: nothing appended. '
                  'Find where it differs with --verify before doing anything else.', file=sys.stderr)
            return None, 2
    # a run cut off mid-write leaves part of an entry: that part was never a record
    if size % N:
        f.truncate(N * entries)
    f.seek(N * entries)
    for h in range(entries, last + 1):
        f.write(node.entry(node.block_hash(h)))
        if h % 10000 == 0:
            f.flush()
            print(f'recorded to {h} of {last}', file=sys.stderr, flush=True)
    f.flush()
    os.fsync(f.fileno())
    f.seek(0)
    data = f.read()
    entries = len(data) // N
    if not entries:
        print('nothing to record yet: the tip is not --depth blocks high', file=sys.stderr)
        return None, 1
    height = entries - 1
    return {'height': height, 'block_hash': node.block_hash(height), 'bytes': len(data), 'sha3_256': hashlib.sha3_256(data).hexdigest()}, 0


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('--rest', default='http://127.0.0.1:8332/rest', help="bitcoind's REST base")
    p.add_argument('--out', required=True, help='the record file')
    p.add_argument('--depth', type=int, default=100, help='stop this many blocks behind the tip (default 100)')
    p.add_argument('--to', type=int, help='stop at this height instead')
    p.add_argument('--verify', action='store_true', help='compare the node with the record; writes nothing')
    a = p.parse_args(argv)
    node = Rest(a.rest)
    if a.verify:
        with open(a.out, 'rb') as f:
            result, code = verify(node, f.read())
    else:
        with os.fdopen(os.open(a.out, os.O_RDWR | os.O_CREAT, 0o644), 'r+b') as f:
            try:
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                print('another run is writing the record', file=sys.stderr)
                return 3
            result, code = extend(node, f, a.depth, a.to)
    if result is not None:
        print(json.dumps(result))
    return code


if __name__ == '__main__':
    sys.exit(main())
