#!/usr/bin/env python3
"""Exact arithmetic for the Ziren PCS accounting at the commit source-lock.json pins.

The accounting functions are extracted from the locked sources, compiled with a
driver at stacking height 21 (the one height a verifier accepts), and every value
they report is compared with exact integer and rational arithmetic. The outputs are
validation/current-parameters*.json and *.rs, Tacit/CurrentParameters.lean (the
fold, query and mix certificates) and the generated block of
Tacit/CurveCertificates.lean (the stripe-batching legs).

This is not a verified extraction of Rust and not an end-to-end PCS soundness
theorem. Accounting-source identity is distinct from deployment and release key
identity.
"""
from __future__ import annotations
import argparse
import concurrent.futures
from decimal import Decimal, localcontext
from fractions import Fraction
import hashlib
import json
import math
from math import isqrt
from pathlib import Path
import re
import subprocess
import tempfile
import lock
from differential import block, tool
ROOT=lock.ROOT
PREFIX="crates/pcs/src/"
COMMIT=lock.commit_of(lock.ZIREN)
FILES=["whir/config.rs","whir/jagged.rs","whir/compact_params.rs","whir/zk.rs","zk_budget.rs","zk_mask.rs","params.rs","jagged_pcs.rs"]
CALCULATOR_REVISION=json.loads((ROOT/"validation/independent-calculator/source.json").read_text())["revision"]
P=2130706433
FIELD=P**5
LSH=21
PROFILES=["core","compress","q6","private"]
BATCH_PROFILES=["core","compress","wrap","q6","private"]
CURVE_MARKERS=("-- BEGIN GENERATED (scripts/current_parameters.py)\n","-- END GENERATED\n")


def sources(source_dir):
    def read(name):
        return name,lock.fetch_ziren(PREFIX+name,source_dir).decode()
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
        return dict(pool.map(read,FILES))


def production_facts(src):
    """The source facts the driver relies on, checked on the locked text."""
    pcs=src["jagged_pcs.rs"]
    assert "pub const DEFAULT_LOG_STACKING_HEIGHT: u32 = "+str(LSH)+";" in pcs
    assert re.search(r"pub fn pick_log_stacking_height\([^)]*\) -> u32 \{\s*DEFAULT_LOG_STACKING_HEIGHT\s*\}",pcs)
    header=re.compile(r"if bundle\.commit\.log_stacking_height != DEFAULT_LOG_STACKING_HEIGHT \{")
    rejecting=[m for m in header.finditer(pcs) if re.search(r"return (?:None|false);",pcs[m.end():m.end()+400])]
    assert len(rejecting)==3,"every verifier entry rejects a bundle of any other stacking height"
    jagged=src["whir/jagged.rs"]
    # How each profile's schedule check calls the batching term: the driver mirrors these arguments.
    assert "batching_credit_bits(start, lsh, 3, 0, CORE_MAX_STRIPES, config.batch_pow_bits)" in jagged
    assert "batching_credit_bits(rates[0], lsh, k0, m, params.max_stripes, params.batch_pow)" in jagged
    assert re.search(r"batching_credit_bits\(\s*self\.queried_log_inv_rates\[0\],\s*lsh,\s*self\.folds\[0\],\s*self\.johnson_m,\s*COMPACT_MAX_STRIPES,\s*self\.batching_grinding_bits,?\s*\)",src["whir/compact_params.rs"])
    zk=src["whir/zk.rs"]
    assert "super::jagged::batching_soundness_bits(first.log_inv_rate(), first.domain_log, m, stripes)" in zk
    assert "zk_batching_bits(&cfg, lsh, m, ZK_MAX_STRIPES)" in zk
    return dict(log_stacking_height=LSH,rejecting_entries=len(rejecting))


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
    for symbol in ["DEFAULT_PER_COMPONENT_TARGET_BITS", "DEFAULT_ZERO_CREDIT_FLOOR_BITS", "COMPRESS_LOG_INV_RATES", "CORE_MAX_STRIPES", "COMPRESS_MAX_STRIPES", "WRAP_MAX_STRIPES", "BCHKS_MIN_M", "BATCHING_TARGET_BITS"]:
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
        "fold_grinding_bits_for_target", "fold_soundness_bits_sizing", "dkt_psi",
        "dkt_finite_certificate", "dkt_bounds", "theorem_m", "curve_theorem_m",
        "grind_credit_bits", "batching_soundness_bits", "batching_credit_bits",
        "compress_whir_config", "wrap_whir_config", "size_tuned_whir_config",
        "size_tuned_whir_config_for_target"])
    jagged += "\n#[derive(Clone, Copy, Debug)]\n"+take("whir/jagged.rs","pub struct SizeTunedParams {")
    jagged += "\nimpl SizeTunedParams {\n"+functions("whir/jagged.rs",["queried_rates","compress","wrap_defaults","wrap"])+"\n}"
    jagged += "\n#[derive(Clone, Copy, Debug)]\n"+take("whir/jagged.rs","pub enum DktRadius {")
    compact = "use super::config::WhirConfig; use super::jagged::{bits_per_query_johnson,fold_soundness_bits,whir_config_for_fold_schedule};\n"
    compact += "#[derive(Clone, Debug)]\n"+take("whir/compact_params.rs","pub struct CompactWhirParameters {")
    compact += take("whir/compact_params.rs","impl Default for CompactWhirParameters {")
    compact += take("whir/compact_params.rs","impl CompactWhirParameters {")
    compact += constant("whir/compact_params.rs", "COMPACT_MAX_STRIPES")
    compact += functions("whir/compact_params.rs", ["compact_whir_config"])
    zk = "use super::config::WhirConfig; use crate::{Field as F,p3_field}; const EF_DIM:usize=5;\n"
    for name, symbol in [("zk_mask.rs","ZK_MASK_CELLS"),("whir/zk.rs","ZK_MASK_COORDS"),
                         ("whir/zk.rs","INPUT_MASK_ROWS"),("whir/zk.rs","ZK_MAX_STRIPES"),("whir/zk.rs","ZK_FINAL_MIX_POW_BITS")]:
        zk += constant(name,symbol)+"\n"
    zk += "#[derive(Clone, Copy, Debug)]\n"+take("whir/zk.rs","pub struct ZkStage {")
    zk += take("whir/zk.rs","impl ZkStage {")
    zk += functions("whir/zk.rs",[
        "region_cells","zk_seeds","ceil_log2","zk_stages","zk_stages_unchecked",
        "final_mix_pow_bits","final_mix_bits","terminal_mix_credit","bits_per_query_johnson_at",
        "fold_soundness_bits_at","zk_batching_bits","zk_compact_parameters","zk_compact_whir_config"])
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
'''
    prelude += "\nmod params {\n"+functions("params.rs", ["env_usize", "env_opt_usize", "env_f64"])+"\n}\n"
    driver = r'''
fn main() {
 std::panic::set_hook(Box::new(|_| {}));
 for profile in ["core","compress","q6","private","wrap"] {
  for lsh in [21usize] {
   let attempt=std::panic::catch_unwind(|| {
    let cfg=match profile {
     "core"=>whir::jagged::core_whir_config(lsh),
     "compress"=>whir::jagged::compress_whir_config(lsh),
     "q6"=>whir::compact_params::compact_whir_config(lsh),
     "wrap"=>whir::jagged::wrap_whir_config(lsh),
     _=>whir::zk::zk_compact_whir_config(lsh),
    };
    let mut output=String::new();
    output+=&format!("S {profile} {lsh} {} {} {}\n",cfg.final_poly_log_degree,cfg.batch_pow_bits,cfg.final_pow_bits);
    let stages=if profile=="private" { Some(whir::zk::zk_stages(&cfg,lsh)) } else { None };
    let mut rem=lsh;
    // The wrap schedule is read for its batching term; its queries and folds are not swept.
    if profile!="wrap" {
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
      output+=&format!("F {profile}/{lsh}/{i}/{step} {c} {d} {} {m} {} {bits:.15}\n",1usize<<log_len,bits.floor() as usize);
     }
     if let Some(st)=&stages {
      let st=&st[i];
      output+=&format!("G {profile}/{lsh}/{i} {} {} {} {} {} {}\n",st.width,st.seeds,st.main,st.aux,st.carried,st.domain_log);
     }
     rem-=rp.folding_factor;
    }
    }
    // The batching term as each profile's schedule check calls it.
    let (log_inv_rate,log_n,m,stripes,first_fold,k)=match profile {
     "private"=>{
      let first=whir::zk::zk_stages_unchecked(&cfg,lsh)[0];
      (first.log_inv_rate(),first.domain_log,whir::zk::zk_compact_parameters().johnson_m,whir::zk::ZK_MAX_STRIPES,cfg.round_parameters[0].folding_factor,first.coefficients())
     }
     _=>{
      let rate=cfg.starting_log_inv_rate;
      let fold=cfg.round_parameters[0].folding_factor;
      let (m,stripes)=match profile {
       "core"=>(0usize,whir::jagged::CORE_MAX_STRIPES),
       "compress"=>(whir::jagged::SizeTunedParams::compress().johnson_m,whir::jagged::COMPRESS_MAX_STRIPES),
       "wrap"=>(whir::jagged::SizeTunedParams::wrap().johnson_m,whir::jagged::WRAP_MAX_STRIPES),
       _=>(whir::compact_params::CompactWhirParameters::default().johnson_m,whir::compact_params::COMPACT_MAX_STRIPES),
      };
      (rate as f64,lsh-fold+rate,m,stripes,fold,1usize<<(lsh-fold))
     }
    };
    let bits=whir::jagged::batching_soundness_bits(log_inv_rate,log_n,m,stripes);
    output+=&format!("B {profile}/{lsh} {k} {} {m} {stripes} {} {bits:.15} {log_inv_rate:?} {first_fold}\n",1usize<<log_n,bits.floor() as usize);
    // The same inputs through dkt_bounds: the curve bound and the line bound.
    let n=2f64.powi(log_n as i32);
    let coefficients=n*2f64.powf(-log_inv_rate);
    let radius=if m==0 {
     let rho=2f64.powf(-log_inv_rate);
     whir::jagged::DktRadius::Gap((1.0+rho)/2.0-(n*rho-1.0).sqrt()/n.sqrt())
    } else { whir::jagged::DktRadius::Multiplicity(m) };
    let curve=stripes.saturating_sub(1).max(1) as f64;
    let (curve_bound,_)=whir::jagged::dkt_bounds(coefficients,n,radius,curve);
    let (line_bound,_)=whir::jagged::dkt_bounds(coefficients,n,radius,1.0);
    output+=&format!("D {profile}/{lsh} {coefficients:?} {} {curve_bound:?} {line_bound:?}\n",coefficients as i128);
    if let Some(st)=&stages {
      let last=st.last().unwrap();
      let bits=whir::zk::final_mix_bits(last,1);
      output+=&format!("M private/{lsh} {} {} 1 {} {bits:.15}\n",last.coefficients()-1,1usize<<last.domain_log,bits.floor() as usize);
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



def ceil_sqrt_ratio(num, den):
    assert num > 0 and den > 0
    r = isqrt(num // den)
    return r + (r*r*den < num)


def ceil_div(num, den):
    return (num + den - 1) // den


def exact_floor(error):
    """Largest b with error/F <= 2^-b, using only integers."""
    b = FIELD.bit_length() + error.denominator.bit_length() - error.numerator.bit_length()
    while error.numerator * 2**b > FIELD * error.denominator:
        b -= 1
    while error.numerator * 2**(b+1) <= FIELD * error.denominator:
        b += 1
    return b


def display_bits(error):
    with localcontext() as ctx:
        ctx.prec = 100
        return (Decimal(FIELD)*Decimal(error.denominator)/Decimal(error.numerator)).ln()/Decimal(2).ln()


def query_bits(c, d, m, q):
    """Raw bits of q queries at rate c/d and radius multiplicity m (0 is unique decoding)."""
    with localcontext() as ctx:
        ctx.prec = 100
        rho = Decimal(c) / d
        agreement = (1 + rho)/2 if m == 0 else rho.sqrt()*(1 + Decimal(1)/(2*m))
        return -q*(agreement.ln()/Decimal(2).ln())


def close(a, b, tolerance=1e-12):
    return abs(a-b) <= tolerance*max(1.0, abs(a), abs(b))


def dkt_term(label, coefficients, domain, radius_m, curve=1, list_charge=3):
    k, n, r = coefficients, domain, radius_m
    d = k-1
    assert 1 <= d <= n-2, (label,k,n)
    if r:
        m = max(r,3)
        a = ceil_sqrt_ratio((2*r+1)**2*d*n, (2*r)**2)
        assert (a-1)**2*(2*r)**2 < (2*r+1)**2*d*n <= a*a*(2*r)**2
    else:
        a = ceil_div(n+k,2)
        m = 3
        while (2*m+1)**2*d*n > m*m*(n+k)**2:
            m += 1
        assert 4*d*n < (n+k)**2
        assert m==3 or (m-1)**2*(n+k)**2 < (2*m-1)**2*d*n
    b = ceil_sqrt_ratio((2*m+1)**2*n,4*d)-1
    z = ceil_div((2*m+1)**2*n,12*d)-1
    assert k <= a <= n and a*a > n*d
    assert b*b*4*d < (2*m+1)**2*n <= (b+1)**2*4*d
    assert z*12*d < (2*m+1)**2*n <= (z+1)*12*d
    psi = 1+(2*d-1)*(2*b-1)+2*max(b-2*d-1,0)
    den = a-d
    num = ((2*b-1)*z+curve*(n-k)*b)*den+(n-k+1)*(curve*b+z*psi)
    lst = min(b,n*(a-d)//(a*a-n*d))
    total = Fraction(num+list_charge*lst*den,den)
    term = dict(label=label,coefficients=k,domain=n,radiusM=r,m=m,agreement=a,
                jet=b,zDegree=z,curve=curve,listCharge=list_charge,floor=exact_floor(total))
    evidence = dict(term,error_numerator=total.numerator,error_denominator=total.denominator,
                    exceptional_numerator=num,exceptional_denominator=den,list_bound=lst,
                    raw_bits=str(display_bits(total)))
    return term,evidence


def ord_bound(code, jet, challenge):
    """Lemma 4.3's E_ord at jet degree `jet` and challenge degree `challenge` for a curve."""
    k, n, a, ell = code["coefficients"], code["domain"], code["agreement"], code["curve"]
    d = k-1
    psi = 1+(2*d-1)*(2*jet-1)+2*max(jet-2*d-1,0)
    return Fraction((2*jet-1)*challenge+ell*(n-k)*jet)+Fraction((n-k+1)*(ell*jet+challenge*psi),a-d)


def finite_interpolation(code):
    """Least bound over the jet degree b of the finite interpolation certificate at multiplicity 3.

    Mirrors dkt_finite_certificate: b runs over d*b < 3A, the challenge degree h is the least one
    that keeps the support count above the multiplicity constraints (integer division truncates
    toward zero, as in the source), and each (b, h) is rechecked by the explicit sums.
    """
    k, n, a, ell = code["coefficients"], code["domain"], code["agreement"], code["curve"]
    d = k-1
    m = 3
    c = m*a
    best = None
    for b in range(1,(c-1)//d+1):
        local = min(m-1,b)
        kk = sum(c-d*j for j in range(b+1))
        w = sum(j*(c-d*j) for j in range(b+1))
        r = n*sum(m-j for j in range(local+1))
        v = n*sum(j*(m-j) for j in range(local+1))
        if kk <= r:
            continue
        numerator, denominator = ell*(w-v), kk-r
        quotient = abs(numerator)//denominator*(1 if numerator >= 0 else -1)
        h = max(ell*b,quotient,0)
        variables = sum((c-d*j)*(h+1-ell*j) for j in range(b+1))
        constraints = n*sum((m-j)*(h+1-ell*j) for j in range(local+1))
        if variables <= constraints:
            continue
        bound = ord_bound(code,b,h)
        if best is None or bound < best["bound"]:
            best = dict(jet=b,challenge=h,bound=bound,variables=variables,constraints=constraints)
    return best


def batching_candidates(k, n, radius_m, stripes):
    """The row code of a batching challenge and its candidate bounds, in exact arithmetic."""
    curve = max(stripes-1,1)
    line,line_evidence = dkt_term("line",k,n,radius_m,1,0)
    m, a, jet, z = line["m"], line["agreement"], line["jet"], line["zDegree"]
    d = k-1
    code = dict(label=None,coefficients=k,domain=n,radiusM=radius_m,m=m,agreement=a,curve=curve)
    challenge = ceil_div(curve*(2*m+1)**2*n,12*d)-1
    assert challenge*12*d < curve*(2*m+1)**2*n <= (challenge+1)*12*d
    paper = dict(jet=jet,challenge=challenge,bound=ord_bound(code,jet,challenge))
    finite = finite_interpolation(code)
    plain = Fraction(curve*((n-k)+2),2) if radius_m == 0 else None
    # What dkt_bounds returns before the unique-decoding bound is applied.
    dkt = paper["bound"] if finite is None else min(paper["bound"],finite["bound"])
    charged = dkt if plain is None else min(dkt,plain)
    return dict(code=code,line_bound=ord_bound(dict(code,curve=1),jet,z),line_z=z,paper=paper,
                finite=finite,plain=plain,dkt=dkt,charged=charged)


def independent_module():
    """Load the independently supplied calculator files after checking their digest."""
    import importlib.util
    import sys
    folder=ROOT/'validation/independent-calculator'
    meta=json.loads((folder/'source.json').read_text())
    for item in meta['files']:
        assert hashlib.sha256((folder/item['path']).read_bytes()).hexdigest()==item['sha256']
    for name in ('calc','dkt'):
        spec=importlib.util.spec_from_file_location(name,folder/(name+'.py'))
        module=importlib.util.module_from_spec(spec)
        sys.modules[name]=module
        spec.loader.exec_module(module)
    return sys.modules['dkt']


def percent(bits):
    return f"{Decimal(bits):.2f}"


def batching_statement(legs):
    """The sentence the batching numbers are reported with, filled from the data."""
    by={leg["profile"]:leg for leg in legs}
    for profile in ("q6","private"):
        leg=by[profile]
        assert leg["carrier"]=="finite" and leg["finite"]["floor"]>leg["paper"]["floor"]
    return ("For q6 and private, the charged batching floor is the finite interpolation certificate "
            f"({percent(by['q6']['finite']['raw_bits'])} and {percent(by['private']['finite']['raw_bits'])} raw bits); "
            f"the Remark 6.1 curve bound alone gives {percent(by['q6']['paper']['raw_bits'])} and "
            f"{percent(by['private']['paper']['raw_bits'])} raw bits; the code charges the better of the two, "
            "and both are checked in `Tacit/CurveCertificates.lean`.")


def run(source_dir):
    src=sources(source_dir)
    facts=production_facts(src)
    code,fragments=harness(src)
    rustc=tool('rustc')
    with tempfile.TemporaryDirectory(prefix='tacit-current-parameters-') as temp:
        source=Path(temp)/'accounting.rs'; binary=Path(temp)/'accounting'
        source.write_text(code)
        subprocess.run([rustc,'--edition=2021','-O','-C','overflow-checks=yes',str(source),'-o',str(binary)],check=True)
        output=subprocess.check_output([str(binary)],text=True,timeout=90)
    independent=independent_module()
    queries=[]; folds=[]; geometry=[]; accepted=[]; unique=[]; terms=[]; evidence=[]; mix=[]
    batch_lines={}; dkt_lines={}
    for line in output.splitlines():
        kind,label,*nums=line.split()
        if kind=='S':
            accepted.append([label,*map(int,nums)])
        elif kind=='R':
            raise AssertionError(('default schedule rejected',line))
        elif kind=='G':
            geometry.append([label,*map(int,nums)])
        elif kind=='Q':
            c,d,m,q,target=map(int,nums)
            bits=query_bits(c,d,m,q)
            assert bits >= target and query_bits(c,d,m,q-1)<target,(line,bits)
            queries.append([label,c,d,m,q,target])
        elif kind=='F':
            c,d,n,m,b=map(int,nums[:-1]); reported=Decimal(nums[-1])
            assert c*n%d==0
            k=c*n//d
            if m==0:
                error=Fraction((d-c)*n+8*d,2*d)
                assert exact_floor(error)==b and abs(display_bits(error)-reported)<Decimal('1e-10')
                unique.append([label,c,d,n,m,b])
                bits=display_bits(error)
            else:
                t,e=dkt_term(label,k,n,m)
                bits=Decimal(e['raw_bits'])
                # At these fixed inputs DKT is the source-selected bound.
                # If the BCHKS fallback becomes stronger this must be reviewed,
                # not silently certified by a different expression.
                assert t['floor']==b and abs(bits-reported)<Decimal('1e-10'),(line,e)
                terms.append(t); evidence.append(e)
                ind=independent.fold_dkt(k,n.bit_length()-1,0,m)
                assert abs(bits-Decimal(str(ind)))<Decimal('1e-10')
            folds.append(dict(label=label,c=c,d=d,domain=n,coefficients=k,radiusM=m,floor=b,raw_bits=str(bits),rust_raw_bits=nums[-1]))
        elif kind=='B':
            batch_lines[label]=nums
        elif kind=='D':
            dkt_lines[label]=nums
        elif kind=='M':
            k,n,m,b=map(int,nums[:-1]); reported=Decimal(nums[-1])
            t,e=dkt_term('mix/'+label,k,n,m)
            assert t['floor']==b and abs(Decimal(e['raw_bits'])-reported)<Decimal('1e-10'),(line,e)
            terms.append(t); evidence.append(e);mix.append(e)
        else:
            raise AssertionError(line)
    assert [a[0] for a in accepted]==["core","compress","q6","private","wrap"]
    assert len(queries)==16 and len(folds)==62
    legs=[]
    for profile in BATCH_PROFILES:
        label=f"{profile}/{LSH}"
        k,n,radius_m,stripes,rust_floor=map(int,batch_lines[label][:5])
        rust_bits=Decimal(batch_lines[label][5]); log_inv_rate=float(batch_lines[label][6]); first_fold=int(batch_lines[label][7])
        coefficients_f64,coefficients_int=float(dkt_lines[label][0]),int(dkt_lines[label][1])
        rust_curve_bound,rust_line_bound=float(dkt_lines[label][2]),float(dkt_lines[label][3])
        if profile!="private":
            assert log_inv_rate==int(log_inv_rate) and k==2**(LSH-first_fold) and n==2**(LSH-first_fold+int(log_inv_rate))
        # The source truncates the coefficient count it derives from the rate; it must be the K used here.
        assert coefficients_int==k,(label,coefficients_f64,k)
        model=batching_candidates(k,n,radius_m,stripes)
        # dkt_bounds at a line validates the radius, agreement and both ceilings.
        assert close(rust_line_bound,float(model["line_bound"])),(label,rust_line_bound,float(model["line_bound"]))
        # At a curve it validates the smaller of the Remark 6.1 and finite expressions.
        assert close(rust_curve_bound,float(model["dkt"])),(label,rust_curve_bound,float(model["dkt"]))
        # The Remark 6.1 challenge degree is a ceiling; the floating-point source must land on the same integer.
        t=model["code"]["m"]+0.5
        rho_minus=(coefficients_f64-1.0)/float(n)
        assert math.ceil(model["code"]["curve"]*t*t/(3.0*rho_minus))-1==model["paper"]["challenge"],label
        charged_bits=display_bits(model["charged"])
        assert abs(charged_bits-rust_bits)<Decimal('1e-10') and exact_floor(model["charged"])==rust_floor,(label,charged_bits,rust_bits)
        model["code"]["label"]=label
        candidates={}
        for name in ("paper","finite","plain"):
            value=model[name]
            if value is None:
                continue
            bound=value["bound"] if isinstance(value,dict) else value
            entry=dict(raw_bits=str(display_bits(bound)),floor=exact_floor(bound),
                       error_numerator=bound.numerator,error_denominator=bound.denominator)
            if isinstance(value,dict):
                entry.update(jet=value["jet"],challenge_degree=value["challenge"])
            candidates[name]=entry
        # The finite certificate is at multiplicity three; a radius whose theorem multiplicity is larger
        # does not admit it, so that leg states the Remark 6.1 and plain bounds.
        if model["code"]["m"]!=3:
            candidates.pop("finite",None)
        floors={name:entry["floor"] for name,entry in candidates.items()}
        charged_floor=max(floors.values())
        assert charged_floor==rust_floor,(label,floors,rust_floor)
        carriers=[name for name,floor in floors.items() if floor==charged_floor]
        assert len(carriers)==1 and carriers[0]!="paper",(label,floors)
        legs.append(dict(profile=profile,label=label,stripes=stripes,curve=model["code"]["curve"],code=model["code"],
                         first_fold=first_fold,log_inv_rate=log_inv_rate,
                         rust_raw_bits=batch_lines[label][5],rust_floor=rust_floor,
                         charged_floor=charged_floor,carrier=carriers[0],paper=candidates["paper"],
                         finite=candidates.get("finite"),plain=candidates.get("plain")))
    statement=batching_statement(legs)
    # Independent calculator's private fold geometry: K remains stage.coeff.
    _, independent_rows, independent_queries=independent.zk_dkt('private',LSH,[4]*4,[6,9,11,13],1)
    assert independent_queries==[q[4] for q in queries if q[0].startswith('private/')]
    independent_terms=[]; independent_evidence=[]
    bylabel={x['label']:x for x in folds}
    for row in geometry:
        label,width,seeds,main,aux,carried,domain_log=row
        k=seeds+main+aux
        for step in range(1,width.bit_length()):
            source=bylabel[f'{label}/{step}']
            t,e=dkt_term('calculator/'+source['label'],k,source['domain'],1)
            reported=dict(independent_rows)[f'fold s{label.rsplit("/",1)[1]}.{step}']
            assert abs(Decimal(e['raw_bits'])-Decimal(str(reported)))<Decimal('1e-10')
            independent_terms.append(t);independent_evidence.append(e)
    last=geometry[-1];k=last[2]+last[3]+last[4];n=2**last[6]
    t,e=dkt_term('calculator/mix/private/21',k,n,1)
    assert abs(Decimal(e['raw_bits'])-Decimal(str(dict(independent_rows)['final mix'])))<Decimal('1e-10')
    independent_terms.append(t); independent_evidence.append(e)
    minima={}
    for profile in PROFILES:
        fs=[x for x in folds if x['label'].startswith(profile+'/')]
        qs=[q for q in queries if q[0].startswith(profile+'/')]
        f=min(fs,key=lambda x:Decimal(x['raw_bits']))
        q=min(qs,key=lambda q:query_bits(q[1],q[2],q[3],q[4]))
        minima[profile]=dict(fold_label=f['label'],fold_bits=f['raw_bits'],query_label=q[0],query_bits=str(query_bits(q[1],q[2],q[3],q[4])))
    comparisons=[]
    for actual,desired in zip([x for x in evidence if x['label'].startswith('private/')],independent_evidence[:-1]):
        comparisons.append(dict(label=actual['label'],domain=actual['domain'],source_coefficients=actual['coefficients'],calculator_coefficients=desired['coefficients'],source_bits=actual['raw_bits'],calculator_bits=desired['raw_bits'],same_geometry=actual['coefficients']==desired['coefficients']))
    data=dict(source_commit=COMMIT,calculator_revision=CALCULATOR_REVISION,
              scope='accounting source at the locked commit, stacking height 21; release keys are not bound',
              production_height=facts,heights_tested=[LSH],profiles=PROFILES,accepted=accepted,
              queries=queries,folds=folds,unique_folds=unique,geometry=geometry,source_terms=terms,
              source_evidence=evidence,final_mix=mix,
              independent_terms=independent_terms,independent_evidence=independent_evidence,
              batching_statement=statement,batching=legs,
              private_geometry_comparison=comparisons,minima=minima)
    return data,code,fragments,rustc


def term_literal(t):
    return '⟨"'+t['label']+'",'+','.join(str(t[k]) for k in
       ['coefficients','domain','radiusM','m','agreement','jet','zDegree','curve','listCharge','floor'])+'⟩'


def source_fold_coefficients(coefficients,width_log,step):
    return coefficients*2**(width_log-step)


def lean_fixture(data):
    sample_private=[t for t in data['source_terms'] if t['label']=='private/21/1/1'][0]
    stage_row=[g for g in data['geometry'] if g[0]=='private/21/1'][0]
    stage_k=stage_row[2]+stage_row[3]+stage_row[4]
    width_log=stage_row[1].bit_length()-1
    assert source_fold_coefficients(stage_k,width_log,1)==sample_private['coefficients'] and stage_k!=sample_private['coefficients']
    mix_source=[t for t in data['source_terms'] if t['label'].startswith('mix/')]
    mix_calculator=data['independent_terms'][-1:]
    assert len(mix_source)==1 and len(mix_calculator)==1
    assert mix_source[0]['floor']==mix_calculator[0]['floor']
    mix_floor=mix_source[0]['floor']
    total=len(data['source_terms'])+len(data['independent_terms'])
    lines=["import Tacit.DKT26", "", "/-! Generated by `scripts/current_parameters.py` from the Ziren sources pinned in",
           "`source-lock.json`: exact arithmetic certificates for the fold, query and final-mix",
           "accounting of the core, compress, q6 and private schedules at stacking height 21, and for",
           "the independently supplied calculator. The stripe-batching legs are in `Tacit/CurveCertificates.lean`.",
           "Source equivalence is tested by `current_parameters.py`; it is not a verified Rust extraction.",
           "The two private K conventions stay separate. Release keys remain unbound. -/",
           "namespace Tacit.CurrentParameters", "open Tacit.DKT26", "",
           "set_option maxRecDepth 100000", "set_option maxHeartbeats 0",
           "set_option exponentiation.threshold 10000", "",
           f'def sourceCommit : String := "{COMMIT}"',
           f'def calculatorRevision : String := "{CALCULATOR_REVISION}"', ""]
    def table(name,rows):
        lines.append(f'def {name} : List Term := [')
        lines.extend('  '+term_literal(row)+(',' if i+1<len(rows) else ']') for i,row in enumerate(rows))
        lines.append('')
    for profile in PROFILES:
        table(profile+'Folds',[t for t in data['source_terms'] if t['label'].startswith(profile+'/')])
    table('sourceFinalMix',mix_source)
    table('calculatorPrivateFolds',data['independent_terms'][:-1])
    table('calculatorFinalMix',mix_calculator)
    lines += ['def sourceTerms : List Term := coreFolds ++ compressFolds ++ q6Folds ++',
              '  privateFolds ++ sourceFinalMix',
              'def calculatorTerms : List Term := calculatorPrivateFolds ++ calculatorFinalMix',
              'def allDktTerms : List Term := sourceTerms ++ calculatorTerms', '']
    for name,typ,rows in [('queries','SecurityBudget.QueryTerm',data['queries']),
                          ('uniqueFolds','SecurityBudget.FoldTerm',data['unique_folds'])]:
        lines.append(f'def {name} : List {typ} := [')
        lines += ['  ⟨"'+r[0]+'",'+','.join(map(str,r[1:]))+'⟩'+(',' if i+1<len(rows) else ']') for i,r in enumerate(rows)]
        lines.append('')
    lines += [
      '/-- Every line parameter ceiling, agreement, and denominator side condition. -/',
      'theorem all_geometry_valid : allDktTerms.all (fun t => decide (Geometry t)) = true := by decide', '',
      f'/-- Exact floors for {total} declared expressions. -/',
      'theorem all_floors_exact : allDktTerms.all (fun t =>',
      '    certificate t t.floor && !(certificate t (t.floor+1))) = true := by decide', '',
      '/-- Radius m0=1 survives; charging the theorem itself at m=1 does not. -/',
      'theorem radius_one_exists : sourceTerms.any (fun t => decide (t.radiusM = 1 ∧ t.m = 3)) = true := by decide', '',
      '/-- Charging any term at theorem multiplicity 1 fails, independently of the bit count. -/',
      'theorem multiplicity_one_mutations_rejected : allDktTerms.all (fun t =>',
      '    !(certificate { t with m := 1 } 0)) = true := by decide', '',
      '/-- All declared fold and mix expressions clear 112 arithmetically. -/',
      'theorem declared_expression_floor_112 : allDktTerms.all (fun t => certificate t 112) = true := by decide', '',
      '/-- Unique decoding uses its own expression, with no Johnson multiplicity. -/',
      'theorem unique_folds_exact : uniqueFolds.all (fun t =>',
      '    SecurityBudget.foldCertificate t t.floor &&',
      '    !(SecurityBudget.foldCertificate t (t.floor+1))) = true := by decide', '',
      'theorem unique_folds_raw_floor : uniqueFolds.all (fun t =>',
      '    SecurityBudget.foldCertificate t 112) = true := by decide', '',
      f'/-- All {len(data["queries"])} raw query targets and minimal counts, with radius m0 separate from theorem m. -/',
      'theorem query_counts_minimal : queries.all (fun t =>',
      '    SecurityBudget.queryCertificate t t.target &&',
      '    !(SecurityBudget.queryCertificate { t with queries := t.queries-1 } t.target)) = true := by decide', '',
      'theorem query_floor_112 : queries.all (fun t => SecurityBudget.queryCertificate t 112) = true := by decide', '',
      '/-- Reusable member-level arithmetic statement; crypto hypotheses remain external. -/',
      'theorem member_floor (t : Term) (h : t ∈ allDktTerms) :',
      '    certificate t 112 = true := List.all_eq_true.mp declared_expression_floor_112 t h', '',
      '/-- A current certificate entails theorem-side admissibility for that member. -/',
      'theorem member_multiplicity (t : Term) (h : t ∈ allDktTerms) : 3 ≤ t.m :=',
      '  valid_multiplicity t (certificate_requires_geometry t 112 (member_floor t h))', '',
      '/-- Source and calculator differ at private stage 1, binary fold 1. -/',
      'theorem private_coefficient_conventions_differ :',
      f'    sourceFoldCoefficients {stage_k} {width_log} 1 = {sample_private["coefficients"]} ∧',
      f'    foldDomain (2^{stage_row[6]}) {width_log} 1 = 2^{sample_private["domain"].bit_length()-1} ∧',
      f'    sourceFoldCoefficients {stage_k} {width_log} 1 ≠ {stage_k} := by decide', '',
      '/-- Final mix subtracts one before the DKT routine subtracts one again in the source. -/',
      'theorem final_mix_conventions_differ :',
      f'    sourceFinalMix.map Term.coefficients = [{mix_source[0]["coefficients"]}] ∧',
      f'    calculatorFinalMix.map Term.coefficients = [{mix_calculator[0]["coefficients"]}] ∧',
      f'    sourceFinalMix.map degree = [{mix_source[0]["coefficients"]-1}] ∧ calculatorFinalMix.map degree = [{mix_calculator[0]["coefficients"]-1}] := by decide', '',
      '/-- Both final-mix conventions have the same conservative integer floor. -/',
      f'theorem both_final_mix_floors_{mix_floor} :',
      '    (sourceFinalMix ++ calculatorFinalMix).all (fun t =>',
      f'      certificate t {mix_floor} && !certificate t {mix_floor+1}) = true := by decide', ''
    ]
    for name in ['coreFolds','compressFolds','q6Folds','privateFolds','calculatorPrivateFolds']:
        rows=data['independent_terms'][:-1] if name=='calculatorPrivateFolds' else [t for t in data['source_terms'] if t['label'].startswith(name[:-5]+'/')]
        minimum=min(t['floor'] for t in rows)
        lines += [f'/-- Exact minimum floor over {name}; displayed decimals are not premises. -/',
                  f'theorem {name}_minimum : {name}.all (fun t => certificate t {minimum}) = true ∧',
                  f'    {name}.any (fun t => decide (t.floor = {minimum})) = true := by decide', '']
    lines += [
      f'/-- The {total} expressions satisfy the direct line gate as well as the raw floor. -/',
      'theorem line_floor_112 : allDktTerms.all (fun t => lineCertificate t 112) = true := by decide', '',
      'end Tacit.CurrentParameters','']
    return '\n'.join(lines)


def curve_block(data):
    """The generated block of Tacit/CurveCertificates.lean."""
    legs=data['batching']
    statement=data['batching_statement']
    by={leg['profile']:leg for leg in legs}
    assert by['core']['carrier']=='plain' and all(by[p]['carrier']=='finite' for p in ('compress','wrap','q6','private'))
    def witness(entry):
        return '⟨'+f"{entry['jet']}, {entry['challenge_degree']}, {entry['floor']}"+'⟩'
    def carrier_text(leg):
        return 'plain unique-decoding curve bound' if leg['carrier']=='plain' else 'finite interpolation certificate'
    lines=['/-! ### The batching legs of the five profiles at stacking height 21','',
           'Raw bits are the displayed value of the exact bound; the premises of every theorem below are the',
           'integer comparisons. Each row lists the charged candidate and the Remark 6.1 curve bound side by side.','',
           '| leg | stripes | K | n | charged candidate | charged raw bits | Remark 6.1 curve bound, raw bits |',
           '| --- | --- | --- | --- | --- | --- | --- |']
    for leg in legs:
        carried=leg[leg['carrier']]
        lines.append(f"| {leg['profile']} | {leg['stripes']} | {leg['code']['coefficients']} | {leg['code']['domain']} | "
                     f"{carrier_text(leg)} | {percent(carried['raw_bits'])} | {percent(leg['paper']['raw_bits'])} |")
    lines += ['-/','']
    for leg in legs:
        c=leg['code']
        lines.append(f'def {leg["profile"]}Code : Code :=')
        lines.append(f'  ⟨"{c["label"]}", {c["coefficients"]}, {c["domain"]}, {c["radiusM"]}, {c["m"]}, {c["agreement"]}, {c["curve"]}⟩')
    lines += ['','/-- The legs in the order core, compress, wrap, q6, private: code, finite interpolation witness,',
              'plain bound floor, Remark 6.1 witness (jet degree, challenge degree, floor). -/',
              'def batchLegs : List BatchLeg := [']
    for i,leg in enumerate(legs):
        finite='none' if leg['finite'] is None else 'some '+witness(leg['finite'])
        plain='none' if leg['plain'] is None else f"some {leg['plain']['floor']}"
        lines.append(f"  ⟨{leg['profile']}Code, {finite}, {plain}, {witness(leg['paper'])}⟩"+(',' if i+1<len(legs) else ']'))
    lines.append('')
    carriers_text=(f"core = the plain unique-decoding curve bound ({percent(by['core']['plain']['raw_bits'])} raw bits); "
                   "compress, wrap, q6, private = the finite interpolation certificate ("
                   +', '.join(percent(by[p]['finite']['raw_bits']) for p in ('compress','wrap','q6','private'))+" raw bits)")
    domains=[]
    coefficients=[]
    for leg in legs:
        c=leg['code']
        if leg['profile']=='private':
            domains.append('2^'+str(c['domain'].bit_length()-1))
            coefficients.append(str(c['coefficients']))
        else:
            domains.append(f"2^({LSH}-{leg['first_fold']}+{int(leg['log_inv_rate'])})")
            coefficients.append(f"2^({LSH}-{leg['first_fold']})")
    lines += [
      '/-- Each row code satisfies its radius, agreement and theorem-multiplicity conditions. -/',
      'theorem batch_codes_valid :',
      '    batchLegs.all (fun l => decide (CodeGeometry l.code)) = true := by decide','',
      '/-- Every candidate passes at its floor and fails one bit above it. -/',
      'theorem batch_candidates_exact : batchLegs.all BatchLeg.exact = true := by decide','',
      '/-- The charged floor of each leg is the largest floor among its candidates. -/',
      'theorem batch_charged_floors :',
      f'    batchLegs.map BatchLeg.charged = [{", ".join(str(leg["charged_floor"]) for leg in legs)}] := by decide','',
      f'/-- The certificate that carries each leg: {carriers_text}. -/',
      'theorem batch_certificates :',
      '    batchLegs.map BatchLeg.carrier =',
      '      ['+', '.join('"'+leg['carrier']+'"' for leg in legs)+'] := by decide','',
      f'/-- {statement} -/',
      'theorem paper_floors :',
      '    batchLegs.map (fun l => l.paper.floor) = ['+', '.join(str(leg['paper']['floor']) for leg in legs)+'] ∧',
      '    batchLegs.all (fun l => decide (l.paper.floor < l.charged)) = true := by decide','',
      '/-- The curve degree is the stripe cap less one: `CORE_MAX_STRIPES`, `COMPRESS_MAX_STRIPES`,',
      '`WRAP_MAX_STRIPES`, `COMPACT_MAX_STRIPES` and `ZK_MAX_STRIPES` of the locked sources. -/',
      'theorem batch_curve_degrees : batchLegs.map (fun l => l.code.curve) =',
      '    ['+', '.join(f"curveDegree {leg['stripes']}" for leg in legs)+'] := by decide','',
      '/-- Row-code domains `2^(lsh - first fold + rate)`; interleaving width is not a further factor. -/',
      'theorem batch_row_domains : batchLegs.map (fun l => l.code.domain) =',
      '    ['+', '.join(domains)+'] := by decide','',
      "/-- Row-code coefficient counts; the private one is the first zk stage's seeds, main and auxiliary rows. -/",
      'theorem batch_row_coefficients : batchLegs.map (fun l => l.code.coefficients) =',
      '    ['+', '.join(coefficients)+'] := by decide','']
    return '\n'.join(lines)


def splice(text,block_text):
    begin,end=CURVE_MARKERS
    head,rest=text.split(begin)
    _,tail=rest.split(end)
    return head+begin+block_text+end+tail


def outputs_for(data,code,fragments):
    certificates=ROOT/'Tacit/CurveCertificates.lean'
    return {ROOT/'validation/current-parameters.json':json.dumps(data,indent=2)+'\n',
            ROOT/'validation/current-parameters-harness.rs':code,
            ROOT/'validation/current-parameters-fragments.json':json.dumps(fragments,indent=2)+'\n',
            ROOT/'Tacit/CurrentParameters.lean':lean_fixture(data),
            certificates:splice(certificates.read_text(),curve_block(data))}


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir',type=Path,help='a Ziren checkout (or snapshot) laid out like the repository')
    parser.add_argument('--write',action='store_true')
    args=parser.parse_args()
    data,code,fragments,rustc=run(args.source_dir)
    for path,content in outputs_for(data,code,fragments).items():
        if args.write:path.write_text(content)
        elif path.read_text()!=content:raise AssertionError(f'reviewed current accounting output differs: {path}')
    print(json.dumps(dict(compiler=subprocess.check_output([rustc,'--version'],text=True).strip(),source_commit=COMMIT,
                         source_fragments=len(fragments),harness_sha256=hashlib.sha256(code.encode()).hexdigest(),
                         source_expression_certificates=len(data['source_terms']),unique_folds=len(data['unique_folds']),
                         query_minima=len(data['queries']),calculator_expression_certificates=len(data['independent_terms']),
                         batching=[dict(leg=leg['profile'],stripes=leg['stripes'],charged_floor=leg['charged_floor'],
                                        carrier=leg['carrier'],
                                        charged_raw_bits=leg[leg['carrier']]['raw_bits'][:8],
                                        remark_6_1_raw_bits=leg['paper']['raw_bits'][:8]) for leg in data['batching']],
                         batching_statement=data['batching_statement'],
                         minima=data['minima']),indent=2))
