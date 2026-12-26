#!/bin/sh
# Proves ONE T_BTC_SPEND on the Succinct network with the committed btc-pool-prover ELF, and checks the
# proof before it writes it (btc-pool-host verifies locally against the ELF's own vkey before printing).
#
#   tools/kss-network-prove.sh <witness.json> <proof-out.json> [key-file] [live|pq]
#
# The key file defaults to ~/.tacit-validation/spn-network-key.txt and is read, never printed.
#
# The network key is read straight from KEY_FILE into the child's environment: it is never echoed, never
# put on a command line another process can read, and never written to the output. Nothing but the proof,
# its public values and the vkey reaches stdout.
#
# A witness comes from `node tools/kss-spend-witness.mjs --which funding|sweep` (or any host-format JSON).
# Execute mode needs no key at all: PROVE_MODE=execute btc-pool-prove < witness.json
# HOST=pq proves a hash-only generation spend instead (witness from tests/vectors/btc-pool-pq-vectors.json).
set -eu

WITNESS=${1:?usage: tools/kss-network-prove.sh <witness.json> <proof-out.json> [key-file]}
OUT=${2:?usage: tools/kss-network-prove.sh <witness.json> <proof-out.json> [key-file]}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
# HOST picks which committed guest proves the spend, by name only: the live pool (default) or the hash-only
# prototype generation (DESIGN-btc-pool-pq.md). Never a path.
case "${4:-${HOST:-live}}" in
  live) BIN="$ROOT/contracts/sp1/confidential/btc-pool-host/target/release/btc-pool-prove" ;;
  pq) BIN="$ROOT/contracts/sp1/confidential/btc-pool-host/target/release/btc-pool-pq-prove" ;;
  *) echo "kss-network-prove: HOST is live or pq" >&2; exit 2 ;;
esac
KEY_FILE=${3:-${KEY_FILE:-$HOME/.tacit-validation/spn-network-key.txt}}

[ -f "$WITNESS" ] || { echo "kss-network-prove: no witness at $WITNESS" >&2; exit 2; }
[ -f "$KEY_FILE" ] || { echo "kss-network-prove: no network key file; pass one as the third argument" >&2; exit 2; }
[ -x "$BIN" ] || {
  echo "kss-network-prove: build the host first:" >&2
  echo "  cd $ROOT/contracts/sp1/confidential/btc-pool-host && cargo build --release" >&2
  exit 2
}
[ -e "$OUT" ] && { echo "kss-network-prove: $OUT exists; a proof is never overwritten" >&2; exit 2; }

# What this run is about to prove, from the witness itself, so the job is identifiable in a log.
echo "kss-network-prove: proving $WITNESS" >&2
PROVE_MODE=execute "$BIN" < "$WITNESS" >&2 || { echo "kss-network-prove: the ELF refuses this witness; nothing was sent" >&2; exit 1; }

# The key is resolved HERE, inside this process, and goes straight into the child's environment: a plain
# file is taken as the key itself, and a .json file has its first key-shaped field read out. Either way
# the value is never echoed, never put on a command line, and never written to the output, so whoever
# runs this script never has to handle it.
read_key() {
  case $1 in
    *.json)
      node -e '
        const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
        const names = ["NETWORK_PRIVATE_KEY", "networkPrivateKey", "network_private_key", "privateKey", "private_key", "secretKey", "sk", "key"];
        const walk = (o) => {
          for (const n of names) if (typeof o[n] === "string" && o[n].trim()) return o[n].trim();
          for (const v of Object.values(o)) if (v && typeof v === "object") { const r = walk(v); if (r) return r; }
          return null;
        };
        const k = walk(j);
        if (!k) { process.stderr.write("kss-network-prove: that json holds no key-shaped field\n"); process.exit(3); }
        process.stdout.write(k);
      ' "$1" ;;
    *) tr -d ' \t\r\n' < "$1" ;;
  esac
}

NETWORK_PRIVATE_KEY="$(read_key "$KEY_FILE")" PROVE_MODE="${NETWORK_PROVE_MODE:-network}" "$BIN" < "$WITNESS" > "$OUT.part"
mv "$OUT.part" "$OUT"
echo "kss-network-prove: wrote $OUT" >&2
