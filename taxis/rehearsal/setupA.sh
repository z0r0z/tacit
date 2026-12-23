#!/bin/bash
# fast path for the makers: apt, rust, the ceremony vk, sources, the taxis crate with `parallel` (+ poolnonce, encwords, genone_opener)
set -u
exec >> /root/setupA.log 2>&1
log() { echo "== $(date -u +%T) $*"; }
log apt
apt-get update -q > /dev/null && DEBIAN_FRONTEND=noninteractive apt-get install -y -q build-essential pkg-config libssl-dev clang cmake protobuf-compiler git curl python3 python3-pip jq xxd > /dev/null || { echo "FAIL apt"; exit 1; }
export PATH=$PATH:/root/.cargo/bin
log rust; curl -sSf https://sh.rustup.rs | sh -s -- -y -q --profile minimal > /dev/null
log ceremony vk; python3 -I /root/kit/fetch_ceremony.py --only vk /root/kit/downloads.json | tail -4
log sources; mkdir -p /root/src && tar -xf /root/taxis.tar -C /root/src
log taxis crate; (cd /root/src/taxis && cargo build -q --release --locked --features parallel --bin taxis --bin genone_opener --example poolnonce) || { echo "FAIL taxis build"; exit 1; }
echo "SETUP A DONE"
