#!/bin/bash
# Second box (W4): toolchains for SP1 6.10 (Groth16 with gnark) and the block program, SP1's v6.1.0 Groth16 files, and the
# Tacit Praxis ceremony's sealed proving key beside them (the same circuit, its keys swapped) for proofs under the 283-contribution key.
set -x
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq && apt-get install -y -qq build-essential pkg-config libssl-dev git curl clang cmake time python3 python3-venv >/dev/null
mkdir -p /root/praxis-key /root/sp1dl
rm -f /root/praxis-key/fetched /root/sp1dl/fetched

# fetch_pinned <file> <bytes> <sha256> <url>...
# Downloads <file> from the first <url> whose copy has exactly <bytes> bytes and the pinned <sha256>; with no good copy anywhere it fails and
# leaves no <file>. A transfer that drops is taken up again where it stopped if the server answers a Range request. Where it does not, or the
# copy is not the pinned one, the partial file goes and the next try starts at byte 0. (curl's `--retry` alone does not do it: it does not
# retry a transfer cut in the middle of the body, and where it does retry it starts again at byte 0.) On 2026-12-12 ipfs.filebase.io answered
# Range requests for the sealed key with 206, and gateway.pinata.cloud with 501: "range requests not supported for files larger than
# 5368709120 bytes". The file is 5,862,173,061 bytes, so a transfer cut at the second gateway is fetched again whole. FETCH_TRIES (default 4)
# is the tries for each url.
fetch_pinned() {
  local out=$1 want=$2 sha=$3 url n rc code got tries=${FETCH_TRIES:-4}
  size() { local c; c=$(wc -c 2>/dev/null < "$1") && echo $((c)) || echo 0; }
  shift 3
  for url in "$@"; do
    n=0
    while [ "$n" -lt "$tries" ]; do
      n=$((n + 1))
      echo "fetch: $url, try $n of $tries ($(date -u +%T))"
      if [ "$(size "$out.part")" -ne "$want" ]; then
        code=$(curl -fsSL -C - --connect-timeout 30 --speed-limit 50000 --speed-time 60 -w '%{http_code}' -o "$out.part" "$url"); rc=$?
        if [ "$rc" -ne 0 ]; then
          echo "fetch: curl exit $rc (http $code), $(size "$out.part") bytes so far"
          # a server that will not take up a transfer again says 501 or 416 to the Range request, or answers it with the whole file (exit 33):
          # there is nothing to take up then. Any other stop (a drop, a stall, a 429 or a 5xx) keeps what came.
          case "$rc:$code" in 22:501|22:416|33:*) rm -f "$out.part" ;; esac
          sleep 5; continue
        fi
      fi
      got=$(size "$out.part")
      if [ "$got" -eq "$want" ] && [ "$(sha256sum "$out.part" | cut -d' ' -f1)" = "$sha" ]; then
        mv "$out.part" "$out" && echo "fetch: $out ok, $want bytes, sha256 $sha" && return 0
      fi
      echo "fetch: $got bytes from $url are not the pinned file: dropped"
      rm -f "$out.part"; break
    done
  done
  rm -f "$out.part"; echo "fetch: no source gave $out" >&2; return 1
}

# the sealed key (ceremony-phase2/CLOSE.md: 5,862,173,061 bytes, sha256 34fe3a55...183a), at IPFS Qmc4NT...2E, from the first of the gateways
# in IPFS_GATEWAYS (default: Filebase, then Pinata) that delivers it whole
PK_SHA256=34fe3a555fe2f34b6fa586312578164f437a23ccb7f7d36da320cbd786da183a
PK_URLS=(); for g in ${IPFS_GATEWAYS:-https://ipfs.filebase.io https://gateway.pinata.cloud}; do PK_URLS+=("$g/ipfs/Qmc4NTHitHaenq2k8nC2nEVJR6c7H5kmqrQ6PrmSGLub2E"); done
(set +x; cd /root/praxis-key && fetch_pinned groth16_pk.bin 5862173061 $PK_SHA256 "${PK_URLS[@]}" && echo "$PK_SHA256  groth16_pk.bin" > pk.sha && echo done > fetched) > /root/praxis-key/fetch.log 2>&1 &
# SP1's v6.1.0 Groth16 files (6,211,807,514 bytes, sha256 18beebb6...7810: the pin of dapp/prove-gpu.sh)
SP1_SHA256=18beebb6cd0cc9b4d4a240ee4f49511da6c2a7e51724bad4232de538a9147810
(set +x; cd /root/sp1dl && fetch_pinned groth16.tar.gz 6211807514 $SP1_SHA256 https://sp1-circuits.s3-us-east-2.amazonaws.com/v6.1.0-groth16.tar.gz && echo "$SP1_SHA256  groth16.tar.gz" > tar.sha && echo done > fetched) > /root/sp1dl/fetch.log 2>&1 &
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
for d in /root/praxis-key /root/sp1dl; do
  [ -f $d/fetched ] || { echo "== setup FAILED: no copy of the file in $d is the pinned one (see $d/fetch.log)" >&2; tail -n 6 $d/fetch.log >&2; exit 1; }
done
cat /root/praxis-key/pk.sha /root/sp1dl/tar.sha
echo "== setup done $(date -u +%T)"
