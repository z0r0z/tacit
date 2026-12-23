#!/bin/bash
until grep -q "SETUP A DONE\|FAIL" /root/setupA.log 2>/dev/null; do sleep 20; done; grep -q "SETUP A DONE" /root/setupA.log || exit 1
# rehearsal box setup: tools, BLS port, PQSB at 3580b122 with its GPU solver, Bitcoin Core v31.0 on signet (pruned),
# the ceremony's small files, and the builds (taxis crate, gate host with the port, the Sepolia gate ELF)
set -u
exec >> /root/setupB.log 2>&1
log() { echo "== $(date -u +%T) $*"; }
log go; curl -sSL https://go.dev/dl/go1.23.4.linux-amd64.tar.gz | tar -C /usr/local -xz
export PATH=$PATH:/usr/local/go/bin:/root/.cargo/bin:/root/.sp1/bin GOTOOLCHAIN=auto
log sp1up; curl -sSL https://sp1up.succinct.xyz | bash > /dev/null 2>&1; /root/.sp1/bin/sp1up -v v6.2.4 > /root/sp1up.log 2>&1; cargo prove --version
log bitcoin core v31.0
cd /root && curl -sSLO https://bitcoincore.org/bin/bitcoin-core-31.0/bitcoin-31.0-x86_64-linux-gnu.tar.gz && curl -sSLO https://bitcoincore.org/bin/bitcoin-core-31.0/SHA256SUMS && grep " bitcoin-31.0-x86_64-linux-gnu.tar.gz" SHA256SUMS | sha256sum -c && tar xzf bitcoin-31.0-x86_64-linux-gnu.tar.gz || { echo "FAIL core"; exit 1; }
B=/root/bitcoin-31.0/bin; mkdir -p /root/signet
$B/bitcoind -signet -datadir=/root/signet -prune=4000 -server=1 -daemon -dbcache=8000 -printtoconsole=0 && log "signet node started (pruned)"
log port; git clone -q -b bls12-port https://github.com/z0r0z/sp1 /root/sp1-port && git -C /root/sp1-port checkout -q b3baaf102f3b174283bac212f17bdfcae5251090 && git -C /root/sp1-port rev-parse HEAD
log pqsb; git clone -q https://github.com/EspressoSystems/PQSB /root/pqsb && git -C /root/pqsb checkout -q 3580b122 && git -C /root/pqsb rev-parse HEAD; ls /root/pqsb/implementation-app | head -30
log ceremony small files; python3 -I /root/kit/fetch_ceremony.py --only witness,constraints,circuit /root/kit/downloads.json | tail -6
log sepolia gate ELF
G=/root/src/taxis/gate
(cd $G/program && cargo prove build --locked --elf-name taxis-gate-sepolia --output-directory sepolia-elf) || { echo "FAIL elf"; exit 1; }
sha256sum $G/program/sepolia-elf/taxis-gate-sepolia
log gate host with the port
(cd $G && host/vendor-sp1.sh && host/use-bls-sp1.sh /root/sp1-port && cd host && cargo build -q --release) || { echo "FAIL host"; exit 1; }
$G/host/target/release/taxis-gate-host vkey --elf $G/program/sepolia-elf/taxis-gate-sepolia
log signet sync; $B/bitcoin-cli -signet -datadir=/root/signet getblockchaininfo | jq -c '{blocks,headers,verificationprogress}'

log solver; sh /root/pqsb/pqai-btc-everything/implementation-app/solver/build.sh 2>&1 | tail -4
ls -la /root/pqsb/pqai-btc-everything/implementation-app/solver/search
echo "SETUP B DONE"
