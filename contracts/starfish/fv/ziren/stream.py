"""Shared helpers for the Ziren shrink verifier checks: a local node, the streaming entry and Ziren's native verifier.

The streaming entry comes in two shapes (the build's native.json `two_step.abi`), and `Stream` drives the ones its caller names in
`abis`, refusing any other (a tool written for one shape never runs on another by accident; the default is the first shape only):
  * `begin-steps-v3`: `begin(bytes,bytes32)` records state 0, steps are numbered from 0.
  * `begin-steps-v5-merged-dfs` (the deployed beta entry, built with `--dfs-merkle --merge-first-step`): `begin(bytes,bytes32,bytes)`
    takes the first WHIR step's chunk itself and records state 1, steps are numbered from 1, and every chunk ends with the
    generator's depth-first Merkle payload (dfs_transport.py), which `Stream.chunk` computes from the packet with the generator's
    reference run of the approved program (slow, so it is kept per packet).
`Stream.first` is the index of the state `begin` records and of the first `step` a flow sends (0 or 1).

Environment: GEN = OPSuccinct's contracts/ziren-shrink-verifier/native (two_step.py, transport.py, dfs_transport.py); the build
directory, the fixture directory (raw.bin, statement.json, compiled/program.json) and a measure.py output for the build come from
the caller.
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
V3 = 'begin-steps-v3'
MERGED_DFS = 'begin-steps-v5-merged-dfs'


def kh(b): return keccak.new(digest_bits=256, data=b).digest()
def sel(s): return kh(s.encode())[:4]
def word(n): return n.to_bytes(32, 'big')
def pad(b): return bytes(b) + bytes((-len(b)) % 32)


ERRS = ('StateNotPending()', 'StepRejected()', 'InvalidPacket()', 'InvalidKernel(uint256)', 'InvalidFieldBuffer()',
        'InvalidRegisterUpdate(uint256)', 'InvalidWhir(uint256)', 'InvalidTranscriptShape()', 'InvalidHashDictionary()',
        # the other custom errors of the generated entry, kernels, WHIR tail and closing module, so a refusal reads by name
        'AssertionFailed(uint256,uint256,uint256)', 'DivisionByZero()', 'IncompleteOutputBinding(uint256)', 'InvalidArithmeticShape()',
        'InvalidClosingInput()', 'InvalidField()', 'InvalidGrinding()', 'InvalidNativeWhirMath()', 'InvalidProgram()',
        'InvalidProofCache()', 'InvalidWhirShape()', 'InvalidWire()')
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

    def __init__(self, node, build, fixture, measured, abis=(V3,)):
        self.node = node
        two = json.load(open(measured))
        manifest = json.load(open(Path(build) / 'native.json'))
        self.layout = manifest['two_step']
        assert self.layout['abi'] in abis, f"the entry is {self.layout['abi']}; this check drives {', '.join(abis)}"
        # merged: begin takes the first WHIR step's chunk and records state 1, so the steps a flow sends are numbered from 1
        self.merged = bool(self.layout.get('merge_first')); self.first = 1 if self.merged else 0
        assert self.merged == self.layout['abi'].startswith('begin-steps-v5-merged'), ('merge_first and the ABI disagree', self.layout['abi'])
        self.dfs = self.layout['abi'].endswith('dfs')   # every WHIR step's chunk ends with the depth-first Merkle payload
        self.fixture = Path(fixture); self._dfs_ctx = None; self._payloads = {}
        self.steps = self.layout['steps']; self.n = len(self.steps)
        m = json.load(open(Path(fixture) / 'compiled/program.json'))
        self.program = m; self.meta = m['metadata']
        self.nf, self.nh = self.meta['field_count'], self.meta['hash_count']
        self.packet = open(Path(fixture) / 'raw.bin', 'rb').read()
        self.digest = bytes.fromhex(json.load(open(Path(fixture) / 'statement.json'))['output_digest'][2:])
        deployed = json.load(open(Path(build) / 'deployments.json')); modules = [x['address'] for x in deployed]
        artifact = json.load(open(Path(build) / 'entry-artifact.json'))
        creation = bytes.fromhex(artifact['bytecode']['object'].removeprefix('0x'))
        if manifest.get('entry_creation_hash'):   # the entry this deploys is the build's pinned one (measure.py asserts the same)
            assert manifest['entry_creation_hash'] == '0x' + kh(creation).hex(), 'entry-artifact.json is not the build\'s pinned entry creation code'
            assert (Path(build) / 'entry-creation.bin').read_bytes() == creation, 'entry-creation.bin differs from entry-artifact.json'
        ctor = word(96) + word(int(two['whir_address'], 16)) + word(int(two['closing_module_address'], 16)) + word(len(modules)) + \
            b''.join(word(int(a, 16)) for a in modules)
        rec = node.send(None, creation + ctor, CAP)
        assert int(rec['status'], 16) == 1
        self.entry = rec['contractAddress']

    # payloads
    def begin_data(self, p, d, transport=True, blank=True, chunk=None):
        """begin's calldata for packet p. The merged shape also sends the first WHIR step's chunk (`chunk`, by default p's own)."""
        try:
            return self._begin_data(p, d, transport, blank, chunk)
        except ValueError:
            # The off-chain encoder refuses a packet whose shape is not the profile's; send it untransported and unblanked.
            return self._begin_data(p, d, False, False, chunk)

    def wire(self, p, transport=True, blank=True):
        """The packet as begin's first argument: every WHIR-only value blank (`blank`), with the entry's transport (`transport`)."""
        if blank: return begin_wire(bytes(p), self.layout, self.nf, self.nh, transport)
        return encode_zero_runs(bytes(p), self.nf, self.nh, 8) if transport else bytes(p)

    def _begin_data(self, p, d, transport, blank, chunk=None):
        return self.begin_call(self.wire(p, transport, blank), d, self.chunk(p, 0) if chunk is None and self.merged else chunk)

    def begin_call(self, wire, d, chunk=None):
        """begin's calldata for a given wire (and, in the merged shape, a given first chunk)."""
        if not self.merged:
            assert chunk is None, 'begin(bytes,bytes32) takes no chunk'
            return sel('begin(bytes,bytes32)') + word(64) + d + word(len(wire)) + pad(wire)
        return sel('begin(bytes,bytes32,bytes)') + word(96) + d + word(96 + 32 + len(pad(wire))) + word(len(wire)) + pad(wire) + \
            word(len(chunk)) + pad(chunk)

    def chunk(self, p, k):
        payload = None
        if self.dfs:
            try: payload = self.payloads(p).get(k)
            except (ValueError, IndexError, AssertionError): return b''   # a packet the generator's reference run refuses
        try: return chunk_bytes(bytes(p), self.layout, k, self.nf, payload)
        except (ValueError, IndexError): return b''

    def payloads(self, p):
        """{step index: depth-first payload} for packet p (the generator's reference run of the approved program: slow, kept per packet)."""
        p = bytes(p)
        if p not in self._payloads:
            import dfs_transport
            if self._dfs_ctx is None: self._dfs_ctx = dfs_transport.load(self.fixture)
            _, approved, compiler = self._dfs_ctx
            if len(self._payloads) >= 4: self._payloads.pop(next(iter(self._payloads)))
            self._payloads[p] = dfs_transport.segment_payloads(compiler, approved, p, self.digest, self.layout)[0]
        return self._payloads[p]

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
            st = self.state_of(out, self.first)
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
