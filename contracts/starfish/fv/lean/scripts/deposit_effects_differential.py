#!/usr/bin/env python3
"""Compare the reviewed Rust effects function and funded record with Lean.

Pool methods, effects, asset_index, word and deposit_record are extracted
verbatim. The driver supplies decoded fields and explicit body-hash equality;
root-recency, output/migration hash construction and proof/parsing are outside
the comparison. Rust error messages are collapsed to the model's None.
No source edits, external crates, chain access, or proof-system assumptions.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
import tempfile

from differential import block, tool

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parents[1] / "block/src/lib.rs"
REVIEWED_COMMIT = "8e8dfab21eb04f7b7dfe218ee5feb40ee9987b45"
REVIEWED_SHA256 = "5a54237dbe083d382af770d9fdedb654a1da2c35fcde773ae7114ba6a14b7388"
U64 = 2**64 - 1
SEED = 0x52354445504F5349


def sha(data):
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def fixture(asset=0, pool=1_000_000, supply=500_000, dep=7, ex=0,
            fee=0, paid=20, out=0, nf0=0, nf1=0, key=3, root=0,
            body=1, out0=0, out1=0, memo0=0, memo1=0, dest=0, to=0, note=0):
    row = (asset, pool, supply, dep, ex, fee, paid, out, nf0, nf1, key,
           root, body, out0, out1, memo0, memo1, dest, to, note)
    assert len(row) == 20 and all(0 <= n <= U64 for n in row)
    return row


def corpus():
    named = {
        "funded_20_cost_13_refund_7": fixture(),
        "funded_exact_cost": fixture(paid=13),
        "funded_below_cost_rejected": fixture(paid=12),
        "positive_shares_zero_funding_rejected": fixture(paid=0),
        "funding_without_shares_rejected": fixture(dep=0),
        "no_input_no_deposit_rejected": fixture(dep=0, paid=0),
        "zero_deposit_live_note": fixture(pool=0, supply=0, dep=0, paid=0,
            nf0=1, root=1, fee=1000),
        "cost_u64_result_overflow": fixture(pool=U64, supply=0, dep=U64, paid=U64),
        "cost_u128_product_overflow": fixture(pool=U64, supply=U64, dep=U64, paid=U64),
        "u64_exact_cost": fixture(pool=0, supply=0, dep=U64, paid=U64),
        "positive_cost_below_unit_rate": fixture(pool=0, supply=U64, dep=1, paid=1),
        "body_mismatch": fixture(body=0),
        "memo_without_output": fixture(memo0=1),
        "root_without_notes": fixture(root=1),
        "deposit_key_conflict": fixture(nf0=3, root=1, fee=1000),
        "duplicate_notes": fixture(nf0=1, nf1=1, root=1, fee=1000),
        "bad_asset": fixture(asset=4),
        "zero_exit_address": fixture(ex=1, out=1, dest=1),
        "fee_share_sum_overflow": fixture(pool=0, supply=0, dep=U64,
            paid=U64, ex=2, out=1, fee=U64, dest=1, to=1),
    }
    rows = list(named.values())
    for asset in range(4):
        v = 100_000 if asset in (0, 3) else 100_000_000
        for pool, supply in [(0, 0), (1_000_000, 500_000), (500_000, 1_000_000),
                             (U64, 0), (U64, U64), (U64, U64-1)]:
            for shares in [0, 1, 7, 1000, U64]:
                cost = (shares * (pool+v) + supply+v-1) // (supply+v)
                for paid in sorted({0, max(0, cost-1), cost, cost+1, 20, U64}):
                    if paid <= U64:
                        rows.append(fixture(asset=asset, pool=pool, supply=supply,
                                            dep=shares, paid=paid))
        # Ordinary exit and migration, with no deposit, including zero recipients.
        for dest in range(3):
            for to in [0, 1, 255]:
                for shares, out in [(0, 0), (1, 0), (2, 1), (1000, 999), (1000, 1000)]:
                    rows.append(fixture(asset=asset, pool=0, supply=0, dep=0, paid=0,
                        nf0=1, root=1, fee=[1000, 1_000_000, 2_000_000, 1000][asset],
                        ex=shares, out=out, dest=dest, to=to, note=77))
    rng = random.Random(SEED)
    for _ in range(768):
        asset = rng.randrange(4)
        pool, supply, shares = [rng.randrange(1_000_001) for _ in range(3)]
        v = 100_000 if asset in (0, 3) else 100_000_000
        cost = (shares * (pool+v) + supply+v-1) // (supply+v)
        row = list(fixture(asset=asset, pool=pool, supply=supply, dep=shares,
                           paid=max(0, cost+rng.choice([-1, 0, 1, 1000]))))
        if rng.randrange(4) == 0:
            index = rng.choice([3, 6, 8, 9, 10, 11, 12, 13, 15, 17, 18])
            row[index] = rng.randrange(3 if index == 17 else 4)
        rows.append(tuple(row))
    return rows, named


def rust_harness(source):
    names = ["ASSETS", "EXIT_FEE_BPS", "MIN_FEE", "VIRTUAL",
             "DEPOSIT_LEN", "EXIT_LEN", "MIGRATION_LEN"]
    chunks = [re.search(rf"pub const {name}\b[^\n]+;", source).group() for name in names]
    chunks += ["#[derive(Clone, Copy)]\n" + block(source, "pub struct Pool {"),
               block(source, "impl Pool {"), block(source, "fn exit_fee("),
               block(source, "pub fn asset_index("), block(source, "fn word("),
               block(source, "pub fn deposit_record("), block(source, "struct Effects {"),
               block(source, "fn effects(")]
    # The handwritten code is deliberately only a fixture boundary. In
    # particular bodyMatches is NOT treated as evidence of a real hash check.
    adapter = r'''
use std::io::{self, BufRead};
struct Notes { root: [u8;32] }
struct State { pools: [Pool;ASSETS], notes: Notes, chain: [u8;32] }
impl State { fn knows(&self, _: &[u8;32]) -> bool { true } }
struct Spend {
 asset:[u8;32], dep:u64, exit:u64, fee:u64, root:[u8;32], body:[u8;32],
 out:[[u8;32];2], nullifiers:[[u8;32];2], deposit_key:[u8;32],
}
impl Spend {
 fn live_nullifiers(&self) -> Vec<[u8;32]> {
  self.nullifiers.iter().filter(|x| **x != [0;32]).copied().collect()
 }
 fn spent_keys(&self) -> Vec<[u8;32]> {
  let mut keys=self.live_nullifiers(); if self.dep>0 { keys.push(self.deposit_key); } keys
 }
}
enum Dest { None, Address([u8;20]), Move { to:[u8;20], note:[u8;32] } }
struct SpendData { amounts:[u64;2], memo_hashes:[[u8;32];2], dest:Dest, body_matches:bool }
fn body_bytes(_: &[u8;32], _: &Spend, d: &SpendData) -> Vec<u8> { vec![d.body_matches as u8] }
fn body_hash(bytes: &[u8]) -> [u8;32] { word(if bytes[0]==1 {99} else {98}) }
fn exit_record(_: &[u8;32], _: u64, _: &[u8;20]) -> [u8;EXIT_LEN] { [0;EXIT_LEN] }
fn migration_record(_: &[u8;20], _: &[u8;32], _: &[u8;32], _: u64) -> [u8;MIGRATION_LEN] { [0;MIGRATION_LEN] }
fn record_word(bytes: &[u8]) -> u64 {
 assert!(bytes[..24].iter().all(|x| *x==0)); u64::from_be_bytes(bytes[24..32].try_into().unwrap())
}
fn main() {
 for line in io::stdin().lock().lines() {
  let line=line.unwrap(); let n:Vec<u64>=line.split_whitespace().map(|s| s.parse().unwrap()).collect();
  assert_eq!(n.len(),20); assert!(n[0]<=4 && n[17]<=2);
  let prev=State { pools:[Pool {pool:n[1],shares:n[2]};ASSETS],notes:Notes {root:word(1)},chain:word(1) };
  let s=Spend {asset:word(n[0]+1),dep:n[3],exit:n[4],fee:n[5],nullifiers:[word(n[8]),word(n[9])],
   deposit_key:word(n[10]),root:word(n[11]),body:word(99),out:[word(n[13]),word(n[14])]};
  let mut to=[0;20];to[12..].copy_from_slice(&n[18].to_be_bytes());
  let dest=match n[17] {0=>Dest::None,1=>Dest::Address(to),_=>Dest::Move {to,note:word(n[19])}};
  let d=SpendData {amounts:[n[6],n[7]],memo_hashes:[word(n[15]),word(n[16])],dest,body_matches:n[12]!=0};
  match effects(&prev,&s,&d) {
   Err(_)=>println!("none"),
   Ok(e)=>{
    let refund=d.amounts[0].checked_sub(e.paid_in).expect("accepted intake exceeds funding");
    let record=match e.deposit {
     None=>"none".to_owned(),
     Some(r)=>format!("{} {} {} {}",record_word(&r[0..32]),record_word(&r[32..64]),
      record_word(&r[64..96]),record_word(&r[96..128])),
    };
    println!("some {} {} {} {} {} {} {}",e.paid_in,refund,e.paid_out,e.shares_in,e.shares_out,e.tip,record);
   }
  }
 }
}
'''
    return "\n\n".join(chunks) + adapter, chunks


def main():
    source = SOURCE.read_text()
    if sha(source) != REVIEWED_SHA256:
        raise SystemExit("block source changed; review the effects projection before changing its digest")
    harness, chunks = rust_harness(source)
    cases, named = corpus()
    data = "".join(" ".join(map(str, row)) + "\n" for row in cases)
    lake, rustc = tool("lake"), tool("rustc")
    subprocess.run([lake, "build", "Tacit.BlockRefinement"], cwd=ROOT, check=True)
    with tempfile.TemporaryDirectory(prefix="tacit-deposit-effects-") as tmp:
        src, binary = Path(tmp)/"reference.rs", Path(tmp)/"reference"
        src.write_text(harness)
        subprocess.run([rustc, "--edition=2021", "-C", "overflow-checks=yes", str(src), "-o", str(binary)], check=True)
        rust = subprocess.check_output([str(binary)], input=data, text=True)
        lean = subprocess.check_output([lake, "env", "lean", "--run", "scripts/DepositEffectsVectors.lean"],
                                       cwd=ROOT, input=data, text=True)
    rs, ls = rust.splitlines(), lean.splitlines()
    assert len(rs) == len(ls) == len(cases)
    mismatches = [dict(case=i, input=cases[i], rust=r, lean=l)
                  for i, (r, l) in enumerate(zip(rs, ls)) if r != l]
    report = dict(source_commit=REVIEWED_COMMIT, source="contracts/starfish/block/src/lib.rs",
        source_sha256=sha(source), effects_sha256=sha(block(source, "fn effects(")),
        extracted_chunks_sha256=sha("\n\n".join(chunks)), rust_adapter_sha256=sha(harness),
        lean_adapter_sha256=sha((ROOT/"scripts/DepositEffectsVectors.lean").read_bytes()),
        case_count=len(cases), accepted_count=sum(r.startswith("some ") for r in rs),
        rejected_count=sum(r == "none" for r in rs), mismatches=mismatches, seed=SEED,
        corpus_sha256=sha(data), rust_output_sha256=sha(rust), lean_output_sha256=sha(lean),
        named_cases={name: dict(input=row, result=rs[i]) for i, (name, row) in enumerate(named.items())},
        rustc=subprocess.check_output([rustc, "--version"], text=True).strip(),
        lean=subprocess.check_output([lake, "env", "lean", "--version"], cwd=ROOT, text=True).strip(),
        scope="Finite verbatim effects/Pool/record comparison, with explicit decoded fields and body-hash decision. Root recency, exit/migration record hashes, parsing, cryptography, EVM and full choose/apply/run are outside scope.",
        status="pass" if not mismatches else "fail")
    out = ROOT/"validation"
    out.mkdir(exist_ok=True)
    (out/"round5-deposit-effects-source.rs").write_text(harness)
    (out/"round5-deposit-effects-differential.json").write_text(json.dumps(report, indent=2)+"\n")
    print(json.dumps(report, indent=2))
    if mismatches:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
