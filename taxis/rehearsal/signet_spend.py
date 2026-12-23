"""The Sepolia + signet rehearsal of txBTC generation one, Bitcoin side (run on the box with python3 -I).

  listing  <work>                 the listing from the makers' .block files (m0.lock.block, m1.lock.block): points,
                                  commitments, roots, proofs, the ordinary key, the script and its program
  spend    <work> <funding.json> <wif file> <dest addr> <change vout> <child fee sats>
                                  the opener on signet: the seeds the gate proof opened (m0.lock.seed, m1.lock.seed),
                                  checked against the listing (Python and the Rust journal), one GPU search, sign,
                                  journal the parent, wipe the seeds, five broken spends refused by the model and by
                                  testmempoolaccept, then the TRUC package (parent + child) to the signet node

The structure follows genone_regtest_int.py's spend step; the miners are signet's, so the package goes to the public
mempool through this node. OPENSSL_CONF must switch on the legacy provider (RIPEMD-160).
"""
import hashlib
import json
import os
import secrets
import subprocess
import sys
import time

PQSB = '/root/src/taxis/pqsb'
QSB2 = '/root/pqsb/pqai-btc-everything/implementation-app'
SOLVER = QSB2 + '/solver/search'
OPENER = '/root/src/taxis/target/release/genone_opener'
CLI = ['/root/bitcoin-31.0/bin/bitcoin-cli', '-signet', '-datadir=/root/signet']
sys.path.insert(0, PQSB)
import genone  # noqa: E402
import genone_opener as op  # noqa: E402
import genone_opener_rs  # noqa: E402
from genone_regtest import solver_search, P2A  # noqa: E402

LAYOUT = 'l80x2'


def log(*x):
    print(*x, flush=True)


def call(method, *args):
    p = subprocess.run(CLI + [method] + [a if isinstance(a, str) else json.dumps(a) for a in args], capture_output=True, text=True)
    if p.returncode != 0:
        raise RuntimeError(f'{method}: {p.stderr.strip()}')
    out = p.stdout.strip()
    try:
        return json.loads(out)
    except ValueError:
        return out


def try_call(method, *args):
    try:
        return True, call(method, *args)
    except RuntimeError as e:
        return False, str(e)


def read_block(path):
    d = {}
    for line in open(path):
        k, _, v = line.strip().partition(' ')
        d[k] = v
    return dict(slot=int(d['slot']), point=d['point'], proof=d['proof'], com_root=d['com_root'], commitments=d['commitments'].split(','))


def listing(work, Q):
    blocks = genone.LAYOUTS[LAYOUT]
    parts = [read_block(os.path.join(work, f'm{k}.lock.block')) for k in range(len(blocks))]
    assert [p['slot'] for p in parts] == list(range(len(blocks)))
    for p in parts:
        assert hashlib.sha256(b''.join(bytes.fromhex(c) for c in p['commitments'])).hexdigest() == p['com_root'], 'a block root'
    pub = genone.sum_points([bytes.fromhex(p['point']) for p in parts], Q)
    script = genone.script_of_blocks([[bytes.fromhex(c) for c in p['commitments']] for p in parts], pub, blocks, Q)
    out = dict(layout=LAYOUT, points=[p['point'] for p in parts], com_roots=[p['com_root'] for p in parts],
               commitments=[p['commitments'] for p in parts], proofs=[p['proof'] for p in parts], ordinary_key=pub.hex(),
               program=hashlib.sha256(script).hexdigest(), script=script.hex(), script_bytes=len(script),
               address=Q[4].p2wsh_address('signet', script))
    json.dump(out, open(os.path.join(work, 'listing.json'), 'w'), indent=1)
    log('program', out['program'], 'script bytes', len(script), 'address', out['address'])


def spend(work, Q, funding, wif_file, dest, change_vout, child_fee):
    from qsb2 import model
    from qsb2.tx import Tx, Input, SEQ_NO_RELATIVE
    ecc, pr = Q[0], Q[2]
    blocks = genone.LAYOUTS[LAYOUT]
    lst = json.load(open(os.path.join(work, 'listing.json')))
    pay = json.load(open(funding))
    fid, vout, amount = pay['txid'], pay['vout'], pay['sats']
    rep = dict(layout=LAYOUT, program=lst['program'], funding=f'{fid}:{vout}', sats=amount)
    journal = genone_opener_rs.RsJournal(os.path.join(work, 'journal.log'), OPENER)
    dest_spk = bytes.fromhex(call('validateaddress', dest)['scriptPubKey'])
    G1 = genone.make_class(Q)
    seeds = []
    for k in range(len(blocks)):
        path = os.path.join(work, f'm{k}.lock.seed')
        assert os.stat(path).st_mode & 0o077 == 0, 'an opened seed is the opener\'s alone'
        seeds.append(bytes.fromhex(open(path).read().strip()))
    sec = op.Secrets(seeds)
    del seeds
    lock = G1.from_seeds(sec.seeds(), blocks)
    info = op.check_listing(lock, lst, blocks, Q)
    rep['checked'] = journal.check(lst, sec.seeds(), f'{fid}:{vout}')
    assert rep['checked'] == info, 'the two checks disagree'
    journal.begin_search()
    tx = Tx(3, 0)
    tx.inputs.append(Input(fid, vout, SEQ_NO_RELATIVE | 1))
    tx.outputs = [(amount, dest_spk), (0, P2A)]
    t0 = time.time()
    sol, how = solver_search(lock, tx, amount, SOLVER, Q, log)
    how['wall_seconds'] = round(time.time() - t0, 1)
    rep['search'] = how
    W = lock.witness(tx, amount, sol)
    tx.inputs[0].witness = W
    raw = tx.serialize().hex()
    wtxid = hashlib.sha256(hashlib.sha256(tx.serialize()).digest()).digest()[::-1].hex()
    journal.signed(raw, tx.txid(), wtxid)
    sec.wipe()
    journal.wiped('seeds (the parent never changes, so nothing after this needs them)')
    for k in range(len(blocks)):          # the opened seeds go too: overwrite, then remove
        path = os.path.join(work, f'm{k}.lock.seed')
        n = os.stat(path).st_size
        with open(path, 'r+b') as f:
            f.write(b'\0' * n); f.flush(); os.fsync(f.fileno())
        os.unlink(path)
    good, why, _ = model.run(lock.script, W[:-1], tx, 0, amount, legacy=False)
    assert good, why
    rep['parent'] = dict(txid=tx.txid(), wtxid=wtxid, vsize=tx.vsize(), weight=tx.weight(), witness_items=len(W))
    log('parent', json.dumps(rep['parent']))
    try:
        journal.begin_search(); rep['second_search'] = 'ALLOWED (bug)'
    except op.JournalError as e:
        rep['second_search'] = f'refused: {e}'
    # the broken spends: the qsb2 model and this node's mempool policy and consensus checks (testmempoolaccept)
    h = lock.h
    def grp(i): return 1 + 5 * (h - 1 - i)
    def variant(Wv, outs=None):
        v = Tx(3, tx.locktime); v.inputs.append(Input(fid, vout, tx.inputs[0].sequence, witness=Wv))
        v.outputs = list(outs or tx.outputs)
        return v
    cases = {}
    last_block = lock.pos_block.index(len(blocks) - 1)
    Wf = list(W); Wf[grp(last_block) + 2] = ecc.der(pr.r, secrets.randbelow(ecc.N // 2))
    cases['forged opening, last maker'] = variant(Wf)
    dig = lock.digests(tx, amount)
    Wk = list(W); Wk[0] = ecc.der(*ecc.sign(sum(lock.shares[:-1]) % ecc.N, dig[-1]))
    cases['ordinary key missing one share'] = variant(Wk)
    Wx = list(W)
    others = [j for j in range(lock.n) if lock.block_of[j] != len(blocks) - 1]
    for i in range(h):
        if lock.pos_block[i] == len(blocks) - 1: Wx[grp(i) + 2] = lock.openings[others[i]]
    cases['last block opened with another maker\'s openings'] = variant(Wx)
    keep = [i for i in range(h) if lock.pos_block[i] != len(blocks) - 1]
    Wm = [W[0]] + [x for i in reversed(range(h)) if i in keep for x in W[grp(i):grp(i) + 5]] + [W[-1]]
    cases['last maker\'s component missing'] = variant(Wm)
    cases['same witness, one satoshi less to the opener'] = variant(W, [(amount - 1, dest_spk), (0, P2A)])
    for name, v in list(cases.items()):
        okm, whym, _ = model.run(lock.script, v.inputs[0].witness[:-1], v, 0, amount, legacy=False)
        res = call('testmempoolaccept', [v.serialize().hex()])[0]
        assert not okm and not res.get('allowed'), name
        cases[name] = dict(model=whym, node=res.get('reject-reason'))
        log('refused:', name, '|', cases[name]['node'])
    rep['refusals'] = cases
    rep['parent_alone'] = call('testmempoolaccept', [raw])[0].get('reject-reason')
    # the child: the anchor and the funder's change, to the funder's address, paying the package's fee
    ch = pay['change']
    child = call('createrawtransaction', [{'txid': tx.txid(), 'vout': 1}, {'txid': fid, 'vout': int(change_vout)}],
                 [{dest: f'{(ch["sats"] - int(child_fee)) / 1e8:.8f}'}], 0, False, 3)
    s = call('signrawtransactionwithkey', child, [open(wif_file).read().strip()],
             [{'txid': tx.txid(), 'vout': 1, 'scriptPubKey': P2A.hex(), 'amount': 0},
              {'txid': fid, 'vout': int(change_vout), 'scriptPubKey': ch['spk'], 'amount': f'{ch["sats"] / 1e8:.8f}'}])
    assert s['complete'], s.get('errors')
    rep['child'] = dict(txid=call('decoderawtransaction', s['hex'])['txid'], fee=int(child_fee))
    rep['package_test'] = call('testmempoolaccept', [raw, s['hex']])
    sub = op.Submitter(journal, miners=[], public=('signet', call), timeout=float(os.environ.get('WAIT', 7200)), poll=30, log=log)
    route, _, got = sub.submit(s['hex'])
    rep['submit'] = dict(route=route, confirmed_in=got and got['blockhash'])
    rep['lock_output_spent'] = call('gettxout', fid, vout) in (None, '', {})
    rep['journal'] = [dict((k, v) for k, v in r.items() if k != 'parent') for r in journal.records()]
    json.dump(rep, open(os.path.join(work, 'spend.json'), 'w'), indent=1, default=str)
    log('report', os.path.join(work, 'spend.json'))


if __name__ == '__main__':
    Q = genone.use_qsb2(QSB2)
    step, work = sys.argv[1], sys.argv[2]
    if step == 'listing':
        listing(work, Q)
    elif step == 'spend':
        spend(work, Q, *sys.argv[3:8])
    else:
        raise SystemExit(__doc__)
