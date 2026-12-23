# Builds the BitcoinHeaderRelay constructor args from the local signet node (run on the box).
# usage: python3 -I checkpoint.py <height>   -> prints JSON {checkpoint:[...], ancestors:[...], times:[...]}
import json, subprocess, sys
CLI = ["/root/bitcoin-31.0/bin/bitcoin-cli", "-signet", "-datadir=/root/signet"]
def cli(*a): return json.loads(subprocess.check_output(CLI + list(a)))
# headers-only node: walk back from the best header by previousblockhash (getblockhash covers only stored blocks)
_tip = max(cli("getchaintips"), key=lambda t: t["height"])
_by = {}
def _walk(down_to):
    h = cli("getblockheader", _tip["hash"]) if not _by else _by[min(_by)]
    while True:
        _by[h["height"]] = h
        if h["height"] <= down_to: return
        h = cli("getblockheader", h["previousblockhash"])
def hdr(h):
    if h not in _by: _walk(h)
    return _by[h]
def internal(display): return "0x" + bytes.fromhex(display)[::-1].hex()
def target(bits):
    b = int(bits, 16); e = b >> 24; m = b & 0x7fffff
    return m << (8 * (e - 3)) if e > 3 else m >> (8 * (3 - e))
H = int(sys.argv[1]); c = hdr(H); es = H - H % 2016; e = hdr(es)
assert c["bits"] == e["bits"], "bits changed inside the epoch"
anc = [hdr(H - i) for i in range(1, 11)]
print(json.dumps({
  "checkpoint": [es, target(c["bits"]), e["time"], internal(c["hash"]), H, int(c["chainwork"], 16), c["time"]],
  "ancestors": [internal(a["hash"]) for a in anc], "times": [a["time"] for a in anc],
  "display_hash": c["hash"], "bits": c["bits"], "confirmations": c["confirmations"]}))
