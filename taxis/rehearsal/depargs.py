#!/usr/bin/env python3
# depargs.py <txid> <relay tip height> : prints the deposit arguments for TaxisWeGate.deposit as JSON
#   headers: the funding block and the blocks after it up to the relay tip (at least 1+2), concatenated, hex
#   height, rawTx (stripped of witness), proof = abi(bytes32[] path, bytes coinbase(stripped), bytes32[] coinbasePath), index
# Data from mempool.space signet. Hashes in internal byte order.
import hashlib, json, sys, urllib.request
B = "https://mempool.space/signet/api"
def get(p, raw=False):
    with urllib.request.urlopen(B + p, timeout=60) as r:
        d = r.read()
    return d if raw else json.loads(d)
def dsha(b): return hashlib.sha256(hashlib.sha256(b).digest()).digest()
def varint(b, i):
    n = b[i]
    if n < 0xfd: return n, i + 1
    if n == 0xfd: return int.from_bytes(b[i+1:i+3], 'little'), i + 3
    if n == 0xfe: return int.from_bytes(b[i+1:i+5], 'little'), i + 5
    return int.from_bytes(b[i+1:i+9], 'little'), i + 9
def strip(tx):
    # remove the segwit marker, flag and witnesses
    if tx[4] != 0 or tx[5] != 1: return tx
    i = 6
    nin, i = varint(tx, i)
    ins_start = 6
    for _ in range(nin):
        i += 36
        l, i = varint(tx, i); i += l + 4
    nout, i = varint(tx, i)
    for _ in range(nout):
        i += 8
        l, i = varint(tx, i); i += l
    body = tx[ins_start:i]
    return tx[:4] + body + tx[-4:]
def path(leaves, idx):
    out = []
    lvl = leaves[:]
    while len(lvl) > 1:
        if len(lvl) % 2: lvl.append(lvl[-1])
        sib = idx ^ 1
        out.append(lvl[sib])
        lvl = [dsha(lvl[k] + lvl[k+1]) for k in range(0, len(lvl), 2)]
        idx //= 2
    return out, lvl[0]
def enc_bytes32_array(a):
    return len(a).to_bytes(32, 'big') + b''.join(a)
def enc_bytes(b):
    pad = (32 - len(b) % 32) % 32
    return len(b).to_bytes(32, 'big') + b + b'\0' * pad
def main():
    txid, tip = sys.argv[1], int(sys.argv[2])
    st = get(f"/tx/{txid}/status")
    assert st["confirmed"], "not confirmed"
    bh, height = st["block_hash"], st["block_height"]
    ids = get(f"/block/{bh}/txids")
    idx = ids.index(txid)
    leaves = [bytes.fromhex(t)[::-1] for t in ids]
    p, root = path(leaves, idx)
    cp, root2 = path(leaves, 0)
    hdr = bytes.fromhex(get(f"/block/{bh}/header", raw=True).decode())
    assert hdr[36:68] == root == root2, "merkle root mismatch"
    raw = strip(bytes.fromhex(get(f"/tx/{txid}/hex", raw=True).decode()))
    assert dsha(raw)[::-1].hex() == txid
    cb = strip(bytes.fromhex(get(f"/tx/{ids[0]}/hex", raw=True).decode()))
    assert dsha(cb)[::-1].hex() == ids[0]
    hs = [hdr]
    for h in range(height + 1, tip + 1):
        hh = get(f"/block-height/{h}", raw=True).decode()
        hs.append(bytes.fromhex(get(f"/block/{hh}/header", raw=True).decode()))
    for a, b in zip(hs, hs[1:]): assert b[4:36] == dsha(a)
    # abi.encode(bytes32[], bytes, bytes32[]): three offsets then the data
    t1 = enc_bytes32_array(p); t2 = enc_bytes(cb); t3 = enc_bytes32_array(cp)
    head = (96).to_bytes(32, 'big') + (96 + len(t1)).to_bytes(32, 'big') + (96 + len(t1) + len(t2)).to_bytes(32, 'big')
    proof = head + t1 + t2 + t3
    print(json.dumps({"height": height, "index": idx, "headers": "0x" + b''.join(hs).hex(), "rawTx": "0x" + raw.hex(),
                      "proof": "0x" + proof.hex(), "nheaders": len(hs), "blockHash": bh}))
main()
