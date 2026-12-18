pub const ASSETS: usize = 4;

pub const EXIT_FEE_BPS: u128 = 10;

pub const MIN_FEE: [u128; ASSETS] = [1_000, 1_000_000, 2_000_000, 1_000];

pub const VIRTUAL: [u128; ASSETS] = [100_000, 100_000_000, 100_000_000, 100_000];

pub const DEPOSIT_LEN: usize = 128;

pub const EXIT_LEN: usize = 96;

pub const MIGRATION_LEN: usize = 52;

#[derive(Clone, Copy)]
pub struct Pool {
    pub pool: u64,
    pub shares: u64,
}

impl Pool {
    /// The rate as (pool, shares), each with the asset's VIRTUAL added. The pool is never below the shares (a share is worth at least
    /// a unit: deposits pay at least the rate, exits and tips take at most it), so this rate is at most the plain one, and every exit
    /// and tip it prices is paid from the pool.
    pub fn rate(&self, asset: usize) -> (u128, u128) {
        (self.pool as u128 + VIRTUAL[asset], self.shares as u128 + VIRTUAL[asset])
    }

    /// Whether `paid` units buy `shares`: paid / shares >= pool / shares there are.
    pub fn covers(&self, asset: usize, paid: u64, shares: u64) -> bool {
        let (p, s) = self.rate(asset);
        matches!((paid as u128).checked_mul(s).zip((shares as u128).checked_mul(p)), Some((a, b)) if a >= b)
    }

    /// Whether `shares` may pay out `paid` units: no more than their worth less EXIT_FEE_BPS of it, rounded up (all scaled by the
    /// shares count of the rate).
    pub fn pays(&self, asset: usize, paid: u64, shares: u64) -> bool {
        let (p, s) = self.rate(asset);
        let Some(worth) = (shares as u128).checked_mul(p) else { return false };
        matches!((paid as u128).checked_mul(s), Some(a) if a <= worth - exit_fee(worth))
    }

    /// The tip `fee` shares make, paid as an exit of what they are worth above `min` units at the rate: that worth less EXIT_FEE_BPS
    /// of it (rounded up), in whole units rounded down. The exit fee stays in the pool, so a fee tipped back to its own spender
    /// leaves the holders what an exit of the same value would. Err when the shares are worth less than `min`, or when their worth is
    /// past what the counts hold.
    pub fn tip(&self, asset: usize, fee: u64, min: u128) -> Result<u64, &'static str> {
        let (p, s) = self.rate(asset);
        let too_much = "a fee worth more than the counts hold";
        let worth = (fee as u128).checked_mul(p).ok_or(too_much)?;
        let above = worth.checked_sub(min.checked_mul(s).ok_or(too_much)?).ok_or("a spend of notes pays less than the least fee")?;
        u64::try_from((above - exit_fee(above)) / s).map_err(|_| too_much)
    }

    /// The fewest units `shares` cost (`covers`): their worth at the rate, rounded up. A deposit pays at least this, the pool takes in
    /// this much, and the rest of what was paid is the depositor's again (TacitBlocksV2 computes the same, from the pool counts of the
    /// block it lands on). None when it is past u64.
    pub fn cost(&self, asset: usize, shares: u64) -> Option<u64> {
        let (p, s) = self.rate(asset);
        u64::try_from((shares as u128).checked_mul(p)?.div_ceil(s)).ok()
    }

    /// The most shares `paid` units buy (`covers`), none when `paid` is past what the counts hold.
    pub fn bought(&self, asset: usize, paid: u64) -> u64 {
        let (p, s) = self.rate(asset);
        (paid as u128).checked_mul(s).map_or(0, |x| u64::try_from(x / p).unwrap_or(u64::MAX))
    }

    /// The most units an exit of `shares` pays out (`pays`), none when their worth is past what the counts hold.
    pub fn paid_out(&self, asset: usize, shares: u64) -> u64 {
        let (p, s) = self.rate(asset);
        (shares as u128).checked_mul(p).map_or(0, |worth| u64::try_from((worth - exit_fee(worth)) / s).unwrap_or(u64::MAX))
    }

    /// The fewest shares a spend of the asset's notes pays as its fee: worth its MIN_FEE (`tip`).
    pub fn least_fee(&self, asset: usize) -> u64 {
        let (p, s) = self.rate(asset);
        u64::try_from((MIN_FEE[asset] * s).div_ceil(p)).unwrap_or(u64::MAX)
    }
}

fn exit_fee(worth: u128) -> u128 {
    worth / 10_000 * EXIT_FEE_BPS + (worth % 10_000 * EXIT_FEE_BPS).div_ceil(10_000)
}

pub fn asset_index(w: &[u8; 32]) -> Option<usize> {
    let n = w[31] as usize;
    (w[..31] == [0u8; 31] && (1..=ASSETS).contains(&n)).then(|| n - 1)
}

fn word(n: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&n.to_be_bytes());
    w
}

pub fn deposit_record(asset: &[u8; 32], shares: u64, body: &[u8; 32], amount: u64) -> [u8; DEPOSIT_LEN] {
    [&asset[..], &word(shares), body, &word(amount)].concat().try_into().unwrap()
}

struct Effects {
    anchor: Option<[u8; 32]>,
    outputs: Vec<([u8; 32], [u8; 32])>,
    deposit: Option<[u8; DEPOSIT_LEN]>,
    exit: Option<[u8; EXIT_LEN]>,
    /// A move's record and its successor's share of the totals (successor, amount).
    migration: Option<([u8; MIGRATION_LEN], [u8; 20], u64)>,
    nullifiers: Vec<[u8; 32]>,
    /// The spend's asset index, the shares it makes (a deposit's) and ends (an exit's, and its fee), the units that come in and go
    /// out with them, and its tip: what its fee is worth above the least, in whole units.
    asset: usize,
    shares_in: u64,
    shares_out: u64,
    paid_in: u64,
    paid_out: u64,
    tip: u64,
}

fn effects(prev: &State, s: &Spend, d: &SpendData) -> Result<Effects, &'static str> {
    // every key a spend uses up is a different one: one note in both input slots, or a note whose key is its own deposit's, would
    // enter one key twice and fail the block (a queued spend is passed over instead)
    let keys = s.spent_keys();
    if (1..keys.len()).any(|i| keys[..i].contains(&keys[i])) {
        return Err("one key spent twice by one spend");
    }
    let live = s.live_nullifiers();
    let asset = asset_index(&s.asset).ok_or("an asset the chain does not hold")?;
    let pool = prev.pools[asset];
    let mut e = Effects { anchor: None, outputs: Vec::with_capacity(2), deposit: None, exit: None, migration: None, nullifiers: keys, asset, shares_in: 0, shares_out: 0, paid_in: 0, paid_out: 0, tip: 0 };
    if live.is_empty() {
        if s.dep == 0 {
            return Err("no input and no deposit");
        }
        if s.root != [0u8; 32] {
            return Err("a spend of no notes names a root");
        }
    } else {
        if s.root == [0u8; 32] {
            return Err("a spend of notes names no root");
        }
        if s.root != prev.notes.root && !prev.knows(&s.root) {
            e.anchor = Some(s.root);
        }
    }
    e.tip = pool.tip(asset, s.fee, if live.is_empty() { 0 } else { MIN_FEE[asset] })?;
    if body_hash(&body_bytes(&prev.chain, s, d)) != s.body {
        return Err("the body is not this chain's, or not this spend's");
    }
    for (o, m) in s.out.iter().zip(&d.memo_hashes) {
        if *o == [0u8; 32] {
            if *m != [0u8; 32] {
                return Err("a memo for an empty output");
            }
        } else {
            e.outputs.push((*o, *m));
        }
    }
    // value comes in at the rate before the block (a deposit pays at least what its shares are worth) and leaves at it less the exit
    // fee. A deposit or exit of nothing could never be made or paid on Ethereum.
    let [paid_in, paid_out] = d.amounts;
    match (s.dep, paid_in) {
        (0, 0) => {}
        (v, a) if v > 0 && a > 0 && pool.covers(asset, a, v) => {
            // the record names what was paid (the depositor's pending deposit is keyed by it), the pool takes in only what the shares are
            // worth at the rate before the block (`Pool::cost`), and the landing contract credits the rest back to the depositor
            e.deposit = Some(deposit_record(&s.asset, v, &s.body, a));
            (e.shares_in, e.paid_in) = (v, pool.cost(asset, v).ok_or("the deposit's shares are worth more than the counts hold")?);
        }
        _ => return Err("the deposit's amount is missing, of nothing, or less than its value"),
    }
    match (s.exit, paid_out, &d.dest) {
        (0, 0, Dest::None) => {}
        (v, a, Dest::Address(to)) if v > 0 && a > 0 && *to != [0u8; 20] && pool.pays(asset, a, v) => {
            e.exit = Some(exit_record(&s.asset, a, to));
            (e.shares_out, e.paid_out) = (v, a);
        }
        (v, a, Dest::Move { to, note }) if v > 0 && a > 0 && *to != [0u8; 20] && pool.pays(asset, a, v) => {
            e.migration = Some((migration_record(to, &s.asset, note, a), *to, a));
            (e.shares_out, e.paid_out) = (v, a);
        }
        _ => return Err("the exit's amount or address is missing, of nothing, or more than its value allows"),
    }
    // the fee's shares end: what they are worth stays in the pool for the holders, less the tip where the block names whom to pay it
    e.shares_out = e.shares_out.checked_add(s.fee).ok_or("the shares a spend ends overflow")?;
    Ok(e)
}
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
