#!/usr/bin/env python3
"""Compare exact pinned Rust BlockOut encoding/decoding with Lean's N4 model.

The Rust functions/structs are copied byte-for-byte into a temporary driver;
only derives and the driver scaffolding are added. The Solidity shift/cast
adapter is handwritten and guarded by exact reviewed source snippets. This
finite check is implementation evidence, not a proof of compiler/EVM semantics.
"""
from __future__ import annotations
import hashlib
import json
from pathlib import Path
import random
import re
import subprocess
import tempfile
import lock as source_lock
from differential import block, tool

ROOT = source_lock.ROOT
SOURCE = "contracts/starfish/block/src/lib.rs"
SOLIDITY = "contracts/starfish/src/TacitBlocksV2.sol"
SEED = 0x4E345354415445
WIDTHS = [256]*10 + [64,256,32,160,64] + [64]*8 + [256]*2 + [64]*4


def rust_source(text):
    pieces = [re.search(r"pub const ASSETS\b[^\n]+;",text).group(),
              re.search(r"pub const BLOCK_WORDS\b[^\n]+;",text).group(),
              "#[derive(Clone, Copy, Debug, Default, PartialEq)]\n"+block(text,"pub struct Pool {"),
              block(text,"fn word("),block(text,"fn word_value("),
              block(text,"pub fn time_word("),block(text,"pub fn caps_word("),
              block(text,"pub fn pools_word("),
              "#[derive(Clone, Debug, PartialEq)]\n"+block(text,"pub struct BlockOut {"),
              block(text,"impl BlockOut {")]
    driver = r'''
use std::io::{self, BufRead};
fn fixed<const N: usize>(s: &str) -> [u8; N] {
    assert_eq!(s.len(), 2*N);
    core::array::from_fn(|i| u8::from_str_radix(&s[2*i..2*i+2], 16).unwrap())
}
fn main() {
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        let t: Vec<&str> = line.split_whitespace().collect();
        assert_eq!(t.len(),29);
        let w = |i: usize| fixed::<32>(t[i]);
        let u = |i: usize| u64::from_str_radix(t[i],16).unwrap();
        let b = BlockOut {
            prev:w(0), next:w(1), prev_root:w(2), next_root:w(3),
            outputs_hash:w(4), nullifiers_hash:w(5), anchors_hash:w(6),
            deposits_hash:w(7), exits_hash:w(8), relation:w(9),
            queue_len:u(10), queue_hash:w(11),
            skipped:u32::from_str_radix(t[12],16).unwrap(),
            fee_to:fixed::<20>(t[13]), time:u(14),
            pools:core::array::from_fn(|i| Pool {pool:u(15+2*i), shares:u(16+2*i)}),
            migrations_hash:w(23), migration_totals_hash:w(24),
            caps:core::array::from_fn(|i| u(25+i)),
        };
        let encoded = b.encode();
        assert_eq!(encoded.len(),576);
        assert_eq!(BlockOut::decode(&encoded).unwrap(), b);
        assert!(BlockOut::decode(&encoded[..575]).is_none());
        let mut extra = encoded.clone(); extra.push(0);
        assert!(BlockOut::decode(&extra).is_none());
        let mut bad_queue = encoded.clone(); bad_queue[10*32] = 1;
        assert!(BlockOut::decode(&bad_queue).is_none());
        println!("{}", encoded.iter().map(|b| format!("{:02x}",b)).collect::<String>());
    }
}
'''
    return "\n\n".join(pieces)+driver


def solidity_adapter(encoded):
    """Numeric semantics of the exact reviewed cast/shift snippets below."""
    words=[int.from_bytes(encoded[32*i:32*i+32],"big") for i in range(18)]
    m64=(1<<64)-1
    t=words[12]&m64
    fee=(words[12]>>64)&((1<<160)-1)
    skipped=words[12]>>224
    pools=[]
    for a in range(4):
        v=words[13+a//2]>>(128 if a%2==0 else 0)
        pools.extend([(v>>64)&m64,v&m64])
    caps=[(words[17]>>(64*(3-a)))&m64 for a in range(4)]
    return words[:10]+[words[10],words[11],skipped,fee,t]+pools+words[15:17]+caps


def check_solidity_source(text):
    flat=" ".join(text.split())
    snippets=[
      "if (publicValues.length != 32 * PUBLIC_WORDS) revert BadPublicValues();",
      "returns (bytes32[18] memory w, uint256 t, uint256 done, uint256 skip, bytes32 capsThen)",
      "w = abi.decode(publicValues, (bytes32[18]));",
      "uint256 w12 = uint256(w[12]);", "t = uint64(w12);",
      "address feeTo = address(uint160(w12 >> 64));", "skip = w12 >> 224;",
      "uint256 v = uint256(w[13 + a / 2]) >> (a % 2 == 0 ? 128 : 0);",
      "inChain_ = [uint256(uint64(p0 >> 192)), uint64(p0 >> 64), uint64(p1 >> 192), uint64(p1 >> 64)];",
      "if (uint64(v >> 64) != inChain_[a]) revert Insolvent();",
      "poolWords[0] = w[13];", "poolWords[1] = w[14];",
      "return Pool(uint64(v >> 64), uint64(v));",
      "return uint64(uint256(packed) >> (64 * (ASSETS - uint256(asset))));",
      "if (w[17] != capsThen) revert WrongCaps();",
      "_migrate(lists.migrations, lists.migrationTotals, w[15], w[16], height + 1, inChain_, pay, nExits + nDeposits);",
      "uint256 nSpends = lists.nullifiers.length;",
      "if (_listHash(2, nSpends, abi.encodePacked(lists.nullifiers)) != w[5]) revert BadList(2);",
      "if (_listHash(3, lists.anchors.length, abi.encodePacked(lists.anchors)) != w[6]) revert BadList(3);",
      "if (_listHash(4, nDeposits, deposits) != w[7] || lists.refunds.length != nDeposits) revert BadList(4);",
      "if (_listHash(5, nExits, exits) != w[8]) revert BadList(5);",
      "_checkOutputs(lists.leaves, lists.memos, w[4]);",
      "return sha256(abi.encodePacked(LIST_DOMAIN, tag, uint64(count), items));",
    ]
    for fragment in snippets:
        if fragment not in flat:
            raise AssertionError(f"reviewed Solidity source changed: {fragment}")
    return len(snippets)


def run():
    text=source_lock.read_pinned(SOURCE).decode();sol=source_lock.read_pinned(SOLIDITY).decode()
    snippets=check_solidity_source(sol)
    rng=random.Random(SEED)
    cases=[[0]*29,[(1<<w)-1 for w in WIDTHS],[(i+1)% (1<<w) for i,w in enumerate(WIDTHS)]]
    for i,w in enumerate(WIDTHS):
        for bit in (0,w//2,w-1):
            v=[0]*29;v[i]=1<<bit;cases.append(v)
    cases += [[rng.getrandbits(w) for w in WIDTHS] for _ in range(256)]
    wire="".join(" ".join(format(v,f"0{w//4}x") for v,w in zip(case,WIDTHS))+"\n" for case in cases)
    source=rust_source(text);lake=tool("lake");rustc=tool("rustc")
    subprocess.run([lake,"build","Tacit.Statement"],cwd=ROOT,check=True)
    with tempfile.TemporaryDirectory(prefix="tacit-statement-") as temp:
        src=Path(temp)/"encoder.rs";binary=Path(temp)/"encoder";src.write_text(source)
        subprocess.run([rustc,"--edition=2021","-O","-C","overflow-checks=yes",str(src),"-o",str(binary)],check=True)
        rust=subprocess.run([str(binary)],input=wire,text=True,capture_output=True,check=True).stdout.splitlines()
        lean=subprocess.run([lake,"env","lean","--run","scripts/StatementVectors.lean"],cwd=ROOT,input=wire,text=True,capture_output=True,check=True).stdout.splitlines()
    if len(rust)!=len(cases) or len(lean)!=len(cases):raise AssertionError("wrong output count")
    for i,(case,r,l) in enumerate(zip(cases,rust,lean)):
        if r!=l:raise AssertionError(f"Rust/Lean byte mismatch case {i}")
        if solidity_adapter(bytes.fromhex(r))!=case:raise AssertionError(f"Solidity adapter mismatch case {i}")
    report={"source_commit":source_lock.current_tacit(), "cases":len(cases),
      "byte_comparisons":len(cases)*576,"field_comparisons":len(cases)*29,
      "rust_decode_negative_checks":len(cases)*3,"mismatches":0,
      "source_sha256":hashlib.sha256(text.encode()).hexdigest(),
      "solidity_sha256":hashlib.sha256(sol.encode()).hexdigest(),
      "extracted_rust_sha256":hashlib.sha256(source.encode()).hexdigest(),
      "reviewed_solidity_snippets":snippets,"seed":SEED,
      "scope":"Verbatim Rust word/time_word/caps_word/pools_word/BlockOut words+encode+decode versus Lean encodeBytes; handwritten Solidity shift/cast adapter",
      "limitations":"Finite differential evidence. No EVM execution, extraction proof, SHA-256 collision resistance, or compiler correctness theorem."}
    (ROOT/"validation/statement-differential.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))

if __name__=="__main__":run()
