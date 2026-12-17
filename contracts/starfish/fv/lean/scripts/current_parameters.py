#!/usr/bin/env python3
"""Current 6a9a8f2 DKT26 accounting: exact arithmetic and extracted Rust bodies.

This checks source-locked lsh=21 default resolver output. It is not a verified
extraction of Rust or an end-to-end PCS soundness theorem. Accounting-source
identity is distinct from deployment/release key identity. Historical Round 2
certificates stay in their original, separately pinned files.
"""
from __future__ import annotations
import argparse
import concurrent.futures
from decimal import Decimal, localcontext
from fractions import Fraction
import hashlib
import json
from math import isqrt
from pathlib import Path
import re
import subprocess
import tempfile
import urllib.request
from differential import block, tool
from security_census import query_bits, floor
ROOT=Path(__file__).resolve().parents[1]
PREFIX="crates/pcs/src/"
COMMIT="6a9a8f27af5573394a4ee6965e16056d7e473a7d"
FILES=["whir/config.rs","whir/jagged.rs","whir/compact_params.rs","whir/zk.rs","zk_budget.rs","zk_mask.rs","params.rs"]
P=2130706433
FIELD=P**5


def sources(source_dir):
    lock=json.loads((ROOT/"validation/current-parameters-source-lock.json").read_text())
    assert lock["commit"] == COMMIT
    expected={i["path"]:i["sha256"] for i in lock["sources"]}
    def read(name):
        path=PREFIX+name
        if source_dir:
            data=(source_dir/path).read_bytes()
        else:
            data=urllib.request.urlopen(f"https://raw.githubusercontent.com/z0r0z/Ziren/{COMMIT}/{path}",timeout=45).read()
        assert hashlib.sha256(data).hexdigest()==expected[path],path
        return name,data.decode()
    with concurrent.futures.ThreadPoolExecutor(max_workers=7) as pool:
        return dict(pool.map(read,FILES))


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
        "fold_grinding_bits_for_target", "fold_soundness_bits_sizing", "dkt_psi", "dkt_bounds", "theorem_m", "curve_theorem_m", "grind_credit_bits", "batching_soundness_bits", "batching_credit_bits", "compress_whir_config", "size_tuned_whir_config",
        "size_tuned_whir_config_for_target"])
    jagged += "\n#[derive(Clone, Copy, Debug)]\n"+take("whir/jagged.rs","pub struct SizeTunedParams {")
    jagged += "\nimpl SizeTunedParams {\n"+functions("whir/jagged.rs",["queried_rates","compress"])+"\n}"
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
 for profile in ["core","compress","q6","private"] {
  for lsh in [21usize] {
   let attempt=std::panic::catch_unwind(|| {
    let cfg=match profile {
     "core"=>whir::jagged::core_whir_config(lsh),
     "compress"=>whir::jagged::compress_whir_config(lsh),
     "q6"=>whir::compact_params::compact_whir_config(lsh),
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
      output+=&format!("F {profile}/{lsh}/{i}/{step} {c} {d} {} {m} {} {bits:.15}\n",1usize<<log_len,bits.floor() as usize);
     }
     if let Some(st)=&stages {
      let st=&st[i];
      output+=&format!("G {profile}/{lsh}/{i} {} {} {} {} {} {}\n",st.width,st.seeds,st.main,st.aux,st.carried,st.domain_log);
     }
     rem-=rp.folding_factor;
    }
    let (bc,bd,bm,bs,bits)=if let Some(st)=&stages {
      let first=st[0];
      (first.coefficients(),1usize<<first.domain_log,1,whir::zk::ZK_MAX_STRIPES,
       whir::zk::zk_batching_bits(&cfg,lsh,1,whir::zk::ZK_MAX_STRIPES))
    } else {
      let rate=cfg.starting_log_inv_rate;
      let log_n=lsh-cfg.round_parameters[0].folding_factor+rate;
      let stripes=match profile {"core"=>whir::jagged::CORE_MAX_STRIPES,"compress"=>whir::jagged::COMPRESS_MAX_STRIPES,_=>whir::compact_params::COMPACT_MAX_STRIPES};
      let m=if profile=="core" {0} else {1};
      (1usize<<(log_n-rate),1usize<<log_n,m,stripes,whir::jagged::batching_soundness_bits(rate as f64,log_n,m,stripes))
    };
    output+=&format!("B {profile}/{lsh} {bc} {bd} {bm} {bs} {} {bits:.15}\n",bits.floor() as usize);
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



def curve_term(base):
    """Finite ordinary interpolation certificate, not an unproved scaled H guess.

    Lemma 3.11: costs curve*j on columns, curve*b on local conditions.
    Support i+D*j<m*A, j<=B_jet; challenge coefficient degree <=H-curve*j.
    A strict variable surplus is sufficient even if equations are dependent.
    """
    k,n,m,a,b,ell=(base[x] for x in ['coefficients','domain','m','agreement','jet','curve'])
    d=k-1; cutoff=m*a
    assert d*b < cutoff and base['listCharge']==0
    def counts(h):
        variables=sum((cutoff-d*j)*max(h+1-ell*j,0) for j in range(b+1))
        constraints=n*sum((m-v)*max(h+1-ell*v,0) for v in range(m))
        return variables,constraints
    lo,hi=0,1
    while counts(hi)[0]<=counts(hi)[1]:hi*=2
    while lo<hi:
        mid=(lo+hi)//2
        if counts(mid)[0]>counts(mid)[1]:hi=mid
        else:lo=mid+1
    h=lo;variables,constraints=counts(h)
    assert variables>constraints
    psi=1+(2*d-1)*(2*b-1)+2*max(b-2*d-1,0)
    den=a-d
    num=((2*b-1)*h+ell*(n-k)*b)*den+(n-k+1)*(ell*b+h*psi)
    error=Fraction(num,den)
    source_variables,source_constraints=counts(base['zDegree'])
    return dict(base=base,challengeDegree=h,floor=exact_floor(error)),dict(
        label=base['label'],coefficients=k,domain=n,curve=ell,base_z_degree=base['zDegree'],
        challenge_degree=h,specialization_cutoff=cutoff,variables=variables,constraints=constraints,
        source_variables=source_variables,source_constraints=source_constraints,
        source_H_passes_finite_interpolation=source_variables>source_constraints,
        error_numerator=error.numerator,error_denominator=error.denominator,
        raw_bits=str(display_bits(error)),floor=exact_floor(error))

def independent_module():
    """Load exact user-supplied calculator files after checking their digest."""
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


def run(source_dir):
    code,fragments=harness(sources(source_dir))
    rustc=tool('rustc')
    with tempfile.TemporaryDirectory(prefix='tacit-current-parameters-') as temp:
        src=Path(temp)/'resolver.rs'; binary=Path(temp)/'resolver'
        src.write_text(code)
        subprocess.run([rustc,'--edition=2021','-O','-C','overflow-checks=yes',str(src),'-o',str(binary)],check=True)
        output=subprocess.check_output([str(binary)],text=True,timeout=45)
    independent=independent_module()
    queries=[]; folds=[]; geometry=[]; accepted=[]; unique=[]; terms=[]; evidence=[]; batches=[]; mix=[]
    for line in output.splitlines():
        kind,label,*nums=line.split()
        if kind=='S':
            accepted.append([label,*map(int,nums)])
        elif kind=='R':
            raise AssertionError(('default resolver rejected',line))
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
            k,n,m,stripes,b=map(int,nums[:-1]);reported=Decimal(nums[-1])
            t,e=dkt_term('batch/'+label,k,n,m,max(stripes-1,1),0)
            assert t['floor']==b and abs(Decimal(e['raw_bits'])-reported)<Decimal('1e-10'),(line,e)
            terms.append(t); evidence.append(e)
            batches.append(dict(e,stripes=stripes,rust_raw_bits=nums[-1]))
        elif kind=='M':
            k,n,m,b=map(int,nums[:-1]); reported=Decimal(nums[-1])
            t,e=dkt_term('mix/'+label,k,n,m)
            assert t['floor']==b and abs(Decimal(e['raw_bits'])-reported)<Decimal('1e-10'),(line,e)
            terms.append(t); evidence.append(e);mix.append(e)
        else:
            raise AssertionError(line)
    assert len(accepted)==4 and len(queries)==16 and len(folds)==62
    # Independent calculator's private fold geometry: K remains stage.coeff.
    _, independent_rows, independent_queries=independent.zk_dkt('private',21,[4]*4,[6,9,11,13],1)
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
    # Show actual smaller stripe counts without confusing them with assumed sizing caps.
    stripe_sensitivity=[]
    for batch in batches:
        for stripes in sorted(set([6,24,32,64,batch['stripes']])):
            _,e=dkt_term(batch['label']+f'/stripes/{stripes}',batch['coefficients'],batch['domain'],batch['radiusM'],max(stripes-1,1),0)
            stripe_sensitivity.append(dict(profile=batch['label'].split('/')[1],stripes=stripes,raw_bits=e['raw_bits']))
    minima={}
    for profile in ['core','compress','q6','private']:
        fs=[x for x in folds if x['label'].startswith(profile+'/')]
        qs=[q for q in queries if q[0].startswith(profile+'/')]
        f=min(fs,key=lambda x:Decimal(x['raw_bits']))
        q=min(qs,key=lambda q:query_bits(q[1],q[2],q[3],q[4]))
        minima[profile]=dict(fold_label=f['label'],fold_bits=f['raw_bits'],query_label=q[0],query_bits=str(query_bits(q[1],q[2],q[3],q[4])))
    comparisons=[]
    for actual,desired in zip([x for x in evidence if x['label'].startswith('private/')],independent_evidence[:-1]):
        comparisons.append(dict(label=actual['label'],domain=actual['domain'],source_coefficients=actual['coefficients'],calculator_coefficients=desired['coefficients'],source_bits=actual['raw_bits'],calculator_bits=desired['raw_bits'],same_geometry=actual['coefficients']==desired['coefficients']))
    curve_terms=[]; curve_evidence=[]
    for base in [t for t in terms if t['label'].startswith('batch/')]:
        t,e=curve_term(base);curve_terms.append(t);curve_evidence.append(e)
    data=dict(source_commit=COMMIT,accounting_introduced='16fd2fe734f8d172569ebe6baaa8df52258b671a',
              status='confirmed accounting source; deployment keys and source-geometry alignment not certified',
              heights_tested=[21],profiles=['core','compress','q6','private'],accepted=accepted,
              queries=queries,folds=folds,unique_folds=unique,geometry=geometry,source_terms=terms,
              source_evidence=evidence,batching=batches,final_mix=mix,
              independent_terms=independent_terms,independent_evidence=independent_evidence,
              curve_terms=curve_terms,curve_evidence=curve_evidence,
              private_geometry_comparison=comparisons,stripe_sensitivity=stripe_sensitivity,minima=minima)
    return data,code,fragments,rustc


def lean_fixture(data):
    lines=["import Tacit.DKT26", "", "/-! Generated exact arithmetic certificates for the source-confirmed 6a9a8f2",
           "accounting and the independently supplied calculator. Source equivalence is",
           "tested by current_parameters.py; it is not a verified Rust extraction.",
           "The two private K conventions stay separate. Release keys remain unbound. -/",
           "namespace Tacit.CurrentParameters", "open Tacit.DKT26", "",
           "set_option maxRecDepth 100000", "set_option maxHeartbeats 0",
           "set_option exponentiation.threshold 10000", "",
           f'def sourceCommit : String := "{COMMIT}"',
           'def calculatorRevision : String := "b73a6c0c3d83cc3514f36de4a3c3536454eb64cf"', ""]
    def term_literal(t):
        return '⟨"'+t['label']+'",'+','.join(str(t[k]) for k in
           ['coefficients','domain','radiusM','m','agreement','jet','zDegree','curve','listCharge','floor'])+'⟩'
    def table(name,rows):
        lines.append(f'def {name} : List Term := [')
        lines.extend('  '+term_literal(row)+(',' if i+1<len(rows) else ']') for i,row in enumerate(rows))
        lines.append('')
    for profile in ['core','compress','q6','private']:
        table(profile+'Folds',[t for t in data['source_terms'] if t['label'].startswith(profile+'/')])
    table('batchingTerms',[t for t in data['source_terms'] if t['label'].startswith('batch/')])
    table('sourceFinalMix',[t for t in data['source_terms'] if t['label'].startswith('mix/')])
    table('calculatorPrivateFolds',data['independent_terms'][:-1])
    table('calculatorFinalMix',data['independent_terms'][-1:])
    lines += ['def curveTerms : List CurveTerm := [']
    lines += ['  ⟨'+term_literal(t['base'])+','+str(t['challengeDegree'])+','+str(t['floor'])+'⟩'+(',' if i+1<len(data['curve_terms']) else ']') for i,t in enumerate(data['curve_terms'])]
    lines.append('')
    lines += ['def sourceTerms : List Term := coreFolds ++ compressFolds ++ q6Folds ++',
              '  privateFolds ++ batchingTerms ++ sourceFinalMix',
              'def calculatorTerms : List Term := calculatorPrivateFolds ++ calculatorFinalMix',
              'def allDktTerms : List Term := sourceTerms ++ calculatorTerms',
              'def lineTerms : List Term := coreFolds ++ compressFolds ++ q6Folds ++ privateFolds ++',
              '  sourceFinalMix ++ calculatorTerms',
              'def sourceCurveTerms : List CurveTerm := batchingTerms.map (fun t => ⟨t,t.zDegree,t.floor⟩)', '']
    for name,typ,rows in [('queries','SecurityBudget.QueryTerm',data['queries']),
                          ('uniqueFolds','SecurityBudget.FoldTerm',data['unique_folds'])]:
        lines.append(f'def {name} : List {typ} := [')
        lines += ['  ⟨"'+r[0]+'",'+','.join(map(str,r[1:]))+'⟩'+(',' if i+1<len(rows) else ']') for i,r in enumerate(rows)]
        lines.append('')
    lines += [
      '/-- Every base line parameter ceiling, agreement, and denominator side condition. -/',
      'theorem all_geometry_valid : allDktTerms.all (fun t => decide (Geometry t)) = true := by decide', '',
      '/-- Exact floors for 81 declared expressions; curve interpolation is checked separately. -/',
      'theorem all_floors_exact : allDktTerms.all (fun t =>',
      '    certificate t t.floor && !(certificate t (t.floor+1))) = true := by decide', '',
      '/-- Radius m0=1 survives; charging the theorem itself at m=1 does not. -/',
      'theorem radius_one_exists : sourceTerms.any (fun t => decide (t.radiusM = 1 ∧ t.m = 3)) = true := by decide', '',
      '/-- Regression gate: all old theorem-m=1 mutations fail, independently of bit count. -/',
      'theorem old_multiplicity_mutations_rejected : allDktTerms.all (fun t =>',
      '    !(certificate { t with m := 1 } 0)) = true := by decide', '',
      '/-- All declared expressions clear 112 arithmetically; this does not justify curve H. -/',
      'theorem declared_expression_floor_112 : allDktTerms.all (fun t => certificate t 112) = true := by decide', '',
      '/-- Unique decoding uses its own expression, with no Johnson multiplicity. -/',
      'theorem unique_folds_exact : uniqueFolds.all (fun t =>',
      '    SecurityBudget.foldCertificate t t.floor &&',
      '    !(SecurityBudget.foldCertificate t (t.floor+1))) = true := by decide', '',
      'theorem unique_folds_raw_floor : uniqueFolds.all (fun t =>',
      '    SecurityBudget.foldCertificate t 112) = true := by decide', '',
      '/-- All 16 raw query targets and minimal counts, with radius m0 separate from theorem m. -/',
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
      '/-- Assumed batching sizing caps are 544, 64, 544, 544 stripes; native enforcement is separate. -/',
      'theorem batching_curve_degrees : batchingTerms.map Term.curve =',
      '    [curveDegree 544, curveDegree 64, curveDegree 544, curveDegree 544] := by decide', '',
      '/-- Interleaving is not an additional factor in the bound; these are row domains. -/',
      'theorem batching_row_domains : batchingTerms.map Term.domain =',
      '    [2^(21-3+1), 2^(21-2+5), 2^(21-3+6), 2^23] := by decide', '',
      'theorem batching_has_zero_list_charge : batchingTerms.all (fun t => decide (t.listCharge = 0)) = true := by decide', '',
      '/-- Source and calculator differ at private stage 1, binary fold 1. -/',
      'theorem private_coefficient_conventions_differ :',
      '    sourceFoldCoefficients 8292 4 1 = 66336 ∧',
      '    foldDomain (2^22) 4 1 = 2^25 ∧',
      '    sourceFoldCoefficients 8292 4 1 ≠ 8292 := by decide', '',
      '/-- Final mix subtracts one before the DKT routine subtracts one again in the source. -/',
      'theorem final_mix_conventions_differ :',
      '    sourceFinalMix.map Term.coefficients = [58] ∧',
      '    calculatorFinalMix.map Term.coefficients = [59] ∧',
      '    sourceFinalMix.map degree = [57] ∧ calculatorFinalMix.map degree = [58] := by decide', '',
      '/-- Both final-mix conventions have the same conservative integer floor. -/',
      'theorem both_final_mix_floors_119 :',
      '    (sourceFinalMix ++ calculatorFinalMix).all (fun t =>',
      '      certificate t 119 && !(certificate t 120)) = true := by decide', ''
    ]
    for name,minimum in [('coreFolds',124),('compressFolds',113),('q6Folds',117),('privateFolds',115),('calculatorPrivateFolds',112),('batchingTerms',116)]:
        lines += [f'/-- Exact minimum floor over {name}; displayed decimals are not premises. -/',
                  f'theorem {name}_minimum : {name}.all (fun t => certificate t {minimum}) = true ∧',
                  f'    {name}.any (fun t => decide (t.floor = {minimum})) = true := by decide', '']
    lines += [
      '/-- The 77 line expressions satisfy the direct line gate as well as the raw floor. -/',
      'theorem line_floor_112 : lineTerms.all (fun t => lineCertificate t 112) = true := by decide', '',
      '/-- Explicit finite interpolation witnesses for the four assumed stripe sizing caps. -/',
      'theorem curve_interpolation_surplus : curveTerms.all (fun t => decide (CurveGeometry t)) = true := by decide', '',
      '/-- Both sides of the conservative curve floors; H is independently justified. -/',
      'theorem curve_floors_exact : curveTerms.all (fun t =>',
      '    curveCertificate t t.floor && !(curveCertificate t (t.floor+1))) = true := by decide', '',
      '/-- Sufficient curve arithmetic clears 112 at every assumed stripe sizing cap. -/',
      'theorem curve_floor_112 : curveTerms.all (fun t => curveCertificate t 112) = true := by decide', '',
      '/-- The current source H fails THIS sufficient interpolation test. This does',
      'not prove that no different construction can achieve a smaller H. -/',
      'theorem source_curve_H_has_no_surplus : sourceCurveTerms.all (fun t =>',
      '    decide (interpolationVariables t ≤ interpolationConstraints t)) = true := by decide', '',
      '/-- Consequently source arithmetic alone cannot pass the stronger curve gate. -/',
      'theorem source_curve_H_rejected_by_interpolation_gate : sourceCurveTerms.all (fun t =>',
      '    !(curveCertificate t 0)) = true := by decide', '',
      '/-- These explicit H values are certified; no line-to-curve guess is a premise. -/',
      'theorem curve_challenge_degrees : curveTerms.map CurveTerm.challengeDegree =',
      '    [11504,1102,14156,14092] := by decide', '',
      '/-- Their conservative integer floors differ from source-reported batching floors. -/',
      'theorem curve_floor_values : curveTerms.map CurveTerm.floor = [116,117,113,114] := by decide', '',
      'end Tacit.CurrentParameters','']
    return '\n'.join(lines)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source-dir',type=Path)
    parser.add_argument('--write',action='store_true')
    args=parser.parse_args()
    data,code,fragments,rustc=run(args.source_dir)
    outputs={ROOT/'validation/current-parameters.json':json.dumps(data,indent=2)+'\n',
             ROOT/'validation/current-parameters-harness.rs':code,
             ROOT/'validation/current-parameters-fragments.json':json.dumps(fragments,indent=2)+'\n',
             ROOT/'Tacit/CurrentParameters.lean':lean_fixture(data)}
    for path,content in outputs.items():
        if args.write:path.write_text(content)
        elif path.read_text()!=content:raise AssertionError(f'reviewed current accounting output differs: {path}')
    print(json.dumps(dict(compiler=subprocess.check_output([rustc,'--version'],text=True).strip(),source_commit=COMMIT,
                         source_fragments=len(fragments),harness_sha256=hashlib.sha256(code.encode()).hexdigest(),
                         source_expression_certificates=len(data['source_terms']),unique_folds=len(data['unique_folds']),
                         query_minima=len(data['queries']),calculator_expression_certificates=len(data['independent_terms']),
                         finite_curve_certificates=len(data['curve_terms']),
                         minima=data['minima']),indent=2))
