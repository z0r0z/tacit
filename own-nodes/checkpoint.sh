#!/bin/sh
# A checkpoint anyone can reproduce on their own node, published at https://<NODE_HOST>/checkpoints/latest.json (and one file per run).
#
#   Bitcoin:  the tip height and block hash, and the UTXO-set hash at that block (gettxoutsetinfo hash_serialized_3, the hash
#             assumeutxo and dumptxoutset use), with the output count and the total amount.
#   Ethereum: the finalized block number, its hash and its state root.
#
# Check it yourself:
#   bitcoin-cli gettxoutsetinfo hash_serialized_3 <height>     (needs -coinstatsindex for a past height; at the tip it needs nothing)
#   cast block <number> --rpc-url <your node>                  (hash and stateRoot must match)
#
# Run by cron on the node box (own-nodes/README.md): weekly, at a quiet hour. Reads only; it writes nothing to either node.
set -eu
OUT=${CHECKPOINT_DIR:-/srv/chain/checkpoints}
ETH_URL=${CHECKPOINT_ETH_URL:-https://${NODE_HOST:-node.tacit.finance}/eth}
RETH=${CHECKPOINT_RETH_CONTAINER:-tacit-nodes-reth-1}
BTC=${CHECKPOINT_BTC_CONTAINER:-tacit-nodes-bitcoind-1}
mkdir -p "$OUT"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

cli() { docker exec "$BTC" bitcoin-cli -conf=/etc/bitcoin/bitcoin.conf -datadir=/data "$@"; }
# the UTXO hash covers the tip at the moment it runs: read the tip it reports, not one read before it
cli gettxoutsetinfo hash_serialized_3 > "$tmp/utxo.json"
eth_post() { curl -fsS -m 60 -H 'content-type: text/plain' --data "$1" "$ETH_URL"; }
eth_post '{"jsonrpc":"2.0","id":1,"method":"eth_getBlockByNumber","params":["finalized",false]}' > "$tmp/eth.json"
docker exec "$RETH" reth --version 2>/dev/null | head -1 | python3 -I -c 'import sys,json; print(json.dumps({"result": sys.stdin.read().strip() or None}))' > "$tmp/ethv.json"
cli getnetworkinfo > "$tmp/btcnet.json"

python3 -I - "$tmp" "$OUT" <<'PY'
import json, sys, os, datetime
tmp, out = sys.argv[1], sys.argv[2]
u = json.load(open(f'{tmp}/utxo.json'))
e = json.load(open(f'{tmp}/eth.json'))['result']
ev = json.load(open(f'{tmp}/ethv.json')).get('result')
bn = json.load(open(f'{tmp}/btcnet.json'))
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
cp = {
  'schema': 'tacit-checkpoint/v1',
  'generated_at': now.isoformat().replace('+00:00', 'Z'),
  'bitcoin': {
    'height': u['height'], 'block_hash': u['bestblock'],
    'utxo_hash_serialized_3': u['hash_serialized_3'], 'txouts': u['txouts'], 'total_amount_btc': str(u['total_amount']),
    'client': bn.get('subversion'),
    'reproduce': f"bitcoin-cli gettxoutsetinfo hash_serialized_3 {u['height']}",
  },
  'ethereum': {
    'finalized_number': int(e['number'], 16), 'block_hash': e['hash'], 'state_root': e['stateRoot'],
    'client': ev,
    'reproduce': f"cast block {int(e['number'], 16)} --rpc-url <your node>",
  },
}
body = json.dumps(cp, indent=2) + '\n'
name = now.strftime('%Y-%m-%d') + '.json'
for f in (name, 'latest.json'):
  p = os.path.join(out, f); t = p + '.tmp'
  open(t, 'w').write(body); os.replace(t, p)
files = sorted(f for f in os.listdir(out) if f[:4].isdigit() and f.endswith('.json'))
t = os.path.join(out, 'index.json.tmp'); open(t, 'w').write(json.dumps({'checkpoints': files[::-1]}, indent=2) + '\n'); os.replace(t, os.path.join(out, 'index.json'))
print(f"checkpoint {name}: bitcoin {cp['bitcoin']['height']} ethereum {cp['ethereum']['finalized_number']}")
PY
