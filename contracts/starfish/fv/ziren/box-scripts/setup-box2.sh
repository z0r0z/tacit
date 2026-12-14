#!/bin/bash
# runs ON the spare box, detached, only under $BOX_WORK (default /root/work). No credentials are used or stored.
set -x
W=${BOX_WORK:-/root/work}; T=$W/tools; mkdir -p $T/bin $W/log; cd $W
export PATH=$T/bin:$HOME/.cargo/bin:$PATH
if [ ! -x $T/bin/anvil ]; then
  curl -sL -o $T/foundry.tgz https://github.com/foundry-rs/foundry/releases/download/v1.10.1/foundry_v1.10.1_linux_amd64.tar.gz && tar xzf $T/foundry.tgz -C $T/bin && rm $T/foundry.tgz
fi
$T/bin/anvil --version; $T/bin/forge --version
n=0.8.30
[ -x $T/bin/solc-$n ] || { curl -sL -o $T/bin/solc-$n "https://binaries.soliditylang.org/linux-amd64/solc-linux-amd64-v$n+commit.73712a01" && chmod +x $T/bin/solc-$n; }
$T/bin/solc-$n --version
J=$(curl -s https://binaries.soliditylang.org/linux-amd64/list.json | python3 -c "import json,sys;b=[x for x in json.load(sys.stdin)['builds'] if x['version']=='0.8.39'][0];print(b['path'])")
[ -x $T/bin/solc-0.8.39 ] || { curl -sL -o $T/bin/solc-0.8.39 https://binaries.soliditylang.org/linux-amd64/$J && chmod +x $T/bin/solc-0.8.39; }
$T/bin/solc-0.8.39 --version
if [ ! -d $W/venv ]; then python3 -m venv $W/venv; fi
$W/venv/bin/python -m pip install -q pycryptodome==3.23.0 && $W/venv/bin/python -c "import Crypto;print('pycryptodome',Crypto.__version__)"
echo SETUP-DONE
