#!/usr/bin/env python3
"""Round 5: compare Lean bytes with frozen 32-query spend Serde.

The integer corpus exhausts all zero-, one- and two-byte inputs for both u32
and u64, then adds longer boundary, suffix, overlong, truncation and overflow
cases. Full spend values exercise only canonical serialization and shape/read
roundtrips, with seven varied sibling counts and distinct payload contents.
No proof verification, proof mutation or proof-system soundness is attempted.
"""
from __future__ import annotations

from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import tempfile

from round5_relation_binding import FROZEN_TACIT_COMMIT, run_check as relation_binding

ROOT = Path(__file__).resolve().parents[1]
REPO = ROOT.parents[3]
HARNESS = ROOT / "harnesses/round4-codec"
SPEND = ROOT.parents[1] / "spend"


def tool(name):
    found = shutil.which(name)
    if found:
        return found
    return str(Path.home() / (".elan/bin" if name == "lake" else ".cargo/bin") / name)


def varint(n):
    out = bytearray()
    while n >= 128:
        out.append(n % 128 + 128)
        n //= 128
    out.append(n)
    return bytes(out)


def corpus(caps):
    rows = []
    integers = {0,1,2,126,127,128,129,255,256,16383,16384}
    for bit in (21,28,32,35,42,49,56,63,64):
        integers.update((2**bit-1,2**bit,2**bit+1))
    for kind in ("u32","u64"):
        inputs = {b""}
        inputs.update(bytes([a]) for a in range(256))
        inputs.update(bytes([a,b]) for a in range(256) for b in range(256))
        for n in sorted(integers):
            canonical = varint(n)
            for suffix in (b"",b"\x00",b"\xff\x7e"):
                inputs.add(canonical+suffix)
                for padding in (1,2,5,10):
                    inputs.add(canonical[:-1]+bytes([canonical[-1]+128])+b"\x80"*(padding-1)+b"\x00"+suffix)
            inputs.update(canonical[:end] for end in range(len(canonical)))
        for length in range(1,13):
            inputs.add(b"\x80"*length)
            inputs.add(b"\xff"*length)
        rows.extend(kind+"|"+data.hex() for data in sorted(inputs,key=lambda b:(len(b),b)))
    p = 0x7f000001
    reps = [0,1,127,128,255,256,65535,65536,p-2,p-1,p,p+1,2**32-1]
    rng = random.Random(20261209)
    reps.extend(rng.randrange(2**32) for _ in range(256))
    monty = {n.to_bytes(4,"little") for n in reps}
    for n in reps[:13]:
        data = n.to_bytes(4,"little")
        monty.update(data[:length] for length in range(4))
        monty.add(data+b"\x00")
        monty.add(data+b"\xff\x7e")
    rows.extend("monty|"+data.hex() for data in sorted(monty,key=lambda b:(len(b),b)))
    counts = [[0]*7,[1]*7,[127]*7,[128]*7,caps]
    for index in range(7):
        count = [0]*7
        count[index] = caps[index]
        counts.append(count)
    counts.extend([[rng.randrange(cap+1) for cap in caps] for _ in range(12)])
    rows.extend("shape|"+",".join(map(str,ns))+"|"+str(index+1) for index,ns in enumerate(counts))
    return rows


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    cargo,lake = tool("cargo"),tool("lake")
    env = dict(os.environ)
    env["PATH"] = str(Path(cargo).parent)+os.pathsep+env.get("PATH","")
    env["CARGO_NET_GIT_FETCH_WITH_CLI"] = "true"
    # Keep all generated build output under Lake's ignored build directory.
    env["CARGO_TARGET_DIR"] = str(ROOT / ".lake/round4-codec-target")
    command = [cargo,"run","--locked","--release","--manifest-path",str(HARNESS/"Cargo.toml")]
    binding = relation_binding()
    config_run = subprocess.run(command,input="config\n",text=True,capture_output=True,env=env)
    if config_run.returncode:
        (ROOT/"validation/round5-codec-runtime.log").write_text(config_run.stderr)
        raise SystemExit(config_run.stderr)
    kind,query_count,input_rounds,log_lde,round_heights = config_run.stdout.strip().split("|")
    assert kind == "config"
    query_count,input_rounds,log_lde = map(int,(query_count,input_rounds,log_lde))
    round_heights = list(map(int,round_heights.split(",")))
    assert query_count == binding["constants"]["NUM_QUERIES"] == 32
    caps = [query_count*log_lde]*input_rounds + [query_count*h for h in round_heights]
    assert caps == [448,448,448,448,352,256,192]
    rows = corpus(caps)
    result = subprocess.run(command,input="\n".join(rows)+"\n",text=True,capture_output=True,env=env)
    (ROOT/"validation/round5-codec-runtime.log").write_text("RUN: "+" ".join(command)+"\nCONFIG:\n"+config_run.stdout+config_run.stderr+"\nCORPUS:\n"+result.stderr+f"\nEXIT: {result.returncode}\n")
    if result.returncode:
        raise SystemExit(result.stderr)
    rust = result.stdout.splitlines()
    assert len(rust) == len(rows),(len(rust),len(rows))
    lean_inputs,expected,shapes = [],[],[]
    for request,response in zip(rows,rust):
        if request.startswith("shape|"):
            _,counts,length,fields,data = response.split("|")
            lean_inputs.append(response)
            expected.append(f"shape|{counts}|{length}|{fields}|OK32+64")
            assert int(fields) == 19319
            shapes.append(dict(siblings=list(map(int,counts.split(","))),bytes=int(length),base_field_elements=int(fields),
                payload_sha256=hashlib.sha256(bytes.fromhex(data)).hexdigest(),seed=int(request.split("|")[2])))
        else:
            lean_inputs.append(request)
            expected.append(response)
    with tempfile.TemporaryDirectory(prefix="tacit-codec-") as temp:
        input_file = Path(temp)/"vectors.txt"
        input_file.write_text("\n".join(lean_inputs)+"\n")
        lean_command = [lake,"env","lean","--run","scripts/CodecVectors.lean",str(input_file)]
        lean_result = subprocess.run(lean_command,cwd=ROOT,text=True,capture_output=True,env=env)
    (ROOT/"validation/round5-codec-lean.log").write_text("RUN: lake env lean --run scripts/CodecVectors.lean <temporary vector file>\n"+lean_result.stderr+f"EXIT: {lean_result.returncode}\n")
    if lean_result.returncode:
        raise SystemExit(lean_result.stderr[:4000]+lean_result.stdout[-2000:])
    lean = lean_result.stdout.splitlines()
    assert len(lean) == len(expected),(len(lean),len(expected))
    mismatches = [(i,rows[i][:120],a[:200],b[:200]) for i,(a,b) in enumerate(zip(expected,lean)) if a != b]
    meta = json.loads(subprocess.check_output([cargo,"metadata","--locked","--format-version","1","--manifest-path",str(HARNESS/"Cargo.toml")],env=env,text=True))
    packages = {p["name"]:p for p in meta["packages"]}
    assert packages["postcard"]["version"] == "1.2.0"
    p3 = Path(packages["p3-monty-31"]["manifest_path"]).parent.parent
    postcard = Path(packages["postcard"]["manifest_path"]).parent
    sources = {}
    for path in [SPEND/"src/lib.rs",SPEND/"src/shape.rs",SPEND/"Cargo.lock",
                 ROOT.parents[1]/"vendor/p3-uni-stark/src/proof.rs"]:
        sources[str(path.relative_to(REPO))] = digest(path)
    external = {}
    for path in ["monty-31/src/monty_31.rs","field/src/extension/mod.rs",
                 "field/src/extension/quintic_extension.rs","util/src/array_serialization.rs",
                 "fri/src/proof.rs","symmetric/src/hash.rs",
                 "merkle-tree/src/pruning.rs","merkle-tree/src/hiding_mmcs.rs"]:
        external["Plonky3/"+path] = digest(p3/path)
    for path in ["src/de/deserializer.rs","src/ser/serializer.rs","src/varint.rs"]:
        external["postcard/"+path] = digest(postcard/path)
    counts = dict(Counter(row.split("|")[0] for row in rows))
    report = dict(
        schema_version=2,source_commit=FROZEN_TACIT_COMMIT,
        query_count=query_count,sibling_caps=caps,base_field_elements=19319,
        historical_round4_artifact="validation/round4-codec-differential.json",
        plonky3_commit="0d803737b681774186cd283b1fd2d8e493655c82",postcard_version="1.2.0",
        postcard_crate_sha256="5431b3dcfdf6d1985c87d11f267a171c0dec0a8cd544c6727b747d36365f1fca",
        serde_version=packages["serde"]["version"],rustc=subprocess.check_output([tool("rustc"),"--version"],text=True).strip(),
        cases=counts,total_comparisons=len(rows),mismatch_count=len(mismatches),mismatches=mismatches[:20],
        integer_exhaustion="For each of u32 and u64: every 0-, 1-, and 2-byte input; additional longer boundary/suffix/overlong/truncated/overflow cases.",
        full_values=shapes,full_value_bytes=sum(s["bytes"] for s in shapes),
        source_sha256=sources,external_source_sha256=external,harness_lock_sha256=digest(HARNESS/"Cargo.lock"),
        input_sha256=hashlib.sha256(("\n".join(rows)+"\n").encode()).hexdigest(),
        expected_output_sha256=hashlib.sha256(("\n".join(expected)+"\n").encode()).hexdigest(),
        lean_output_sha256=hashlib.sha256(lean_result.stdout.encode()).hexdigest(),
        scope="Finite execution evidence: actual pinned Postcard and Monty31 primitives, canonical full Proof<Config> Serde plus actual shape::holds/encoded_len/read, and Lean full-payload parser in 32- and 64-bit modes. Canonical full values are synthetic shape-conforming containers; no cryptographic validity or proof verification. The universal Rust/Serde-to-Lean refinement and allocation behavior remain unproved.")
    assert min(v["bytes"] for v in shapes) == 78831
    assert max(v["bytes"] for v in shapes) == 161782
    (ROOT/"validation/round5-codec-differential.json").write_text(json.dumps(report,indent=2)+"\n")
    if mismatches:
        raise SystemExit(f"FAIL: {len(mismatches)} differing codec records: {mismatches[:5]}")
    print(f"PASS: {len(rows)} codec comparisons; {counts}; {report['full_value_bytes']} full-payload bytes; no mismatches.")


if __name__ == "__main__":
    main()
