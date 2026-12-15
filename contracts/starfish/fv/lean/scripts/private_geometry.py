#!/usr/bin/env python3
"""Round-four private message geometry and exact query-margin evidence.

This runs source-locked ZkStage construction and the actual adjacent-fold
helper in a small adapter, and checks independent integer/rational arithmetic.
It is not a complete Rust extraction, an IEEE/libm proof or a PCS probability
proof. Ordinary runs compare every output with reviewed fixtures; --write is
reserved for deliberate regeneration after source review.
"""
from __future__ import annotations
import argparse
from concurrent.futures import ThreadPoolExecutor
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

ROOT=Path(__file__).resolve().parents[1]
COMMIT='6a9a8f27af5573394a4ee6965e16056d7e473a7d'
PREFIX='crates/pcs/src/'
P=2130706433
FIELD=P**5


def ceil_sqrt_fraction(a,b):
    k=isqrt(a//b)
    return k if k*k*b==a else k+1


def dkt(K,n):
    D=K-1;m=3;radius=1
    A=ceil_sqrt_fraction(9*D*n,4)
    B=ceil_sqrt_fraction(49*n,4*D)-1
    H=(49*n+12*D-1)//(12*D)-1
    psi=1+(2*D-1)*(2*B-1)+2*max(B-2*D-1,0)
    E=Fraction((2*B-1)*H+(n-D-1)*B)+Fraction(n-D,A-D)*(B+H*psi)
    L=min(B,n*(A-D)//(A*A-n*D))
    error=E+3*L
    with localcontext() as ctx:
        ctx.prec=100
        bits=(Decimal(FIELD)*Decimal(error.denominator)/Decimal(error.numerator)).ln()/Decimal(2).ln()
    return dict(K=K,n=n,D=D,radius=radius,m=m,A=A,B=B,H=H,list_bound=L,
        error_numerator=error.numerator,error_denominator=error.denominator,raw_bits=str(bits))


def exact_query(K,n,q):
    K=Fraction(K);a=9*K.numerator;b=4*K.denominator*n
    floor=0
    while a**q * 2**(2*(floor+1)) <= b**q:floor+=1
    with localcontext() as ctx:
        ctx.prec=100
        rate=Decimal(K.numerator)/Decimal(K.denominator*n)
        bits=-Decimal(q)*(rate.sqrt()*Decimal('1.5')).ln()/Decimal(2).ln()
    return dict(K_numerator=K.numerator,K_denominator=K.denominator,n=n,queries=q,
        raw_bits=str(bits),integer_floor=floor,at_least_112=a**q*2**224<=b**q,
        squared_probability_numerator=str(a**q),squared_probability_denominator=str(b**q))


def read_sources(directory):
    lock=json.loads((ROOT/'validation/current-parameters-source-lock.json').read_text())
    assert lock['commit']==COMMIT
    expected={x['path']:x['sha256'] for x in lock['sources']}
    supplement=json.loads((ROOT/'validation/round4-private-source-lock.json').read_text())
    assert supplement['source_commit']==COMMIT
    for item in supplement['sources']:
        if item['repository']=='z0r0z/Ziren':
            assert item['commit']==COMMIT
            assert item['path'] not in expected or expected[item['path']]==item['sha256']
            expected[item['path']]=item['sha256']
    def read(name):
        rel=PREFIX+name
        if directory:
            p=directory/rel
            if not p.exists():p=directory/Path(name).name
            data=p.read_bytes()
        else:
            req=urllib.request.Request(f'https://raw.githubusercontent.com/z0r0z/Ziren/{COMMIT}/{rel}',headers={'User-Agent':'tacit-round4-geometry/1'})
            with urllib.request.urlopen(req,timeout=45) as r:data=r.read()
        assert hashlib.sha256(data).hexdigest()==expected[rel],rel
        return name,data.decode()
    with ThreadPoolExecutor(max_workers=3) as pool:return dict(pool.map(read,['whir/zk.rs','zk_mask.rs','whir/sumcheck.rs']))


def make_harness(src):
    pieces=[];fragments=[]
    def take(name,marker):
        source=src[name];value=block(source,marker);start=source.index(marker)
        fragments.append(dict(path=PREFIX+name,marker=marker,first_line=source[:start].count('\n')+1,
            last_line=source[:start+len(value)].count('\n')+1,sha256=hashlib.sha256(value.encode()).hexdigest()))
        pieces.append(value)
    def constant(name,symbol):
        source=src[name];match=re.search(r'^pub const '+symbol+r'\b[^\n]*;',source,re.M)
        assert match,symbol
        value=match.group();fragments.append(dict(path=PREFIX+name,marker=symbol,
            first_line=source[:match.start()].count('\n')+1,last_line=source[:match.end()].count('\n')+1,
            sha256=hashlib.sha256(value.encode()).hexdigest()));pieces.append(value)
    for name,symbol in [('whir/zk.rs','ZK_MASK_COORDS'),('whir/zk.rs','INPUT_MASK_ROWS'),('zk_mask.rs','ZK_MASK_CELLS')]:constant(name,symbol)
    take('whir/zk.rs','pub struct ZkStage {')
    take('whir/zk.rs','impl ZkStage {')
    for marker in ['pub fn region_cells(', 'pub fn zk_seeds(', 'fn ceil_log2(',
                   'pub(crate) fn zk_stages_unchecked(', 'fn fold_low_bits(',
                   'pub fn bits_per_query_johnson_at(']:take('whir/zk.rs',marker)
    adapter='''#![allow(dead_code)]
use std::vec::Vec;
// Geometry/fold-length adapter only: integer callback arithmetic is not the
// actual extension field. The dimension theorem is independent of callback.
type EF = i128;
const EF_DIM: usize = 5;
struct Round { folding_factor:usize,num_queries:usize,ood_samples:usize,log_inv_rate:usize }
struct WhirConfig { round_parameters:Vec<Round>, final_queries:usize, starting_log_inv_rate:usize }
'''
    driver='''
fn main() {
 let cfg=WhirConfig { starting_log_inv_rate:6, final_queries:21, round_parameters:
  vec![Round{folding_factor:4,num_queries:47,ood_samples:2,log_inv_rate:9},
       Round{folding_factor:4,num_queries:29,ood_samples:2,log_inv_rate:11},
       Round{folding_factor:4,num_queries:23,ood_samples:2,log_inv_rate:13},
       Round{folding_factor:4,num_queries:21,ood_samples:2,log_inv_rate:13}] };
 let stages=zk_stages_unchecked(&cfg,21);
 for (i,s) in stages.iter().enumerate() {
  println!("G {} {} {} {} {} {} {} {} {}",i,s.width,s.seeds,s.main,s.aux,s.carried,s.domain_log,s.queries,s.coefficients());
  let mut msg:Vec<EF>=(0..s.len()).map(|i|(i%97) as EF).collect();
  for j in 1..=4 {fold_low_bits(&mut msg,&[j as EF]); println!("L {} {} {}",i,j,msg.len());}
 }
 let s=&stages[2];
 let rate=s.log_inv_rate();let per=bits_per_query_johnson_at(rate,1);
 println!("Q {:.17} {:.17} {:.17} {:.17}",rate,per,per*s.queries as f64,
     2f64.powi(s.domain_log as i32)*2f64.powf(-rate));
}
'''
    return adapter+'\n\n'.join(pieces)+driver,fragments


def run(directory):
    src=read_sources(directory);harness,fragments=make_harness(src)
    folder_marker='    pub fn fold_variables<F, Challenger>('
    folder=block(src['whir/sumcheck.rs'],folder_marker)
    folder_snippets=['let half = self.f_vec.len() / 2;',
        'self.f_vec[i] = self.f_vec[2 * i] + r * (self.f_vec[2 * i + 1] - self.f_vec[2 * i]);',
        'self.f_vec.truncate(half);']
    assert all(s in folder for s in folder_snippets)
    main_folder_alignment=dict(path=PREFIX+'whir/sumcheck.rs',
        function_sha256=hashlib.sha256(folder.encode()).hexdigest(),
        checked_snippets=folder_snippets,scope='Locked source review of the actual folder; this generic field/challenger function is not executed by the adapter.')
    rustc=tool('rustc');current=json.loads((ROOT/'validation/current-parameters.json').read_text())
    expected_stages=[]
    for i,(_,w,seeds,main,aux,carried,logn) in enumerate(current['geometry']):
        expected_stages.append([i,w,seeds,main,aux,carried,logn,seeds-1,seeds+main+aux])
    with tempfile.TemporaryDirectory(prefix='tacit-r4-geometry-') as td:
        td=Path(td);(td/'main.rs').write_text(harness)
        subprocess.run([rustc,'--edition=2021','-O',str(td/'main.rs'),'-o',str(td/'run')],check=True,capture_output=True,text=True)
        output=subprocess.check_output([str(td/'run')],text=True)
    stages=[];lengths=[];floating=[]
    for line in output.splitlines():
        tag,*fields=line.split()
        if tag=='G':stages.append([int(x) for x in fields])
        elif tag=='L':lengths.append([int(x) for x in fields])
        elif tag=='Q':floating=fields
        else:raise AssertionError(line)
    assert stages==expected_stages,(stages,expected_stages)
    expected_lengths=[[i,j,K*2**(4-j)] for i,w,seeds,main,aux,carry,logn,q,K in stages for j in range(1,5)]
    assert lengths==expected_lengths
    rows=[];folds=[]
    recorded={x['label']:x for x in current['source_evidence']}
    for i,w,seeds,main,aux,carry,logn,q,K in stages:
        n=2**logn;row=dkt(K,n);rows.append(dict(stage=i,**row))
        for j in range(1,5):
            factor=2**(4-j);t=dkt(K*factor,n*factor);record=recorded[f'private/21/{i}/{j}']
            assert t['error_numerator']==record['error_numerator'] and t['error_denominator']==record['error_denominator']
            left=row['error_numerator']*t['error_denominator'];right=t['error_numerator']*row['error_denominator']
            assert left<=right
            assert row['list_bound']==t['list_bound']
            assert row['list_bound']==row['n']*(row['A']-row['D'])//(row['A']**2-row['n']*row['D'])
            row_exception=Fraction(row['error_numerator'],row['error_denominator'])-3*row['list_bound']
            source_exception=Fraction(t['error_numerator'],t['error_denominator'])-3*t['list_bound']
            assert row_exception<=source_exception
            assert row['A']*t['n']<=t['A']*row['n']
            assert 4*t['A']**2*row['n']<=9*row['K']*t['n']**2
            folds.append(dict(stage=i,step=j,remaining_width=factor,source=t,row=row,
                exact_dominance_left=left,exact_dominance_right=right,
                source_dominates_direct_row=True,source_exceptional_dominates_row=True,list_bounds_equal=True,thresholds_compatible=True))
    source_mix=dkt(58,2**18);true_mix=dkt(59,2**18)
    mix_left=true_mix['error_numerator']*source_mix['error_denominator'];mix_right=source_mix['error_numerator']*true_mix['error_denominator']
    assert mix_left<=mix_right
    narrow=exact_query(545,2**20,23)
    assert abs(Decimal(floating[2])-Decimal(narrow['raw_bits']))<Decimal('1e-10')
    assert abs(Decimal(floating[3])-545)<Decimal('1e-8')
    bracket=dict(scale=10000,lower_units=1120095,upper_units=1120096)
    assert (9*545)**230000*2**2240190 <= (4*2**20)**230000
    assert not (9*545)**230000*2**2240192 <= (4*2**20)**230000
    sensitivities={label:exact_query(K,n,q) for label,K,n,q in [
        ('one_less_coefficient',544,2**20,23),('one_extra_coefficient',546,2**20,23),
        ('one_less_query',545,2**20,22),('one_less_query_and_seed',544,2**20,22),
        ('extra_query_and_seed',546,2**20,24),
        ('one_less_domain_point',545,2**20-1,23),('one_more_domain_point',545,2**20+1,23),
        ('quarter_coefficient_upper_rate',Fraction(2181,4),2**20,23)]}
    assert all(not exact_query(q+522,2**20,q)['at_least_112'] for q in range(23))
    assert all(not exact_query(545,2**20,q)['at_least_112'] for q in range(23))
    agreements=[]
    with localcontext() as ctx:
        ctx.prec=100
        for A in [35826,35859,35860,35868,35869]:
            bits=-Decimal(23)*(Decimal(A)/Decimal(2**20)).ln()/Decimal(2).ln()
            agreements.append(dict(agreement=A,raw_bits=str(bits),at_least_112=A**23*2**112<=(2**20)**23))
        critical_K=Decimal(4*2**20)/9 * Decimal(2)**(-Decimal(224)/23)
    assert (35859-1)**2*4 < 9*545*2**20 <=35859**2*4
    data=dict(source_commit=COMMIT,source_sha256={PREFIX+k:hashlib.sha256(v.encode()).hexdigest() for k,v in src.items()},
        source_fragments=len(fragments),rustc=subprocess.check_output([rustc,'--version'],text=True).strip(),
        harness_sha256=hashlib.sha256(harness.encode()).hexdigest(),
        stages=stages,actual_fold_lengths=lengths,main_folder_alignment=main_folder_alignment,rows=rows,folds=folds,
        final_mix=dict(source=source_mix,true_geometry=true_mix,dominance_left=mix_left,dominance_right=mix_right,source_is_conservative=True),
        narrow_query=narrow,integer_power_bracket=bracket,
        query_minimality=dict(fixed_geometry_counts_below_23_fail=True,seed_coupled_counts_below_23_fail=True,seed_coefficient_rule='K(q)=q+522'),
        actual_rust_query=dict(log_inv_rate=floating[0],bits_per_query=floating[1],raw_bits=floating[2],recovered_K=floating[3]),
        sensitivities=sensitivities,integer_agreement_sensitivity=agreements,critical_effective_K_numerical=str(critical_K),
        scope='Source-directed dimension and exact arithmetic evidence; callback adapter is i128, not EF. Cor6.6/6.7, actual probability distribution and machine/IEEE semantics remain external. No source off-by-one defect inferred from sensitivity.')
    return data,harness,fragments


def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--source-dir',type=Path);ap.add_argument('--write',action='store_true');args=ap.parse_args()
    data,harness,fragments=run(args.source_dir)
    outputs={'validation/round4-private-geometry.json':json.dumps(data,indent=2)+'\n',
             'validation/round4-private-source.rs':harness,
             'validation/round4-private-fragments.json':json.dumps(fragments,indent=2)+'\n'}
    environment={}
    for name,value in outputs.items():
        p=ROOT/name
        if args.write:p.write_text(value)
        else:
            recorded=p.read_text()
            if name=='validation/round4-private-geometry.json':
                # The compiler version string is an environment note, not evidence: compare every other byte
                # of the output exactly and log both strings. A recorded file without exactly one rustc line,
                # or any other difference, still fails.
                rec=json.loads(recorded)
                assert 'rustc' in rec and list(rec).count('rustc')==1,'recorded output has no rustc note'
                environment=dict(recorded_rustc=rec['rustc'],this_run_rustc=data['rustc'])
                value=json.dumps(dict(data,rustc=rec['rustc']),indent=2)+'\n'
            if recorded!=value:raise AssertionError('Reviewed private geometry output differs: '+name)
    print(json.dumps(dict(source_commit=COMMIT,source_fragments=data['source_fragments'],stages=len(data['stages']),
        actual_fold_lengths=len(data['actual_fold_lengths']),source_to_row_dominance=len(data['folds']),
        final_mix_conservative=data['final_mix']['source_is_conservative'],narrow_raw_bits=data['narrow_query']['raw_bits'],
        exact_bracket='112.0095 <= bits < 112.0096',extra_coefficient_pass=data['sensitivities']['one_extra_coefficient']['at_least_112'],
        status='PASS',environment_note=environment or None),indent=2))

if __name__=='__main__':main()
