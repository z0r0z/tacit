#!/usr/bin/env python3
"""Verifies a places file (script/create3.json) against the live salt bank and the chain, place by place, and says which places are FIXED
(made for the new deployment: the chain, boxes, zap, the two legs, hasher, SP1 verifier, seats) and which are still ALPHA PLACEHOLDERS (the
Ziren entry, tail, closing module and kernels, carried over from the alpha until the final entry exists). Read only: a GET of the salt
bank and `eth_getCode` calls on a public RPC; nothing is sent, no salt is spent.

  python3 script/verify-create3-places.py [--places FILE] [--alpha FILE] [--bank URL|FILE] [--rpc URL | --offline]
                                          [--regen] [--tac-init-hash 0x..] [--json OUT]

TacitV2Calls, TacitV2Lens and ZirenStreamGate are FIXED places too once assigned; while one is all zero it is reported UNSET (and fails under `--require-final`).

Exit status 0 only when every FIXED place passes every check; a placeholder never fails the run by itself (it is reported), unless
`--require-final` is given (then any placeholder fails: the gate to run right before a deployment).

Checks, per place:
  shape      the salt is 32 bytes, starts with the deployer's address, and a zero byte follows (what `_checkPlace` requires)
  address    the address is where CreateX's CREATE3 puts that salt for the deployer (recomputed here with `cast keccak`)
  bank       the salt is in the bank with the same address and is not marked spent (a place not in the bank is reported, not failed:
             the bank lists mined salts, not every place)
  chain      FIXED places: no code at the place and none at its CREATE3 proxy (a proxy holding code means the salt is spent);
             PLACEHOLDERS: whether they hold the alpha's code (then `deployZiren` would refuse them)
  alike      no two places share a salt or an address
  bits       leading zero bits of the address, computed here, against the bank's claim
Then the TAC pair (`TAC_SALT_MAINNET`, `SWITCHED_TAC_MAINNET` of the deploy script): the pair must give the address from the chain's place and
the SwitchedTac creation-code hash (read from `out/TacitBlocksV2.sol/SwitchedTac.json`, or `--tac-init-hash`).
`--regen`: the generator's own choice (`gen-create3-places.py`) is made from the same bank and compared with the file: a committed core place
that the bank now shows spent, or one the generator would not pick again, is reported.
"""
import argparse, importlib.util, json, os, re, subprocess, sys, urllib.request

sys.dont_write_bytecode = True

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
CREATEX = "0xba5Ed099633D3B313e4D5F7bdc1305d3c28ba5Ed"
PROXY_INIT = "0x67363d3d37363d34f03d5260086018f3"
RPC = "https://ethereum-rpc.publicnode.com"
# what the deploy script makes; the file's key FixedTurns is the seats' place on a new deployment
CORE = ["TacitBlocksV2", "TacitV2Boxes", "TacitV2Zap", "TacitV2Calls", "TacitV2Lens", "ZirenStreamGate", "ZirenBlockVerifier", "SP1BlockVerifier", "TacitV2Hasher", "SP1VerifierPraxis", "FixedTurns"]
ROLE = {"TacitV2Calls": "calls", "TacitV2Lens": "lens", "ZirenStreamGate": "stream gate", "TacitBlocksV2": "chain", "TacitV2Boxes": "boxes", "TacitV2Zap": "zap", "ZirenBlockVerifier": "hash leg",
        "SP1BlockVerifier": "SP1 leg", "TacitV2Hasher": "hasher", "SP1VerifierPraxis": "SP1 verifier", "FixedTurns": "seats"}


def keccak(hexdata: str) -> str:
    return subprocess.check_output(["cast", "keccak", hexdata], text=True).strip()


def guarded_salt(deployer: str, salt: str) -> str:
    return keccak("0x" + deployer[2:].lower().rjust(64, "0") + salt[2:])


def proxy_address(deployer: str, salt: str) -> str:
    return "0x" + keccak("0xff" + CREATEX[2:].lower() + guarded_salt(deployer, salt)[2:] + keccak(PROXY_INIT)[2:])[-40:]


def create3_address(deployer: str, salt: str) -> str:
    return "0x" + keccak("0xd694" + proxy_address(deployer, salt)[2:] + "01")[-40:]


def bits(addr: str) -> int:
    v = int(addr[2:], 16)
    return 160 - v.bit_length()


def load(src: str):
    if src.startswith("http"):
        req = urllib.request.Request(src, headers={"User-Agent": "places-verify"})
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.load(r)
    return json.load(open(src))


def rpc_code(rpc: str, addr: str) -> str:
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "eth_getCode", "params": [addr, "latest"]}).encode()
    req = urllib.request.Request(rpc, body, {"Content-Type": "application/json", "User-Agent": "places-verify"})
    with urllib.request.urlopen(req, timeout=30) as r:
        out = json.load(r)
    if "result" not in out:
        raise RuntimeError(f"eth_getCode {addr}: {out}")
    return out["result"]


def kernel_key(k: str) -> bool:
    return re.fullmatch(r"ZirenKernel\d\d", k) is not None


def tac_constants():
    src = open(os.path.join(HERE, "DeployTacitBlocksV2.s.sol")).read()
    salt = re.search(r"TAC_SALT_MAINNET\s*=\s*(0x[0-9a-fA-F]{64})", src)
    addr = re.search(r"SWITCHED_TAC_MAINNET\s*=\s*(0x[0-9a-fA-F]{40})", src)
    return (salt.group(1) if salt else None), (addr.group(1) if addr else None)


def switched_tac_init_hash(arg):
    if arg:
        return arg, "--tac-init-hash"
    art = os.path.join(ROOT, "out", "TacitBlocksV2.sol", "SwitchedTac.json")
    if os.path.exists(art):
        obj = json.load(open(art))["bytecode"]["object"]
        return keccak(obj if obj.startswith("0x") else "0x" + obj), art
    return None, None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--places", default=os.path.join(HERE, "create3.json"))
    ap.add_argument("--alpha", default=os.path.join(ROOT, "test", "fixtures", "create3-alpha.json"))
    ap.add_argument("--bank", default="https://api.tacit.finance/prover/salt/bank")
    ap.add_argument("--rpc", default=RPC)
    ap.add_argument("--offline", action="store_true", help="no RPC: the chain checks are skipped (and said to be)")
    ap.add_argument("--regen", action="store_true")
    ap.add_argument("--tac-init-hash")
    ap.add_argument("--require-final", action="store_true", help="fail while any place is still an alpha placeholder")
    ap.add_argument("--json", help="write the report here")
    a = ap.parse_args()

    places = json.load(open(a.places))
    alpha = json.load(open(a.alpha))
    deployer = places["deployer"]
    bank_doc = load(a.bank)
    bank = {e["salt"].lower(): e for e in bank_doc["bank"]}
    problems = []
    rows = []

    if places.get("createx", "").lower() != CREATEX.lower():
        problems.append(f"createx is {places.get('createx')}, not {CREATEX}")
    if places.get("deployer", "").lower() != alpha["deployer"].lower():
        problems.append("the deployer differs from the alpha file's")
    if not a.offline and rpc_code(a.rpc, CREATEX) in ("0x", ""):
        problems.append("CreateX holds no code on this RPC")

    names = [k for k, v in places.items() if isinstance(v, dict)]
    alpha_salts = {v["salt"].lower() for v in alpha.values() if isinstance(v, dict)}
    counted = places.get("ZirenKernelCount")
    kernels = sorted(k for k in names if kernel_key(k))
    if counted is not None and not (1 <= counted <= len(kernels)):
        problems.append(f"ZirenKernelCount {counted} is not within the {len(kernels)} kernel places")

    unset = [k for k in names if k in ("TacitV2Calls", "TacitV2Lens", "ZirenStreamGate") and int(places[k]["salt"], 16) == 0 and int(places[k]["address"], 16) == 0]
    names = [k for k in names if k not in unset]
    for k in unset:
        print(f"UNSET {k}: no salt or address assigned; the deploy script refuses mainnet until it is")
        if a.require_final:
            problems.append(f"--require-final: {k} is unset")

    seen_salt, seen_addr = {}, {}
    for name in names:
        p = places[name]
        salt, addr = p["salt"].lower(), p["address"].lower()
        core = name in CORE
        # a place is an alpha placeholder when it is not a core place of the new deployment: the same salt as the alpha file's
        placeholder = salt in alpha_salts and alpha.get(name, {}).get("salt", "").lower() == salt
        row = {"place": name, "role": ROLE.get(name, "ziren"), "salt": salt, "address": addr, "kind": "FIXED" if core and not placeholder else "ALPHA-PLACEHOLDER", "fail": []}
        if core and placeholder:
            row["fail"].append("a core place that is still the alpha's")
        if not core and not placeholder:
            row["kind"] = "NEW-ZIREN"  # a Ziren place the alpha did not have: assigned for the new entry
        if len(salt) != 66 or not salt.startswith(deployer.lower()) or salt[42:44] != "00":
            row["fail"].append("shape: not the deployer's salt with a zero byte")
        want = create3_address(deployer, salt)
        if want != addr:
            row["fail"].append(f"address: CreateX's CREATE3 gives {want}")
        row["bits"] = bits(want)
        e = bank.get(salt)
        if e is None:
            row["bank"] = "not in the bank"
        else:
            row["bank"] = "spent" if e.get("spent") else "unspent"
            if e["address"].lower() != want:
                row["fail"].append(f"bank: lists {e['address']} for this salt")
            if e["bits"] != row["bits"]:
                row["fail"].append(f"bank: claims {e['bits']} bits, the address has {row['bits']}")
            if e.get("spent") and row["kind"] != "ALPHA-PLACEHOLDER":
                row["fail"].append("bank: the salt is spent")
        if salt in seen_salt or addr in seen_addr:
            row["fail"].append(f"alike: same salt or address as {seen_salt.get(salt) or seen_addr.get(addr)}")
        seen_salt[salt], seen_addr[addr] = name, name
        if a.offline:
            row["chain"] = "skipped (--offline)"
        else:
            c_target, c_proxy = rpc_code(a.rpc, addr), rpc_code(a.rpc, proxy_address(deployer, salt))
            has_t, has_p = c_target not in ("0x", ""), c_proxy not in ("0x", "")
            if row["kind"] == "ALPHA-PLACEHOLDER":
                row["chain"] = "holds code (the alpha's)" if has_t else "empty"
                if has_t:
                    row["chain_note"] = "deployZiren requires an empty place: replace it with a fresh one when the entry is final"
            else:
                row["chain"] = "empty" if not (has_t or has_p) else ("target holds code" if has_t else "proxy holds code")
                if has_t or has_p:
                    row["fail"].append(f"chain: {row['chain']}: the salt is spent")
        rows.append(row)

    missing = [k for k in CORE if k not in names and k not in unset]
    if missing:
        problems.append(f"core places missing: {missing}")
    chain_addr = places.get("TacitBlocksV2", {}).get("address", "").lower()
    if chain_addr == "0x0000000000000c9e1d42cbd694a1dd3715e22d83":
        problems.append("the chain's place is the live alpha's")

    # the TAC pair
    tac_salt, tac_addr = tac_constants()
    init_hash, init_src = switched_tac_init_hash(a.tac_init_hash)
    tac = {"salt": tac_salt, "address": tac_addr, "init_hash": init_hash, "init_hash_from": init_src}
    if not (tac_salt and tac_addr):
        problems.append("the deploy script has no TAC pair")
    elif init_hash is None:
        tac["status"] = "not checked: no SwitchedTac artifact in out/ and no --tac-init-hash (run forge build, or pass the hash)"
    else:
        derived = "0x" + keccak("0xff" + chain_addr[2:] + tac_salt[2:] + init_hash[2:])[-40:]
        tac["derived"] = derived
        tac["bits"] = bits(derived)
        if derived.lower() != tac_addr.lower():
            problems.append(f"TAC pair: the salt gives {derived} from the chain place, the script says {tac_addr}")
            tac["status"] = "FAIL"
        else:
            tac["status"] = "ok"

    regen = None
    if a.regen:
        spec = importlib.util.spec_from_file_location("gen", os.path.join(HERE, "gen-create3-places.py"))
        gen = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(gen)
        taken = {v["salt"].lower() for v in alpha.values() if isinstance(v, dict)}
        free = [e for e in bank_doc["bank"] if not e.get("spent") and e["salt"].lower() not in taken
                and e["salt"].lower().startswith(alpha["deployer"].lower()) and e["salt"][42:44] == "00"]
        free.sort(key=lambda e: (-e["bits"], e["at"]))
        pick = dict(zip(gen.ORDER, free))
        # a committed place is stable when the generator would still give that name the same salt
        regen = []
        for n in gen.ORDER:
            have = places.get(n, {}).get("salt", "").lower()
            got = pick.get(n, {}).get("salt", "").lower()
            state = "same" if have == got else ("committed salt now spent in the bank" if bank.get(have, {}).get("spent") else "the generator would pick another")
            regen.append({"place": n, "committed": have, "regenerated": got, "state": state})

    # the report
    print(f"places file {a.places}\nbank {a.bank}: {len(bank)} salts, {sum(1 for e in bank.values() if not e.get('spent'))} unspent; rpc {'none' if a.offline else a.rpc}\n")
    print(f"{'place':20s} {'role':13s} {'kind':18s} {'bits':>4s}  {'bank':16s} chain")
    for r in rows:
        if kernel_key(r["place"]) and r["place"] != kernels[0]:
            continue
        label = r["place"] if not (kernel_key(r["place"]) and len(kernels) > 1) else f"{r['place']}..{kernels[-1][-2:]}"
        print(f"{label:20s} {r['role']:13s} {r['kind']:18s} {r['bits']:4d}  {r['bank']:16s} {r['chain']}")
    kr = [r for r in rows if kernel_key(r["place"])]
    if kr:
        kinds = {r["kind"] for r in kr}
        bs = [r["bits"] for r in kr]
        print(f"  ({len(kr)} kernel places, {min(bs)}..{max(bs)} bits, kinds {sorted(kinds)}, chain {sorted({r['chain'] for r in kr})}, ZirenKernelCount {counted if counted is not None else 'unset: all in use'})")
    print(f"\nTAC pair: {tac.get('status', 'FAIL')} salt {tac_salt} -> {tac_addr}" + (f" ({tac.get('bits')} bits, init hash from {init_src})" if init_hash else ""))
    if regen:
        print("\nregeneration against this bank:")
        for g in regen:
            print(f"  {g['place']:20s} {g['state']}")
    fixed = [r for r in rows if r["kind"] == "FIXED"]
    ph = [r for r in rows if r["kind"] == "ALPHA-PLACEHOLDER"]
    bad = [r for r in rows if r["fail"]]
    for r in bad:
        for f in r["fail"]:
            print(f"FAIL {r['place']}: {f}")
    for pb in problems:
        print(f"FAIL {pb}")
    print(f"\n{len(fixed)} fixed core places, {len(ph)} alpha placeholders ({', '.join(sorted({r['role'] for r in ph}))}); "
          f"{len(bad)} places failing, {len(problems)} file-level problems")
    ok = not bad and not problems
    if a.require_final and ph:
        print("FAIL --require-final: placeholders remain")
        ok = False
    if a.json:
        json.dump({"places": rows, "tac": tac, "regen": regen, "problems": problems, "ok": ok}, open(a.json, "w"), indent=2)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
