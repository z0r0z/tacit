# fund.py <wif file> <utxos.json> <p2wsh addr> <memo hex> <sats> <change addr> <fee sats>: prints the signed funding tx (hex)
# outputs: [p2wsh sats, OP_RETURN memo, change]; inputs: every utxo in utxos.json (P2WPKH of the key). The key is read, never printed.
import json, subprocess, sys
CLI = ["/root/bitcoin-31.0/bin/bitcoin-cli", "-signet", "-datadir=/root/signet"]
def cli(*a): return subprocess.check_output(CLI + [x if isinstance(x, str) else json.dumps(x) for x in a]).decode().strip()
wif, utxos, addr, memo, sats, change, fee = sys.argv[1:8]
u = json.load(open(utxos)); total = sum(x["value"] for x in u); sats = int(sats); fee = int(fee)
rest = total - sats - fee; assert rest >= 546, f"not enough: {total} sats"
outs = [{addr: f"{sats/1e8:.8f}"}, {"data": memo}, {change: f"{rest/1e8:.8f}"}]
raw = cli("createrawtransaction", [{"txid": x["txid"], "vout": x["vout"]} for x in u], outs)
prev = [{"txid": x["txid"], "vout": x["vout"], "scriptPubKey": x["spk"], "amount": f"{x['value']/1e8:.8f}"} for x in u]
r = json.loads(cli("signrawtransactionwithkey", raw, [open(wif).read().strip()], prev))
assert r["complete"], r.get("errors")
d = json.loads(cli("decoderawtransaction", r["hex"]))
print(json.dumps({"hex": r["hex"], "txid": d["txid"], "vsize": d["vsize"], "outs": [(o["value"], o["scriptPubKey"].get("address", o["scriptPubKey"]["asm"][:60])) for o in d["vout"]]}))
