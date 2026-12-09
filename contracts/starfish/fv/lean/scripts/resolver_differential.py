#!/usr/bin/env python3
"""Execute exact selected Rust resolver bodies and check their Lean certificates.

The function/struct bodies are copied byte-for-byte from locked upstream files.
The harness supplies only field constants, default-only environment accessors,
imports and standard-library derives; it does not run the complete PCS crate.
This is executable conformance evidence, not a verified Rust extraction.
--write creates reviewed fixtures; ordinary runs require exact fixture equality.
"""
from __future__ import annotations
import argparse
import concurrent.futures
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request

from differential import block, tool
from security_census import fold_bits, query_bits, floor

ROOT = Path(__file__).resolve().parents[1]
PREFIX = "crates/pcs/src/"
FILES = ["whir/config.rs", "whir/jagged.rs", "whir/compact_params.rs",
         "whir/zk.rs", "zk_budget.rs", "zk_mask.rs"]
COMMIT = "7b8ba2963f8388ffa4d563ad05360007eb374665"


def sources(source_dir):
    lock = json.loads((ROOT / "source-lock.json").read_text())
    expected = {i["path"]: i["sha256"] for i in lock["sources"]
                if i["repository"] == "z0r0z/Ziren" and i["commit"] == COMMIT}
    def read(name):
        path = PREFIX + name
        if source_dir:
            data = (source_dir / path).read_bytes()
        else:
            url = f"https://raw.githubusercontent.com/z0r0z/Ziren/{COMMIT}/{path}"
            data = urllib.request.urlopen(url, timeout=45).read()
        digest = hashlib.sha256(data).hexdigest()
        if expected.get(path) != digest:
            raise AssertionError(f"source lock mismatch: {path}")
        return name, data.decode()
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as executor:
        return dict(executor.map(read, FILES))


def harness(src):
    provenance = []
    def take(name, marker):
        text = src[name]
        value = block(text, marker)
        start = text.index(marker)
        provenance.append(dict(path=PREFIX + name, marker=marker,
                               first_line=text[:start].count("\n")+1,
                               last_line=text[:start+len(value)].count("\n")+1,
                               sha256=hashlib.sha256(value.encode()).hexdigest()))
        return value
    def constant(name, symbol):
        text = src[name]
        match = re.search(r"^[ \t]*(?:pub(?:\(crate\))? )?(?:const|static) " + symbol + r"\b[^\n]+;", text, re.M)
        if match is None:
            raise ValueError(symbol)
        value = match.group()
        provenance.append(dict(path=PREFIX+name, marker=symbol,
                               first_line=text[:match.start()].count("\n")+1,
                               last_line=text[:match.end()].count("\n")+1,
                               sha256=hashlib.sha256(value.encode()).hexdigest()))
        return value
    def functions(name, names):
        result=[]
        for symbol in names:
            match=re.search(r"^[ \t]*(?:pub(?:\(crate\))? )?(?:const )?fn "+symbol+r"\(",src[name],re.M)
            if match is None: raise ValueError(symbol)
            result.append(take(name,match.group()))
        return "\n\n".join(result)
    config = "\n".join([
        "#[derive(Clone, Debug)]",take("whir/config.rs","pub struct RoundConfig {"),
        "#[derive(Clone, Debug)]",take("whir/config.rs","pub struct WhirConfig {"),
        take("whir/config.rs","impl WhirConfig {")])
    jagged = "use super::config::{WhirConfig,RoundConfig}; use crate::{Field as JaggedVal,p3_field};\n"
    for symbol in ["DEFAULT_PER_COMPONENT_TARGET_BITS", "DEFAULT_ZERO_CREDIT_FLOOR_BITS", "COMPRESS_LOG_INV_RATES"]:
        jagged += constant("whir/jagged.rs",symbol)+"\n"
    jagged += functions("whir/jagged.rs",[
        "whir_config_for_fold_schedule", "core_whir_config", "core_schedule",
        "zero_credit_floor_bits", "queries_with_floor", "per_component_target_bits",
        "query_grinding_bits", "whir_batch_grinding_bits", "start_log_inv_rate",
        "later_round_johnson_m", "core_whir_config_without_batch_grind",
        "core_round_johnson_m", "bits_per_query", "queried_log_inv_rate",
        "compress_log_inv_rate", "compress_round0_folding", "compress_later_folding",
        "compress_johnson_m", "compress_query_grinding_bits", "compress_fold_grinding_bits",
        "compress_batch_grinding_bits", "bits_per_query_johnson",
        "min_queries_johnson_for_target", "fold_soundness_bits", "fold_grinding_bits",
        "fold_grinding_bits_for_target", "compress_whir_config", "size_tuned_whir_config",
        "size_tuned_whir_config_for_target"])
    jagged += "\n#[derive(Clone, Copy, Debug)]\n"+take("whir/jagged.rs","pub struct SizeTunedParams {")
    jagged += "\nimpl SizeTunedParams {\n"+functions("whir/jagged.rs",["queried_rates","compress"])+"\n}"
    compact = "use super::config::WhirConfig; use super::jagged::{bits_per_query_johnson,fold_soundness_bits,whir_config_for_fold_schedule};\n"
    compact += "#[derive(Clone, Debug)]\n"+take("whir/compact_params.rs","pub struct CompactWhirParameters {")
    compact += take("whir/compact_params.rs","impl Default for CompactWhirParameters {")
    compact += take("whir/compact_params.rs","impl CompactWhirParameters {")
    zk = "use super::config::WhirConfig; use crate::{Field as F,p3_field}; const EF_DIM:usize=5;\n"
    for name, symbol in [("zk_mask.rs","ZK_MASK_CELLS"),("whir/zk.rs","ZK_MASK_COORDS"),
                         ("whir/zk.rs","INPUT_MASK_ROWS"),("whir/zk.rs","ZK_FINAL_MIX_POW_BITS")]:
        zk += constant(name,symbol)+"\n"
    zk += "#[derive(Clone, Copy, Debug)]\n"+take("whir/zk.rs","pub struct ZkStage {")
    zk += take("whir/zk.rs","impl ZkStage {")
    zk += functions("whir/zk.rs",[
        "region_cells","zk_seeds","ceil_log2","zk_stages","zk_stages_unchecked",
        "final_mix_pow_bits","final_mix_bits","terminal_mix_credit","bits_per_query_johnson_at",
        "fold_soundness_bits_at","zk_compact_parameters","zk_compact_whir_config"])
    budget = "use crate::{p3_field,whir::{config::WhirConfig,zk::{zk_stages_unchecked,ZK_MASK_COORDS}}};\n"
    budget += constant("zk_budget.rs","FOLD_MESSAGE_FREE")
    budget += functions("zk_budget.rs",["effective_grind_bits","structural_counts"])
    budget += "\npub struct ZkBudget; impl ZkBudget {\n"+functions("zk_budget.rs",["stage_violations"])+"\n}"
    prelude = r'''
#![allow(dead_code)]
extern crate alloc;
mod p3_field {
 pub trait PrimeField64 { const ORDER_U64:u64; }
 pub trait TwoAdicField { const TWO_ADICITY:usize; }
}
pub struct Field;
impl p3_field::PrimeField64 for Field { const ORDER_U64:u64=2130706433; }
impl p3_field::TwoAdicField for Field { const TWO_ADICITY:usize=24; }
type InnerVal=Field;
mod air { pub const EXTENSION_DEGREE:usize=5; }
// Explicit DEFAULT-only environment. The computation bodies below are unchanged.
mod params {
 pub fn env_usize(_: &str, default:usize)->usize { default }
 pub fn env_f64(_: &str, default:f64)->f64 { default }
 pub fn env_opt_usize(_: &str, default:Option<usize>)->Option<usize> { default }
}
'''
    driver = r'''
fn main() {
 std::panic::set_hook(Box::new(|_| {}));
 for profile in ["core","compress","q6","private"] {
  for lsh in 4usize..=26 {
   let attempt=std::panic::catch_unwind(|| {
    let cfg=match profile {
     "core"=>whir::jagged::core_whir_config(lsh),
     "compress"=>whir::jagged::compress_whir_config(lsh),
     "q6"=>whir::compact_params::CompactWhirParameters::default().resolve(lsh).expect("rejected geometry"),
     _=>whir::zk::zk_compact_whir_config(lsh),
    };
    let mut output=String::new();
    output+=&format!("S {profile} {lsh} {} {} {}\n",cfg.final_poly_log_degree,cfg.batch_pow_bits,cfg.final_pow_bits);
    let stages=if profile=="private" { Some(whir::zk::zk_stages(&cfg,lsh)) } else { None };
    let mut rem=lsh;
    for (i,rp) in cfg.round_parameters.iter().enumerate() {
     let m=if profile=="core" {if i==0 {0} else {3}} else {1};
     let rate=if i==0 {cfg.starting_log_inv_rate} else {cfg.round_parameters[i-1].log_inv_rate};
     let (c,d)=if let Some(st)=&stages {(st[i].coefficients(),1usize<<st[i].domain_log)} else {(1,1usize<<rate)};
     let queries=if i+1==cfg.round_parameters.len() {cfg.final_queries} else {rp.num_queries};
     let target=if profile=="q6" {117} else {112};
     output+=&format!("Q {profile}/{lsh}/{i} {c} {d} {m} {queries} {target}\n");
     for step in 1..=rp.folding_factor {
      let (log_len,bits)=if let Some(st)=&stages {
       let log_len=st[i].domain_log+rp.folding_factor-step;
       (log_len,whir::zk::fold_soundness_bits_at(st[i].log_inv_rate(),log_len,m))
      } else {(rem-step+rate,whir::jagged::fold_soundness_bits(rate,rem-step,m))};
      output+=&format!("F {profile}/{lsh}/{i}/{step} {c} {d} {} {m} {}\n",1usize<<log_len,bits.floor() as usize);
     }
     if let Some(st)=&stages {
      let st=&st[i];
      output+=&format!("G {profile}/{lsh}/{i} {} {} {} {} {} {}\n",st.width,st.seeds,st.main,st.aux,st.carried,st.domain_log);
     }
     rem-=rp.folding_factor;
    }
    output
   });
   match attempt {
    Ok(output)=>print!("{output}"),
    Err(error)=>{
     let reason=error.downcast_ref::<String>().cloned().or_else(||error.downcast_ref::<&str>().map(|s|s.to_string())).unwrap_or("non-string panic".into());
     println!("R {profile} {lsh} {}",reason.replace('\n'," "));
    }
   }
  }
 }
}
'''
    code=prelude+"\nmod zk_budget {\n"+budget+"\n}\nmod whir {\n"
    for name,body in [("config",config),("jagged",jagged),("compact_params",compact),("zk",zk)]:
        code+="pub mod "+name+" {\n"+body+"\n}\n"
    return code+"}\n"+driver,provenance


def run(source_dir):
    code,fragments=harness(sources(source_dir))
    rustc=tool("rustc")
    with tempfile.TemporaryDirectory(prefix="tacit-resolver-") as temp:
        src=Path(temp)/"resolver.rs";binary=Path(temp)/"resolver"
        src.write_text(code)
        subprocess.run([rustc,"--edition=2021","-O","-C","overflow-checks=yes",str(src),"-o",str(binary)],check=True)
        output=subprocess.check_output([str(binary)],text=True,timeout=45)
    queries=[];folds=[];geometry=[];accepted=[];rejected=[]
    for line in output.splitlines():
        kind,label,*nums=line.split()
        if kind=="S":accepted.append([label,*map(int,nums)])
        elif kind=="R":rejected.append([label,int(nums[0])," ".join(nums[1:])])
        elif kind=="G":geometry.append([label,*map(int,nums)])
        elif kind=="Q":
            c,d,m,q,target=map(int,nums);bits=query_bits(c,d,m,q)
            assert bits>=target and query_bits(c,d,m,q-1)<target,(line,bits)
            queries.append([label,c,d,m,q,target])
        elif kind=="F":
            c,d,n,m,b=map(int,nums);bits=fold_bits(c,d,m,n)
            assert floor(bits)==b,(line,bits)
            folds.append([label,c,d,n,m,b])
    return dict(source_commit=COMMIT,heights_tested=list(range(4,27)),
                profiles=["core","compress","q6","private"],accepted=accepted,rejected=rejected,
                queries=queries,folds=folds,geometry=geometry),code,fragments,rustc


def lean_fixture(data):
    lines=["import Tacit.SecurityBudget","","/-! Generated from execution of locked Rust bodies. The JSON/source harness",
           "is executable evidence; the following certificates are checked by Lean's kernel.",
           "Successful resolver output is not necessarily an implemented/deployed proof geometry. -/",
           "namespace Tacit.ResolverFixtures","open Tacit.SecurityBudget",
           "set_option maxRecDepth 100000","set_option maxHeartbeats 0",
           "set_option exponentiation.threshold 10000",""]
    for name,typ,rows in [("queries","QueryTerm",data['queries']),("folds","FoldTerm",data['folds'])]:
        lines += [f"def {name} : List {typ} := ["]
        lines += ["  ⟨\""+row[0]+"\","+",".join(map(str,row[1:]))+"⟩"+("," if i+1<len(rows) else "]") for i,row in enumerate(rows)]
    minimum=min(row[-1] for row in data['folds'])
    lines += ["", "/-- Every returned query count is exactly minimal for its raw target. -/",
      "theorem query_counts_minimal : queries.all (fun t => queryCertificate t t.target &&",
      "    !(queryCertificate { t with queries := t.queries - 1 } t.target)) = true := by decide",
      "", "/-- Both sides of each reported fold floor are certified with exact integers. -/",
      "theorem fold_floors_exact : folds.all (fun t => foldCertificate t t.floor &&",
      "    !(foldCertificate t (t.floor+1))) = true := by decide",
      "", "/-- The exact minimum over all returned geometries; no blanket 112-bit assertion. -/",
      f"theorem returned_fold_minimum : folds.all (fun t => decide ({minimum} ≤ t.floor)) = true ∧",
      f"    folds.any (fun t => decide (t.floor = {minimum})) = true := by decide",
      "", "end Tacit.ResolverFixtures", ""]
    return "\n".join(lines)


def main():
    ap=argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--source-dir",type=Path)
    ap.add_argument("--write",action="store_true")
    args=ap.parse_args()
    data,code,fragments,rustc=run(args.source_dir)
    outputs={ROOT/"validation/resolver-fixtures.json":json.dumps(data,indent=2)+"\n",
             ROOT/"validation/resolver-harness.rs":code,
             ROOT/"validation/resolver-fragments.json":json.dumps(fragments,indent=2)+"\n",
             ROOT/"Tacit/ResolverFixtures.lean":lean_fixture(data)}
    for path,content in outputs.items():
        if args.write:path.write_text(content)
        elif path.read_text()!=content:raise AssertionError(f"reviewed resolver output differs: {path}")
    report=dict(compiler=subprocess.check_output([rustc,"--version"],text=True).strip(),
                source_commit=COMMIT,source_fragments=len(fragments),
                harness_sha256=hashlib.sha256(code.encode()).hexdigest(),
                accepted_configurations=len(data['accepted']),rejected_configurations=len(data['rejected']),
                query_minima=len(data['queries']),fold_floors=len(data['folds']),
                lowest_returned_fold_floor=min(r[-1] for r in data['folds']),mismatches=0,
                scope="Exact selected Rust bodies; default environment; field constants fixed; no full PCS build, Rust semantics proof, environment override or deployed artifact claim.")
    (ROOT/"validation/resolver-differential.json").write_text(json.dumps(report,indent=2)+"\n")
    print(json.dumps(report,indent=2))


if __name__=="__main__":main()
