#!/bin/sh
# A checkpoint anyone can reproduce on their own node, published at https://<NODE_HOST>/checkpoints/latest.json (and one file per run).
#
#   Bitcoin:  the tip height and block hash, and the UTXO-set hash at that block (gettxoutsetinfo hash_serialized_3, the hash
#             assumeutxo and dumptxoutset use), with the output count and the total amount.
#             And the block record (block-hashes.py): a SHA3-256 of every block, so that history stays named if SHA-256 breaks.
#   Ethereum: the finalized block number, its hash and its state root.
#
# Check it yourself:
#   bitcoin-cli -rpcclienttimeout=0 -named dumptxoutset utxo.dat rollback=<height>      (its txoutset_hash is hash_serialized_3;
#                                                        gettxoutsetinfo refuses that hash for any block but the tip)
#   cast block <number> --rpc-url <your node>                  (hash and stateRoot must match)
#
# Run by cron on the node box (own-nodes/README.md): weekly, at a quiet hour. Reads only; it writes nothing to either node.
# When the chain no longer holds the last recorded block, the run fails and publishes nothing: the last checkpoint stands.
set -eu
OUT=${CHECKPOINT_DIR:-/srv/chain/checkpoints}
ETH_URL=${CHECKPOINT_ETH_URL:-https://${NODE_HOST:-node.tacit.finance}/eth}
RETH=${CHECKPOINT_RETH_CONTAINER:-tacit-nodes-reth-1}
BTC=${CHECKPOINT_BTC_CONTAINER:-tacit-nodes-bitcoind-1}
REST=${CHECKPOINT_BTC_REST:-http://127.0.0.1:8332/rest}
DEPTH=${CHECKPOINT_RECORD_DEPTH:-100}
RECORD=btc-block-sha3-256.bin
HERE=$(dirname "$0")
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
python3 -I "$HERE/block-hashes.py" --rest "$REST" --out "$OUT/$RECORD" --depth "$DEPTH" > "$tmp/record.json"

python3 -I - "$tmp" "$OUT" "$RECORD" <<'PY'
import json, sys, os, datetime
tmp, out, record_file = sys.argv[1], sys.argv[2], sys.argv[3]
r = json.load(open(f'{tmp}/record.json'))
u = json.load(open(f'{tmp}/utxo.json'))
e = json.load(open(f'{tmp}/eth.json'))['result']
ev = json.load(open(f'{tmp}/ethv.json')).get('result')
bn = json.load(open(f'{tmp}/btcnet.json'))
now = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0)
cp = {
  'schema': 'tacit-checkpoint/v2',
  'generated_at': now.isoformat().replace('+00:00', 'Z'),
  'bitcoin': {
    'height': u['height'], 'block_hash': u['bestblock'],
    'utxo_hash_serialized_3': u['hash_serialized_3'], 'txouts': u['txouts'], 'total_amount_btc': str(u['total_amount']),
    'client': bn.get('subversion'),
    'reproduce': f"bitcoin-cli -rpcclienttimeout=0 -named dumptxoutset utxo.dat rollback={u['height']}  # compare txoutset_hash",
  },
  'bitcoin_block_record': {
    'file': record_file, 'height': r['height'], 'block_hash': r['block_hash'], 'bytes': r['bytes'], 'sha3_256': r['sha3_256'],
    'layout': 'bytes 32*h to 32*h+32 = SHA3-256 of block h as serialised with witness data; sha3_256 covers the first `bytes` bytes',
    'reproduce': f"block-hashes.py --out {record_file} --verify",
  },
  'ethereum': {
    'finalized_number': int(e['number'], 16), 'block_hash': e['hash'], 'state_root': e['stateRoot'],
    'client': ev,
    'reproduce': f"cast block {int(e['number'], 16)} --rpc-url <your node>",
  },
}
body = json.dumps(cp, indent=2) + '\n'
name = now.strftime('%Y-%m-%d') + '.json'
if os.path.exists(os.path.join(out, name)):   # a published record is never overwritten: a second run that day gets its own file
  name = now.strftime('%Y-%m-%dT%H%M%SZ') + '.json'
for f in (name, 'latest.json'):
  p = os.path.join(out, f); t = p + '.tmp'
  open(t, 'w').write(body); os.replace(t, p)
files = sorted(f for f in os.listdir(out) if f[:4].isdigit() and f.endswith('.json'))
t = os.path.join(out, 'index.json.tmp'); open(t, 'w').write(json.dumps({'checkpoints': files[::-1]}, indent=2) + '\n'); os.replace(t, os.path.join(out, 'index.json'))
print(f"checkpoint {name}: bitcoin {cp['bitcoin']['height']} ethereum {cp['ethereum']['finalized_number']} record to {r['height']}")
PY
