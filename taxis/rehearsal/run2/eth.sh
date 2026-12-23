#!/bin/bash
# eth.sh <step> [args]: the Sepolia side of the gen-one rehearsal. Keys are read from files, never printed.
#   share <k> <blockfile>     maker k sends shareBlock
#   list <listing.json>       anyone sends listBlocks; prints the program
#   reserve <program>         the user reserves the lock for itself (fee in TAC)
#   deposit <program> <depargs.json>
#   finalize <paymentId>
#   commit <nftId>            the user sends redeemCommit with the key in redeem.key
set -euo pipefail
export PATH=$HOME/.foundry/bin:$PATH
export ETH_RPC_URL=${ETH_RPC_URL:-https://ethereum-sepolia-rpc.publicnode.com}
K=$HOME/.tacit-taxis-rehearsal-2026-12-23
G=0xeFAd70a0cB7dFa2c3833D6aDFF4FD90E8F36fB2a
TAC=0xd8B3faC17c5Ffa23dcc7a1FFE46B45BC4F78B83E
SEED=0x4749821f1abfa8fbd8c1ff3caafd1f29220fd3cc9fc7d47ba12b3050baeac459
USER=0xEeA7DBcB8C8158bFa2cB865877f0C71F27E63557
send() { local key=$1; shift; cast send --private-key "$(cat $K/$key)" --json "$@" | python3 -I -c 'import json,sys; r=json.load(sys.stdin); print("tx", r["transactionHash"], "status", r["status"], "gas", int(r["gasUsed"],16))'; }
case $1 in
  share)
    f=$3; v() { grep "^$1 " "$f" | cut -d' ' -f2; }
    send maker$2.key $G 'shareBlock(bytes32,bytes,bytes,string,bytes32)' $SEED 0x$(v point) 0x$(v proof) "rehearsal" 0x$(v com_root) ;;
  list)
    C=0x$(python3 -I -c 'import json,sys; d=json.load(open(sys.argv[1])); print("".join(c for b in d["commitments"] for c in b))' "$2")
    echo "program (call) $(cast call $G 'listBlocks(bytes32,bytes)(bytes32)' $SEED $C --from $USER)"
    send user.key $G 'listBlocks(bytes32,bytes)' $SEED $C ;;
  reserve)
    send user.key $G 'reserve(bytes32,address,bytes32,address,uint256)' $2 $USER 0x0000000000000000000000000000000000000000000000000000000000000000 $TAC 2000000000000000000 ;;
  deposit)
    DJ=$3; a() { python3 -I -c 'import json,sys; print(json.load(open(sys.argv[1]))[sys.argv[2]])' "$DJ" $1; }
    send user.key $G 'deposit(bytes32,bytes,bytes,uint256,bytes,bytes,uint256,uint256)' $2 0x "$(a headers)" "$(a height)" "$(a rawTx)" "$(a proof)" "$(a index)" 0 ;;
  finalize)
    send user.key $G 'finalize(bytes32)' $2 ;;
  commit)
    send user.key $G 'redeemCommit(uint256,uint64,bytes32)' $2 $(( $(date +%s) + 3600 )) $(cat $K/redeem2.key) ;;
  *) echo "unknown step"; exit 2 ;;
esac
