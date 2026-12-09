// Test driver only. All acceptance/root results are produced by the unchanged
// tacit-block-v2 crate. The SHA oracle table feeds actual h64 outputs to Lean;
// no hash injectivity or security property is inferred from this finite test.
use std::collections::BTreeMap;
use tacit_block_v2::{h64, nf_insert, nf_record, NfWitness};
use tacit_block_v2::nf_tree::NfTree;
type H = [u8; 32];
fn hex(x: &H) -> String { x.iter().map(|b| format!("{b:02x}")).collect() }
fn query(m: &mut BTreeMap<(H,H),H>, a:H,b:H) -> H {
    let c=h64(&a,&b); m.insert((a,b),c); c
}
fn trace(m:&mut BTreeMap<(H,H),H>,mut node:H,index:u64,path:&[H])->H {
    for (d,s) in path.iter().enumerate() {
        node=if (index >> d)&1==1 {query(m,*s,node)} else {query(m,node,*s)};
    }
    node
}
fn emit(root:H,size:u64,key:H,w:NfWitness) {
    let mut queries=BTreeMap::new();
    let old=query(&mut queries,w.low_value,w.low_next);
    trace(&mut queries,old,w.low_index,&w.low_path);
    let pointed=query(&mut queries,w.low_value,key);
    trace(&mut queries,pointed,w.low_index,&w.low_path);
    trace(&mut queries,[0;32],size,&w.slot_path);
    let added=query(&mut queries,key,w.low_next);
    trace(&mut queries,added,size,&w.slot_path);
    let out=nf_insert(&root,size,&key,&w).map(|x|hex(&x)).unwrap_or("none".into());
    let path=|p:&[H]|p.iter().map(hex).collect::<Vec<_>>().join(",");
    let q=queries.iter().map(|((a,b),c)|format!("{}:{}:{}",hex(a),hex(b),hex(c))).collect::<Vec<_>>().join(",");
    println!("{size}|{}|{}|{}|{}|{}|{}|{}|{out}|{q}",w.low_index,hex(&key),hex(&root),hex(&w.low_value),hex(&w.low_next),path(&w.low_path),path(&w.slot_path));
}
fn word(n:u64)->H { let mut a=[0u8;32];a[24..].copy_from_slice(&n.to_be_bytes());a }
fn rng(s:&mut u64)->u64 { *s ^= *s<<13; *s ^= *s>>7; *s ^= *s<<17; *s }
fn main() {
    let mut t=NfTree::default(); let mut seed=0x54414349544e4632u64;
    for i in 0..64 {
        let key=if i<5 {word([1,2,3,u64::MAX,1<<63][i])} else {
            let mut a=[0;32];for chunk in a.chunks_exact_mut(8){chunk.copy_from_slice(&rng(&mut seed).to_be_bytes());}a
        };
        let root=t.root();let size=t.records.len() as u64;let w=t.insert(&key);
        assert_eq!(nf_insert(&root,size,&key,&w),Ok(t.root()));
        emit(root,size,key,w.clone());
        emit(root,size,[0;32],w.clone());
        emit(root,1u64<<32,key,w.clone());
        let mut x=w.clone();x.low_path.pop();emit(root,size,key,x);
        let mut x=w.clone();x.slot_path.pop();emit(root,size,key,x);
        let mut x=w.clone();x.low_path.push([0;32]);emit(root,size,key,x);
        let mut x=w.clone();x.low_index=size;emit(root,size,key,x);
        let mut bad=root;bad[0]^=1;emit(bad,size,key,w.clone());
        let mut x=w.clone();x.low_value=key;emit(root,size,key,x);
        let mut x=w.clone();x.low_next=key;emit(root,size,key,x);
        let mut x=w.clone();x.slot_path[0][31]^=1;emit(root,size,key,x);
        let duplicate_root=t.root();let duplicate_size=t.records.len() as u64;
        let mut duplicate=t.clone();let dw=duplicate.insert(&key);
        assert!(nf_insert(&duplicate_root,duplicate_size,&key,&dw).is_err());
        emit(duplicate_root,duplicate_size,key,dw);
    }
    assert_ne!(nf_record(&word(1),&word(2)),[0u8;32]);
}
