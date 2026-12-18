#!/bin/bash
# The block program's Ziren guest and host moved from d1932fd9 to Ziren main (post-quantum global challenge, quintic challenge field).
set -e
. $HOME/.cargo/env
MAIN=d991994cb289fa335270f2b8f214132ddc1bc5f8
OLD=d1932fd9a7efd5c17d7cfae1b3e98ab63cfbd835
FORK=5ccd557f5f1a21f5a4c4b0bad83da8729ba2f091
rm -rf /root/w3/zmain && mkdir -p /root/w3/zmain && cd /root/w3/zmain
tar xzf /root/w3/zmain.tgz && find . -type f -exec touch {} +
cd ziren-block
sed -i "s/$OLD/$MAIN/g" guest/Cargo.toml host/Cargo.toml
grep -c "$MAIN" guest/Cargo.toml host/Cargo.toml
for d in guest host; do
  (cd $d && echo "== update $d" && cargo update -p zkm-zkvm 2>&1 | grep -E "Updating|Adding|Removing|error" | head -20)
done
(cd host && cargo update -p zkm-sdk -p zkm-build 2>&1 | grep -E "Updating|Adding|Removing|error" | head -40)
for d in guest host; do
  (cd $d && grep -o "ProjectZKM/Plonky3#[0-9a-f]*" Cargo.lock | sort -u; grep -o "ProjectZKM/Ziren?rev=[0-9a-f]*#[0-9a-f]*" Cargo.lock | sort -u)
done
echo "== host build $(date -u +%T)"
cd host && CARGO_TARGET_DIR=/root/w3/ziren-target-main cargo build --release 2>&1 | grep -E "^(error|warning: unused)|^\s+-->|Finished" | head -60
echo "== done $(date -u +%T)"
