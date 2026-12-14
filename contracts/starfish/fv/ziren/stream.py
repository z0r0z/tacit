"""Shared helpers for the Ziren shrink verifier checks: a local node, the streaming entry (begin-steps-v3) and Ziren's native verifier.

Environment: GEN = OPSuccinct's contracts/ziren-shrink-verifier/native (two_step.py, transport.py); the build directory, the
fixture directory (raw.bin, statement.json, compiled/program.json) and a measure.py output for the build come from the caller.
"""
import json, os, subprocess, sys, time, urllib.request
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, os.environ['GEN'])
from transport import encode_zero_runs  # noqa: E402
from two_step import begin_wire, chunk_bytes  # noqa: E402
from Crypto.Hash import keccak  # noqa: E402

P = 0x7f000001
CAP = 16_777_216


def kh(b): return keccak.new(digest_bits=256, data=b).digest()
def sel(s): return kh(s.encode())[:4]
def word(n): return n.to_bytes(32, 'big')
def pad(b): return bytes(b) + bytes((-len(b)) % 32)


ERRS = ('StateNotPending()', 'StepRejected()', 'InvalidPacket()', 'InvalidKernel(uint256)', 'InvalidFieldBuffer()',
        'InvalidRegisterUpdate(uint256)', 'InvalidWhir(uint256)', 'InvalidTranscriptShape()', 'InvalidHashDictionary()')
ERR = {sel(s): s for s in ERRS}


class Node:
    def __init__(self, rpc):
        self.rpc_url = rpc
        self.accounts = self.rpc('eth_accounts', [])['result']

    def rpc(self, meth, params, timeout=900):
        q = urllib.request.Request(self.rpc_url, json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': meth, 'params': params}).encode(),
                                   {'Content-Type': 'application/json'})
        with urllib.request.urlopen(q, timeout=timeout) as f:
            return json.load(f)

    def call(self, to, data, gas=CAP, sender=0):
        r = self.rpc('eth_call', [{'from': self.accounts[sender], 'to': to, 'data': '0x' + data.hex(), 'gas': hex(gas)}, 'latest'])
        if 'error' in r:
            d = r['error'].get('data') or ''
            d = d if isinstance(d, str) else d.get('data', '') if isinstance(d, dict) else ''
            raw = bytes.fromhex(d[2:]) if d.startswith('0x') else b''
            why = ERR.get(raw[:4], raw[:4].hex() or r['error'].get('message', ''))
            if len(raw) == 36: why += '(' + str(int.from_bytes(raw[4:36], 'big')) + ')'
            return False, why
        return True, bytes.fromhex(r['result'][2:])

    def send(self, to, data, gas=CAP, sender=0):
        tx = {'from': self.accounts[sender], 'data': '0x' + data.hex(), 'gas': hex(gas), 'gasPrice': hex(10**9)}
        if to: tx['to'] = to
        r = self.rpc('eth_sendTransaction', [tx])
        assert 'result' in r, r
        for _ in range(1200):
            rec = self.rpc('eth_getTransactionReceipt', [r['result']])['result']
            if rec: return rec
            time.sleep(.05)
        raise RuntimeError('receipt timeout')

    def snapshot(self): return self.rpc('evm_snapshot', [])['result']
    def revert(self, i): assert self.rpc('evm_revert', [i])['result'] is True


class Stream:
    """One fresh streaming entry over the measured kernels, WHIR tail and closing module."""

    def __init__(self, node, build, fixture, measured):
        self.node = node; self.fixture_dir = str(fixture)
        two = json.load(open(measured))
        manifest = json.load(open(Path(build) / 'native.json'))
        self.layout = manifest['two_step']; assert self.layout['abi'] in ('begin-steps-v3', 'begin-steps-v4-dfs', 'begin-steps-v5-merged', 'begin-steps-v5-merged-dfs')
        self.dfs = self.layout['abi'].endswith('dfs'); self._payloads = {}
        self.first = 1 if self.layout.get('merge_first') else 0   # the first step is run inside begin
        self.steps = self.layout['steps']; self.n = len(self.steps)
        m = json.load(open(Path(fixture) / 'compiled/program.json'))
        self.program = m; self.meta = m['metadata']
        self.nf, self.nh = self.meta['field_count'], self.meta['hash_count']
        self.packet = open(Path(fixture) / 'raw.bin', 'rb').read()
        self.digest = bytes.fromhex(json.load(open(Path(fixture) / 'statement.json'))['output_digest'][2:])
        deployed = json.load(open(Path(build) / 'deployments.json')); modules = [x['address'] for x in deployed]
        artifact = json.load(open(Path(build) / 'entry-artifact.json'))
        ctor = word(96) + word(int(two['whir_address'], 16)) + word(int(two['closing_module_address'], 16)) + word(len(modules)) + \
            b''.join(word(int(a, 16)) for a in modules)
        rec = node.send(None, bytes.fromhex(artifact['bytecode']['object'].removeprefix('0x')) + ctor, CAP)
        assert int(rec['status'], 16) == 1
        self.entry = rec['contractAddress']

    # payloads
    def begin_data(self, p, d, transport=True, blank=True):
        try:
            return self._begin_data(p, d, transport, blank)
        except ValueError:
            # The off-chain encoder refuses a packet whose shape is not the profile's; send it untransported and unblanked.
            return self._begin_data(p, d, False, False)

    def _begin_data(self, p, d, transport, blank):
        if blank: wire = begin_wire(bytes(p), self.layout, self.nf, self.nh, transport)
        else: wire = encode_zero_runs(bytes(p), self.nf, self.nh, 8) if transport else bytes(p)
        if self.first:
            return self.begin_with_chunk(wire, d, self.chunk(p, 0))
        return sel('begin(bytes,bytes32)') + word(64) + d + word(len(wire)) + pad(wire)

    @staticmethod
    def begin_with_chunk(wire, d, chunk):
        """begin of a merged build: the wire, then the first step's chunk."""
        return sel('begin(bytes,bytes32,bytes)') + word(96) + d + word(96 + 32 + len(pad(wire))) + word(len(wire)) + pad(wire) + word(len(chunk)) + pad(chunk)

    def begin_state(self, ret):
        """The state begin returns: index 0, or index 1 when begin also ran the first step."""
        return self.state_of(ret, self.first)

    def payloads(self, p):
        """Depth-first payloads of a packet (cached); None when the encoder refuses it (a root or a replay that does not hold)."""
        key = kh(bytes(p))
        if key not in self._payloads:
            import dfs_transport
            if not hasattr(self, '_dfs_load'): self._dfs_load = dfs_transport.load(Path(self.fixture_dir))
            module, manifest, c = self._dfs_load
            try: self._payloads[key] = dfs_transport.segment_payloads(c, manifest, bytes(p), self.digest, self.layout)[0]
            except (ValueError, IndexError, AssertionError, KeyError): self._payloads[key] = None
        return self._payloads[key]

    def chunk(self, p, k):
        try:
            if self.dfs:
                pay = self.payloads(p)
                if pay is None: return b''
                return chunk_bytes(bytes(p), self.layout, k, self.nf, pay.get(k))
            return chunk_bytes(bytes(p), self.layout, k, self.nf)
        except (ValueError, IndexError): return b''

    @staticmethod
    def step_data(k, state, chunk):
        return sel('step(uint256,bytes,bytes)') + word(k) + word(96) + word(96 + 32 + len(pad(state))) + word(len(state)) + pad(state) + \
            word(len(chunk)) + pad(chunk)

    def state_of(self, ret, k):
        size = self.steps[k]['state_bytes']
        assert ret[:64] == word(32) + word(size) and len(ret) == 64 + size + (-size) % 32 and not any(ret[64 + size:]), 'malformed state'
        return ret[64:64 + size]

    def flag(self, name, arg):
        ok, out = self.node.call(self.entry, sel(name + '(bytes32)') + arg); assert ok and len(out) == 32 and int.from_bytes(out, 'big') in (0, 1)
        return out == word(1)

    def verified(self, d):
        ok, out = self.node.call(self.entry, sel('verify(bytes,bytes32)') + word(64) + d + word(0)); assert ok
        assert (out == word(1)) == self.flag('verified', d)
        return out == word(1)

    @staticmethod
    def key_of(k, state): return kh(state[:32] + word(k) + kh(state))

    def run(self, p, d, transport=True, blank=True, sender=lambda k: 0):
        """begin then every step, each as a transaction (call first, then send), from a fresh snapshot: (stage, reason)."""
        node = self.node; s = node.snapshot()
        try:
            assert not self.flag('verified', d)
            data = self.begin_data(p, d, transport, blank)
            ok, out = node.call(self.entry, data, sender=sender(-1))
            rec = node.send(self.entry, data, sender=sender(-1)); assert int(rec['status'], 16) == int(ok), ('begin call/tx disagree', out)
            if not ok: return 'begin', out
            st = self.begin_state(out)
            for k in range(self.first, self.n):
                data = self.step_data(k, st, self.chunk(p, k))
                ok, out = node.call(self.entry, data, sender=sender(k))
                rec = node.send(self.entry, data, sender=sender(k)); assert int(rec['status'], 16) == int(ok), ('step call/tx disagree', k, out)
                if not ok:
                    assert not self.flag('verified', d)
                    return f'step{k}', out
                if k + 1 < self.n: st = self.state_of(out, k + 1)
            assert self.verified(d), 'every step passed but the statement is not verified'
            return 'accepted', 'verified'
        finally:
            node.revert(s)


def native(exporter, fixture, packet, scratch):
    """Ziren's native verifier on a raw packet (export_fixture verify-packet; it exits 0 either way)."""
    path = Path(scratch) / 'mutant.bin'; path.write_bytes(bytes(packet))
    r = subprocess.run(['nice', '-n', '15', exporter, 'verify-packet', str(fixture), str(path), '--derived'], capture_output=True, text=True)
    if 'native-accepted' in r.stdout: return 'accept', ''
    return 'reject', (r.stdout + r.stderr).strip().splitlines()[-1][:160] if (r.stdout + r.stderr).strip() else 'no output'


def slots(x, path=(), acc=None):
    """Every field and hash slot of the schema with its path (list indices kept)."""
    acc = [] if acc is None else acc
    if isinstance(x, dict):
        if set(x) == {'f'}: acc.append(('f', x['f'], path))
        elif set(x) == {'h'}: acc.append(('h', x['h'], path))
        else:
            for k, v in x.items(): slots(v, path + (k,), acc)
    elif isinstance(x, list):
        for i, v in enumerate(x): slots(v, path + (i,), acc)
    return acc


def klass(path): return '/'.join(str(p) for p in path if not isinstance(p, int))
