#!/usr/bin/env python3
"""Writes the places file of a NEW deployment (script/create3.json): the eight places the deploy script makes get the best UNSPENT salts of the
salt bank, and the Ziren places (entry, tail, closing, kernels) are carried over from a base places file (the alpha's, which stays a test fixture).

  python3 script/gen-create3-places.py [--bank URL|FILE] [--base FILE] [--out FILE] [--print]

* the bank is the prover's salt bank (default https://api.tacit.finance/prover/salt/bank; a GET, nothing is sent): a list of
  {salt, address, bits, ..., spent?}. A salt is taken when it is not spent, is the base file's deployer's (its first 20 bytes) with a zero byte
  after them (what the script's `_checkPlace` requires), and is not already a place of the base file.
* the best (most leading zero bits) goes to the chain, then the boxes, the zap, the two legs, the hasher, the SP1 verifier and the seats.
* every address is recomputed here from its salt (CreateX's CREATE3: the guarded salt is keccak256(abi.encode(deployer, salt)); the proxy is
  CREATE2 from CreateX of the fixed proxy init code; the contract is the proxy's nonce-1 address) and must equal the bank's; `cast` (Foundry)
  does the hashing. The deploy script checks them against CreateX again on chain (`checkPlaces`), and `test_fork_theNewPlacesFile...` does on a fork.
* ZirenKernelCount, if the base file has it, is kept.

Nothing is sent anywhere; the output is a file for review.
"""
import argparse, json, subprocess, sys, urllib.request

CREATEX = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed"
PROXY_INIT = "0x67363d3d37363d34f03d5260086018f3"
# the order the best salts go to the eight places the script makes
ORDER = ["TacitBlocksV2", "TacitV2Boxes", "TacitV2Zap", "ZirenBlockVerifier", "SP1BlockVerifier", "TacitV2Hasher", "SP1VerifierPraxis", "FixedTurns"]


def keccak(hexdata: str) -> str:
    return subprocess.check_output(["cast", "keccak", hexdata], text=True).strip()


def create3_address(deployer: str, salt: str) -> str:
    guarded = keccak("0x" + deployer[2:].lower().rjust(64, "0") + salt[2:])
    proxy = keccak("0xff" + CREATEX[2:].lower() + guarded[2:] + keccak(PROXY_INIT)[2:])[-40:]
    return "0x" + keccak("0xd694" + proxy + "01")[-40:]


def load(src: str):
    if src.startswith("http"):
        with urllib.request.urlopen(src, timeout=30) as r:
            return json.load(r)
    return json.load(open(src))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--bank", default="https://api.tacit.finance/prover/salt/bank")
    ap.add_argument("--base", default="test/fixtures/create3-alpha.json")
    ap.add_argument("--out", default="script/create3.json")
    ap.add_argument("--print", action="store_true", help="print the chosen places, write nothing")
    a = ap.parse_args()
    base = json.load(open(a.base))
    deployer = base["deployer"].lower()
    taken = {v["salt"].lower() for v in base.values() if isinstance(v, dict)}
    bank = load(a.bank)["bank"]
    free = [
        e for e in bank
        if not e.get("spent") and e["salt"].lower() not in taken
        and e["salt"].lower().startswith(deployer) and e["salt"][42:44] == "00"
    ]
    free.sort(key=lambda e: (-e["bits"], e["at"]))
    if len(free) < len(ORDER):
        sys.exit(f"the bank has {len(free)} unspent salts of {deployer}, {len(ORDER)} are needed")
    out = dict(base)
    for name, e in zip(ORDER, free):
        want = create3_address(base["deployer"], e["salt"])
        if want.lower() != e["address"].lower():
            sys.exit(f"{name}: the bank says {e['address']}, CreateX's CREATE3 gives {want} for its salt")
        out[name] = {"salt": e["salt"].lower(), "address": want.lower()}
        print(f"{name:20s} {out[name]['address']}  {e['bits']} bits", file=sys.stderr)
    if not a.print:
        with open(a.out, "w") as f:
            json.dump(out, f, indent=2)
            f.write("\n")
        print(f"wrote {a.out}", file=sys.stderr)


if __name__ == "__main__":
    main()
