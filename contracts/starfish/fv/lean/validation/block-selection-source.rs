use std::collections::BTreeSet;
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
pub fn take(spends: &[Spend], posted: &[Posted], mut verifies: impl FnMut(usize, &Candidate) -> bool) -> Vec<bool> {
    let mut used: BTreeSet<[u8; 32]> = spends.iter().flat_map(|s| s.spent_keys()).collect();
    posted
        .iter()
        .enumerate()
        .map(|(j, p)| {
            let Some(c) = &p.candidate else { return false };
            if c.effects.nullifiers.iter().any(|x| used.contains(x)) || !verifies(j, c) {
                return false;
            }
            used.extend(c.effects.nullifiers.iter().copied());
            true
        })
        .collect()
}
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
    let taken = take(&spends, &posted_all, |j, c| {
        let e = &c.effects;
        let (p, s) = (held[e.asset].0 + e.paid_in as u128, held[e.asset].1 + e.shares_in as u128);
        let max = u64::MAX as u128;
        if (e.paid_in > 0 && p > caps[e.asset] as u128) || p > max || s > max || !R::verify(&c.publics, &queued[j][c.proof.0..c.proof.1]) {
            return false;
        }
        held[e.asset] = (p, s);
        true
    });
  let mut out:Vec<String>=taken.iter().map(|b|if *b {"1"} else {"0"}.to_owned()).collect();
  for (u,s) in held { out.push(u.to_string()); out.push(s.to_string()); }
  println!("{}",out.join(" "));
 }
}
