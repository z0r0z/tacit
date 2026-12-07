#!/bin/bash
# Second box (W4): toolchains for SP1 6.10 (Groth16 with gnark) and the block program, SP1's v6.1.0 Groth16 files, and the
# Tacit Praxis ceremony's sealed proving key beside them (the same circuit, its keys swapped) for proofs under the 283-contribution key.
set -x
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq build-essential pkg-config libssl-dev git curl clang cmake time python3 python3-venv >/dev/null
mkdir -p /root/praxis-key /root/sp1dl
# the sealed key (CLOSE.md: 5,862,173,061 bytes, sha256 34fe3a55...)
(cd /root/praxis-key && curl -sSL --retry 8 -o groth16_pk.bin https://ipfs.filebase.io/ipfs/Qmc4NTHitHaenq2k8nC2nEVJR6c7H5kmqrQ6PrmSGLub2E && sha256sum groth16_pk.bin > pk.sha && echo done > fetched) > /root/praxis-key/fetch.log 2>&1 &
# SP1's v6.1.0 Groth16 files (6,211,807,514 bytes, sha256 18beebb6...)
(cd /root/sp1dl && curl -sSL --retry 8 -o groth16.tar.gz https://sp1-circuits.s3-us-east-2.amazonaws.com/v6.1.0-groth16.tar.gz && sha256sum groth16.tar.gz > tar.sha && echo done > fetched) > /root/sp1dl/fetch.log 2>&1 &
curl -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain none --profile minimal >/dev/null 2>&1
. $HOME/.cargo/env
rustup toolchain install nightly-2026-03-04 --profile minimal >/dev/null 2>&1
rustup toolchain install nightly-2026-09-17 --profile minimal >/dev/null 2>&1
curl -sSL https://go.dev/dl/go1.24.4.linux-amd64.tar.gz | tar -C /usr/local -xz
curl -sSL https://sp1up.succinct.xyz | bash >/root/sp1up.log 2>&1
$HOME/.sp1/bin/sp1up >>/root/sp1up.log 2>&1
$HOME/.sp1/bin/cargo-prove prove --version
/usr/local/go/bin/go version
wait
cat /root/praxis-key/pk.sha /root/sp1dl/tar.sha
echo "== setup done $(date -u +%T)"
