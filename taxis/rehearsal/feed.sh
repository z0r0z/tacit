#!/bin/bash
# feed.sh [loop]: push signet headers to the Sepolia relay (headers from mempool.space; the relay checks PoW and linkage).
# It starts from the highest height whose mempool.space hash the relay already stores, so a signet reorg is followed.
export PATH=$HOME/.foundry/bin:$PATH
RELAY=0xAB6152249C653f9804018926511A68B92f7Bc35b; RPC=${RPC:-https://ethereum-sepolia-rpc.publicnode.com}; M=https://mempool.space/signet/api
known() { # is the block at height $1 (by mempool.space) stored on the relay?
  local b; b=$(curl -s --max-time 20 $M/block-height/$1); [ ${#b} = 64 ] || return 1
  local i; i=0x$(python3 -I -c "import sys; print(bytes.fromhex(sys.argv[1])[::-1].hex())" $b)
  [ "$(cast call $RELAY 'blockHeight(bytes32)(uint256)' $i --rpc-url $RPC 2>/dev/null | awk '{print $1}')" = "$1" ]
}
once() {
  have=$(cast call $RELAY 'tipHeight()(uint256)' --rpc-url $RPC 2>/dev/null | awk '{print $1}'); tip=$(curl -s --max-time 20 $M/blocks/tip/height)
  [ -n "$have" ] && [ -n "$tip" ] || { echo "$(date -u +%T) read failed"; return; }
  from=$have; while [ $from -gt $((have-20)) ] && ! known $from; do from=$((from-1)); done
  [ "$tip" -le "$from" ] && { echo "$(date -u +%T) relay at $have, signet $tip: nothing to do"; return 1; }
  # at most 2 headers a transaction (larger runs failed gas estimation on 12-24)
  [ $tip -gt $((from+2)) ] && tip=$((from+2))
  hx=""; for h in $(seq $((from+1)) $tip); do b=$(curl -s --max-time 20 $M/block-height/$h); r=$(curl -s --max-time 20 $M/block/$b/header); [ ${#r} -eq 160 ] || { echo "bad header at $h"; return; }; hx=$hx$r; done
  out=$(cast send $RELAY 'advanceTip(bytes)' 0x$hx --rpc-url $RPC --private-key "$(cat ~/.tacit-taxis-rehearsal-2026-12-23/feeder.key)" 2>&1 | grep -E "^status|gasUsed|rror" | tr -s ' ' | tr '\n' ' ' | cut -c1-200)
  echo "$(date -u +%T) relay $have (common $from) -> $tip: $out"
}
catchup() { for i in $(seq 1 12); do once || break; sleep 15; done; }
if [ "$1" = loop ]; then while [ ! -f $(dirname $0)/DONE ]; do catchup; sleep 600; done; else catchup; fi
