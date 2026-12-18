#!/usr/bin/env python3
"""Finite comparison of Lean selection with verbatim Rust take + choose callback.

The Rust adapter stubs only the candidate/Spend structures and R::verify result.
Its take function and the held/cap/u64/proof callback are copied verbatim from
pinned source. This checks the projection's transcription, not crypto/parsing or
all Rust apply/run behavior. No third-party Rust crates are needed.
"""
from __future__ import annotations
import argparse
import hashlib
import json
from pathlib import Path
import random
import shutil
import subprocess

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT.parents[1] / "block/src/lib.rs"
PIN = json.loads((ROOT/"source-lock.json").read_text())["current_tacit"]
M = 2**64 - 1


def sha(data):
    if isinstance(data, str): data = data.encode()
    return hashlib.sha256(data).hexdigest()


def fixture(used, held, caps, posts):
    assert len(used) <= 3 and len(held) == 8 and len(caps) == 4
    values = [len(used), *used, *([0]*(3-len(used))), *held, *caps, len(posts)]
    for present, asset, paid, shares, proof, keys in posts:
        assert len(keys) <= 3 and 0 <= asset < 4 and paid <= M and shares <= M
        values += [present, asset, paid, shares, proof, len(keys), *keys, *([0]*(3-len(keys)))]
    assert all(0 <= x < 2**128 for x in values)
    return " ".join(map(str, values))


def corpus():
    rows = []
    # Explicit boundary grid with a later competing candidate to expose whether
    # rejected entries accidentally consume keys or mutate held balances.
    for units in [0, 1, M-1, M, M+1]:
        for paid in [0, 1, M]:
            for shares in [0, 1, M]:
                for cap in [0, M]:
                    rows.append(fixture([], [units, M, 0, 0, 0, 0, 0, 0], [cap, M, M, M],
                        [(1, 0, paid, shares, 1, [7]), (1, 0, 0, 0, 1, [7]),
                         (1, 1, 1, 1, 1, [8]), (1, 1, 1, 1, 1, [8])]))
    rows += [
        fixture([], [0]*8, [M]*4, []),
        # Intake from the funded-20/cost-13/refund-7 effects vector fits a cap
        # only 13 above the held pool. A competing deposit is rejected at cap.
        fixture([], [1000000,500000,0,0,0,0,0,0], [1000013,M,M,M],
                [(1,0,13,7,1,[7]), (1,0,13,7,1,[8]), (1,0,0,0,1,[8])]),
        fixture([1, 1], [0]*8, [M]*4, [(1,0,0,0,1,[1]), (1,0,0,0,1,[2])]),
        fixture([], [0]*8, [M]*4, [(0,0,M,M,1,[9]), (1,0,1,1,0,[9]), (1,0,1,1,1,[9])]),
        fixture([], [0]*8, [M]*4, [(1,0,0,0,1,[]), (1,0,0,0,1,[2,2]), (1,0,0,0,1,[2])]),
    ]
    rng = random.Random(26703)
    boundary = [0, 1, 2, M//2, M-1, M]
    for _ in range(768):
        used = [rng.randrange(1, 8) for _ in range(rng.randrange(4))]
        held = [rng.choice(boundary + [M+1, 2*M]) for _ in range(8)]
        caps = [rng.choice(boundary) for _ in range(4)]
        posts = []
        for _ in range(rng.randrange(9)):
            posts.append((int(rng.random() > .15), rng.randrange(4), rng.choice(boundary),
                rng.choice(boundary), int(rng.random() > .2),
                [rng.randrange(1, 8) for _ in range(rng.randrange(4))]))
        rows.append(fixture(used, held, caps, posts))
    return "\n".join(rows) + "\n"


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--lake", default=shutil.which("lake") or str(Path.home()/".elan/bin/lake"))
    ap.add_argument("--rustc", default=shutil.which("rustc") or str(Path.home()/".cargo/bin/rustc"))
    args = ap.parse_args()
    source = SOURCE.read_text()
    expected = "5a54237dbe083d382af770d9fdedb654a1da2c35fcde773ae7114ba6a14b7388"
    if sha(source) != expected:
        raise SystemExit("block/src/lib.rs changed; review the pinned selector projection before updating its digest")
    start = source.index("pub fn take(spends:")
    take = source[start:source.index("\n}\n", start)+2]
    start = source.index("    let taken = take(&spends, &posted_all, |j, c| {")
    callback = source[start:source.index("    });", start)+7]
    rust = r'''use std::collections::BTreeSet;
use std::io::{self, BufRead};
#[derive(Clone)]
pub struct Spend { keys: Vec<[u8;32]> }
impl Spend { fn spent_keys(&self) -> Vec<[u8;32]> { self.keys.clone() } }
pub struct Effects { asset: usize, paid_in: u64, shares_in: u64, nullifiers: Vec<[u8;32]> }
pub struct Candidate { effects: Effects, publics: bool, proof: (usize,usize) }
pub struct Posted { candidate: Option<Candidate> }
struct R;
impl R { fn verify(publics: &bool, _proof: &[u8]) -> bool { *publics } }
fn key(n: u128) -> [u8;32] { let mut k=[0;32]; k[16..].copy_from_slice(&n.to_be_bytes()); k }
''' + take + r'''
fn main() {
 for line in io::stdin().lock().lines() {
  let text=line.unwrap();
  let ns:Vec<u128>=text.split_whitespace().map(|s|s.parse().unwrap()).collect();
  assert!(ns.len()>=17 && ns.len()==17+9*ns[16] as usize);
  let spends=vec![Spend { keys: ns[1..1+ns[0] as usize].iter().map(|n|key(*n)).collect() }];
  let mut held=[(0u128,0u128);4];
  let mut caps=[0u64;4];
  for a in 0..4 { held[a]=(ns[4+2*a],ns[5+2*a]); caps[a]=ns[12+a] as u64; }
  let mut posted_all=Vec::new();
  for j in 0..ns[16] as usize {
   let o=17+9*j;
   let candidate=if ns[o]==0 { None } else { Some(Candidate {
    publics:ns[o+4]!=0,proof:(0,0),effects:Effects { asset:ns[o+1] as usize,
    paid_in:ns[o+2] as u64,shares_in:ns[o+3] as u64,
    nullifiers:ns[o+6..o+6+ns[o+5] as usize].iter().map(|n|key(*n)).collect() } }) };
   posted_all.push(Posted { candidate });
  }
  let queued=vec![Vec::<u8>::new();ns[16] as usize];
''' + callback + r'''
  let mut out:Vec<String>=taken.iter().map(|b|if *b {"1"} else {"0"}.to_owned()).collect();
  for (u,s) in held { out.push(u.to_string()); out.push(s.to_string()); }
  println!("{}",out.join(" "));
 }
}
'''
    out = ROOT/"validation"
    out.mkdir(exist_ok=True)
    build = ROOT/".lake/block-selection-differential"
    build.mkdir(parents=True,exist_ok=True)
    rustfile = out/"block-selection-source.rs"
    rustfile.write_text(rust)
    executable = build/"block-selection-source"
    subprocess.run([args.rustc, "--edition=2021", str(rustfile), "-o", str(executable)],check=True)
    data = corpus()
    rust_output = subprocess.check_output([str(executable)],input=data,text=True)
    lean_output = subprocess.check_output([args.lake,"env","lean","--run","BlockSelectionVectors.lean"],
                                         input=data,text=True,cwd=ROOT)
    expected_lines, actual_lines = rust_output.splitlines(), lean_output.splitlines()
    assert len(expected_lines) == len(actual_lines) == len(data.splitlines())
    mismatches = [i for i,(a,b) in enumerate(zip(expected_lines,actual_lines)) if a != b]
    report = {"source_commit":PIN,"source":"contracts/starfish/block/src/lib.rs",
        "source_sha256":sha(source),"take_sha256":sha(take),"callback_sha256":sha(callback),
        "rust_adapter_sha256":sha(rust),"lean_adapter_sha256":sha((ROOT/"BlockSelectionVectors.lean").read_bytes()),
        "lean_model_sha256":sha((ROOT/"Tacit/BlockControlFlow.lean").read_bytes()),
        "case_count":len(expected_lines),"mismatches":mismatches,
        "corpus_sha256":sha(data),"rust_output_sha256":sha(rust_output),"lean_output_sha256":sha(lean_output),
        "rustc":subprocess.check_output([args.rustc,"--version"],text=True).strip(),
        "lean":subprocess.check_output([args.lake,"env","lean","--version"],text=True,cwd=ROOT).strip(),
        "status":"pass" if not mismatches else "fail",
        "scope":"Finite selector/callback transcription comparison only. Verbatim take and choose callback; explicit candidate fields and stub proof decisions. Includes deliberately unprepared candidates. Does not verify parser, crypto, full choose/apply/run, queue hash or EVM."}
    (out/"block-selection-differential.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))
    if mismatches: raise SystemExit(1)

if __name__ == "__main__": main()
