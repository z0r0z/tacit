//! A wallet on one chain: its keys, the note tree's frontier, the notes it owns with their paths, and the spends it builds.
//!
//! Scanning (`Wallet::scan`) takes each landed block's published lists in order: it opens every memo, and where one opens, recomputes
//! the leaf for each asset with the wallet's owner key, the memo's value and the rho its shared secret gives; a match at output i is
//! a note of that asset at the tree's length before the block plus i. Each note's nullifier is `nullifier(secret, position)`; a note
//! is spent when its nullifier is published. Everything scanning keeps follows from the seed and the published lists, so a wallet
//! restored from the seed alone reaches the same state.
//!
//! Building (`Wallet::send`, `Wallet::exit`, `Wallet::deposit`): every spend has two outputs, each with a memo sealed the same way
//! (change and a zero-value note to oneself included), so no output says what it is. A spend's salt and memo randomness derive from
//! the spend key and everything the spend does:
//!
//! ```text
//! k        = prf(spend key, "tacit-v2-spend" ‖ chain ‖ asset ‖ input nullifiers ‖ (address ‖ value) per output ‖ deposit ‖ exit ‖ fee
//!                ‖ destination ‖ amounts ‖ nonce)
//! salt     = prf(k, "tacit-v2-salt")
//! entropy  = prf(k, "tacit-v2-memo-entropy" ‖ output slot)
//! ```
//!
//! so building one spend twice gives the same spend, byte for byte, and two different spends never share a memo's randomness. A
//! deposit names its spend's body hash before the spend lands; its nonce makes each deposit's body new, and `Wallet::find_deposit`
//! rebuilds the spend from the deposit's record.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use p3_field::PrimeCharacteristicRing;
use tacit_block_v2::{self as blk, BlockData, Dest, Spend, SpendData, SpendIn, DEPOSIT_LEN, MEMO_LEN};
use tacit_spend_v2::relation::{digest_of, word_of};
use tacit_spend_v2::{check, leaf, nullifier, Digest, Input, Output, Statement, DEPTH, F};

use crate::keys::{Address, Keys};
use crate::memo::{open, rho, seal};
use crate::terms::Terms;
use crate::tree::{root_of, Tree};
use crate::{asset_of, asset_word, prf, ASSETS};

/// A note the wallet owns.
#[derive(Clone, Debug, PartialEq)]
pub struct Note {
    pub asset: u32,
    pub value: u64,
    pub rho: [F; 3],
    pub position: u64,
    pub leaf: [u8; 32],
    pub nullifier: [u8; 32],
    /// The height of the block that made the note, and of the one that spent it.
    pub made: u64,
    pub spent: Option<u64>,
    path: [Digest; DEPTH],
}

impl Note {
    /// The note's Merkle path at the wallet's current root.
    pub fn path(&self) -> &[Digest; DEPTH] {
        &self.path
    }
}

/// What one landed block publishes that a wallet reads: the new leaves in tree order and the memo beside each, the nullifiers, the
/// deposit records, and the note root after the block (the landing contract's `Landed` event names it). Scanning refuses a block
/// without its root: the root is what holds the leaves to the chain's, so a block given twice, or leaves the chain never took,
/// change nothing.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Published {
    pub leaves: Vec<[u8; 32]>,
    pub memos: Vec<Vec<u8>>,
    pub nullifiers: Vec<[u8; 32]>,
    pub deposits: Vec<[u8; DEPOSIT_LEN]>,
    pub root: Option<[u8; 32]>,
}

impl Published {
    /// From the landing contract's `Lists` as its calldata carries them (leaves 32 bytes each, memos MEMO_LEN bytes each, deposit
    /// records 128 bytes each) and the note root.
    pub fn from_lists(leaves: &[u8], memos: &[u8], nullifiers: &[[u8; 32]], deposits: &[u8], root: Option<[u8; 32]>) -> Result<Published, &'static str> {
        if !leaves.len().is_multiple_of(32) || memos.len() != leaves.len() / 32 * MEMO_LEN || !deposits.len().is_multiple_of(DEPOSIT_LEN) {
            return Err("lists whose lengths are not a block's");
        }
        Ok(Published {
            leaves: leaves.chunks(32).map(|c| c.try_into().unwrap()).collect(),
            memos: memos.chunks(MEMO_LEN).map(<[u8]>::to_vec).collect(),
            nullifiers: nullifiers.to_vec(),
            deposits: deposits.chunks(DEPOSIT_LEN).map(|c| c.try_into().unwrap()).collect(),
            root,
        })
    }

    /// From the block program's lists and the memo for each output, each checked against the memo hash its output carries.
    pub fn from_block(data: &BlockData, memos: Vec<Vec<u8>>, root: Option<[u8; 32]>) -> Result<Published, &'static str> {
        if memos.len() != data.outputs.len() || data.outputs.iter().zip(&memos).any(|(o, m)| o[32..] != blk::memo_hash(m)) {
            return Err("memos that are not the outputs'");
        }
        Ok(Published { leaves: data.outputs.iter().map(|o| o[..32].try_into().unwrap()).collect(), memos, nullifiers: data.nullifiers.clone(), deposits: data.deposits.clone(), root })
    }
}

/// What the landing contract's `deposit` takes for a deposit spend: `deposit(asset, shares, amount, body, refund)`, the shares being
/// what the deposit buys.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DepositCall {
    pub asset: [u8; 32],
    pub shares: u64,
    pub amount: u64,
    pub body: [u8; 32],
    pub refund: [u8; 20],
}

impl DepositCall {
    /// The record the block program publishes when a spend takes the deposit in, which the landing contract keys the deposit by.
    pub fn record(&self) -> [u8; DEPOSIT_LEN] {
        blk::deposit_record(&self.asset, self.shares, &self.body, self.amount)
    }
}

/// A spend built and checked, before its proof: what the block program sees of it (`spend`, `data`), its memos, a deposit's call, and
/// the witness the proof is made from. It has no `Debug`: the witness holds the spend secret.
#[derive(Clone)]
pub struct Draft {
    pub spend: Spend,
    pub data: SpendData,
    pub memos: [Vec<u8>; 2],
    pub deposit: Option<DepositCall>,
    inputs: [Option<Input>; 2],
    outputs: [Option<Output>; 2],
    statement: Statement,
}

/// A spend with its proof: the block crate's `SpendIn`, its memos, and the bytes a leader or the landing contract's queue takes
/// (`forced_payload`), which carry everything the other fields do.
#[derive(Clone, Debug, PartialEq)]
pub struct Built {
    pub spend: SpendIn,
    pub memos: [Vec<u8>; 2],
    pub payload: Vec<u8>,
    pub deposit: Option<DepositCall>,
}

impl Draft {
    /// Whether the witness proves the statement, checked natively (the spend crate's `check`).
    pub fn check(&self) -> Result<(), &'static str> {
        check(&self.inputs, &self.outputs, &self.statement)
    }

    pub fn statement(&self) -> &Statement {
        &self.statement
    }

    /// The witness, for a prover elsewhere.
    pub fn witness(&self) -> (&[Option<Input>; 2], &[Option<Output>; 2]) {
        (&self.inputs, &self.outputs)
    }

    /// The two outputs' values.
    pub fn values(&self) -> [u64; 2] {
        [0, 1].map(|k| self.outputs[k].as_ref().map_or(0, |o| o.value))
    }

    /// Proves the spend (the spend crate's prover, its blinding from the operating system), and checks the proof as the block program
    /// does, against the spend's public words.
    #[cfg(feature = "prove")]
    pub fn prove(&self) -> Result<Built, String> {
        use tacit_block_v2::Relation;
        let proof = tacit_spend_v2::prove(&self.inputs, &self.outputs, &self.statement)?;
        if !<tacit_spend_v2::relation::SpendRelation as Relation>::verify(&self.spend.publics(), &proof) {
            return Err("the proof does not verify against the spend's public words".into());
        }
        Ok(self.finish(proof))
    }

    /// The spend with `proof`.
    pub fn finish(&self, proof: Vec<u8>) -> Built {
        let payload = blk::forced_payload(&self.spend, &proof, [&self.memos[0], &self.memos[1]], &self.data);
        Built { spend: SpendIn { publics: self.spend.publics(), proof, data: self.data.clone() }, memos: self.memos.clone(), payload, deposit: self.deposit }
    }
}

/// Everything a spend does, from which it is built.
struct Plan {
    asset: u32,
    /// Indices into the wallet's notes: at most two.
    inputs: Vec<usize>,
    outputs: [(Address, u64); 2],
    dep: u64,
    exit: u64,
    fee: u64,
    dest: Dest,
    amounts: [u64; 2],
    nonce: u64,
}

pub struct Wallet {
    pub keys: Keys,
    /// The chain's binding (`chain_binding`), which every spend's body carries.
    pub chain: [u8; 32],
    /// The landing contract, when the wallet was made for it (`Wallet::at`): no exit or refund of the wallet's goes to it.
    lander: Option<[u8; 20]>,
    tree: Tree,
    notes: Vec<Note>,
    by_nullifier: HashMap<[u8; 32], usize>,
    /// The body hashes of the deposits landed blocks took in.
    deposits_landed: HashSet<[u8; 32]>,
    height: u64,
}

impl Wallet {
    /// A wallet for the chain bound to `chain` that has scanned no block.
    pub fn new(seed: &[u8; 32], chain: [u8; 32]) -> Wallet {
        Wallet { keys: Keys::from_seed(seed), chain, lander: None, tree: Tree::default(), notes: vec![], by_nullifier: HashMap::new(), deposits_landed: HashSet::new(), height: 0 }
    }

    /// A wallet for the landing contract at `lander` on chain `chain_id` that has scanned no block. It never exits to the contract
    /// nor names it for a deposit's refund: the contract pays nothing out to itself, so what went there would stay there.
    pub fn at(seed: &[u8; 32], chain_id: u64, lander: [u8; 20]) -> Wallet {
        Wallet { lander: Some(lander), ..Wallet::new(seed, blk::chain_binding(chain_id, &lander)) }
    }

    /// Whether the wallet's spends may pay `to` on Ethereum: an address, and not the landing contract.
    fn payable(&self, to: &[u8; 20]) -> Result<(), String> {
        if *to == [0u8; 20] {
            return Err("the zero address".into());
        }
        if self.lander == Some(*to) {
            return Err("the landing contract, which pays nothing out to itself".into());
        }
        Ok(())
    }

    pub fn address(&self) -> &Address {
        self.keys.address()
    }

    /// The height of the last block scanned (the landing contract counts from 1).
    pub fn height(&self) -> u64 {
        self.height
    }

    pub fn tree(&self) -> &Tree {
        &self.tree
    }

    /// Every note the wallet owns, in tree order, spent ones included.
    pub fn notes(&self) -> &[Note] {
        &self.notes
    }

    pub fn unspent(&self, asset: u32) -> impl Iterator<Item = &Note> {
        self.notes.iter().filter(move |n| n.asset == asset && n.spent.is_none())
    }

    /// The asset's unspent notes' values summed, in shares.
    pub fn balance(&self, asset: u32) -> u128 {
        self.unspent(asset).map(|n| n.value as u128).sum()
    }

    /// Takes the next landed block: the notes it made for the wallet (their indices among `notes`), or why it does not follow the
    /// blocks before, which leaves the wallet as it was.
    pub fn scan(&mut self, b: &Published) -> Result<Vec<usize>, String> {
        if b.memos.len() != b.leaves.len() {
            return Err(format!("{} memos for {} leaves", b.memos.len(), b.leaves.len()));
        }
        let leaves = b.leaves.iter().map(|w| digest_of(w).ok_or("a leaf that is not eight KoalaBear elements")).collect::<Result<Vec<Digest>, _>>()?;
        let root = b.root.ok_or_else(|| format!("block {}: no note root to hold its leaves to", self.height + 1))?;
        let start = self.tree.len;
        let mut tree = self.tree.clone();
        let touched = tree.append(&leaves)?;
        if root != word_of(&tree.root) {
            return Err(format!("block {}: the note root after it is not the published one", self.height + 1));
        }
        let height = self.height + 1;
        let mut found = vec![];
        for (i, (lf, memo)) in leaves.iter().zip(&b.memos).enumerate() {
            let Some(o) = open(&self.keys, memo) else { continue };
            let r = o.rho();
            let Some(asset) = ASSETS.into_iter().find(|a| leaf(&self.keys.owner, &r, F::from_u32(*a), o.value) == *lf) else { continue };
            let position = start + i as u64;
            let path = touched.path(position);
            if root_of(lf, position, &path) != tree.root {
                return Err(format!("block {height}: a path that does not reach the root"));
            }
            let nf = word_of(&nullifier(&self.keys.secret, position as u32));
            found.push(Note { asset, value: o.value, rho: r, position, leaf: b.leaves[i], nullifier: nf, made: height, spent: None, path });
        }
        for n in &mut self.notes {
            touched.update(n.position, &mut n.path);
        }
        let first = self.notes.len();
        for n in found {
            self.by_nullifier.insert(n.nullifier, self.notes.len());
            self.notes.push(n);
        }
        for nf in &b.nullifiers {
            if let Some(&i) = self.by_nullifier.get(nf) {
                self.notes[i].spent.get_or_insert(height);
            }
        }
        for d in &b.deposits {
            self.deposits_landed.insert(d[64..96].try_into().unwrap());
        }
        self.tree = tree;
        self.height = height;
        Ok((first..self.notes.len()).collect())
    }

    /// Sends `value` shares of the terms' asset to `to`, paying `fee` shares (at least the asset's least, the rest a tip): up to two
    /// of the wallet's notes in, the payment and the change out.
    pub fn send(&self, terms: &Terms, to: &Address, value: u64, fee: u64) -> Result<Draft, String> {
        let asset = terms.asset;
        terms.tip(fee, true)?;
        let need = value.checked_add(fee).ok_or("the payment and its fee overflow")?;
        let (inputs, change) = self.select(asset, need)?;
        self.build(&Plan { asset, inputs, outputs: [(to.clone(), value), (self.address().clone(), change)], dep: 0, exit: 0, fee, dest: Dest::None, amounts: [0, 0], nonce: 0 })
    }

    /// Exits `shares` of the terms' asset to the Ethereum address `to`, which the landing contract credits with what they pay out at
    /// the rate, paying `fee` shares (at least the asset's least, the rest a tip); the change and a zero-value note come back to the
    /// wallet. Never to the zero address or the landing contract.
    pub fn exit(&self, terms: &Terms, to: [u8; 20], shares: u64, fee: u64) -> Result<Draft, String> {
        let asset = terms.asset;
        terms.tip(fee, true)?;
        self.payable(&to).map_err(|e| format!("an exit to {e}"))?;
        let paid = terms.paid_out(shares);
        if shares == 0 || paid == 0 {
            return Err("an exit that pays out nothing".into());
        }
        let need = shares.checked_add(fee).ok_or("the exit and its fee overflow")?;
        let (inputs, change) = self.select(asset, need)?;
        let me = self.address().clone();
        self.build(&Plan { asset, inputs, outputs: [(me.clone(), change), (me, 0)], dep: 0, exit: shares, fee, dest: Dest::Address(to), amounts: [0, paid], nonce: 0 })
    }

    /// Deposits `amount` units of the terms' asset for `shares`, less `fee` shares (all of it a tip: a deposit alone has no least),
    /// into a note to the wallet beside a zero-value one; `refund` (not the zero address or the landing contract) gets the deposit
    /// back if no block takes it in. `nonce` makes the spend's body new (`deposit_nonce`); the landing contract refuses a second
    /// deposit of a body still pending, and a block never takes in a body twice.
    pub fn deposit(&self, terms: &Terms, shares: u64, amount: u64, fee: u64, nonce: u64, refund: [u8; 20]) -> Result<Draft, String> {
        let asset = terms.asset;
        if shares == 0 || amount == 0 || !terms.covers(amount, shares) {
            return Err("a deposit whose amount does not buy its shares at the rate".into());
        }
        if fee > shares {
            return Err("a deposit whose fee is more than it buys".into());
        }
        terms.tip(fee, false)?;
        self.payable(&refund).map_err(|e| format!("a deposit refunded to {e}"))?;
        let mut d = self.build(&self.deposit_plan(asset, shares, amount, fee, nonce))?;
        d.deposit = Some(DepositCall { asset: asset_word(asset), shares, amount, body: d.spend.body, refund });
        Ok(d)
    }

    /// The least nonce whose deposit of these terms has a body no landed block took in.
    pub fn deposit_nonce(&self, asset: u32, shares: u64, amount: u64, fee: u64) -> Result<u64, String> {
        if fee > shares {
            return Err("a deposit whose fee is more than it buys".into());
        }
        for n in 0.. {
            if !self.deposits_landed.contains(&self.build(&self.deposit_plan(asset, shares, amount, fee, n))?.spend.body) {
                return Ok(n);
            }
        }
        unreachable!()
    }

    /// The spend that takes in a deposit of this wallet's, rebuilt from the deposit's record (asset ‖ shares ‖ body ‖ amount, as the
    /// landing contract's `Deposited` event gives it), with each fee in `fees` and each nonce in `nonces`.
    pub fn find_deposit(&self, record: &[u8; DEPOSIT_LEN], fees: &[u64], nonces: Range<u64>, refund: [u8; 20]) -> Option<Draft> {
        let asset = asset_of(record[..32].try_into().unwrap())?;
        let word = |w: &[u8]| (w[..24] == [0u8; 24]).then(|| u64::from_be_bytes(w[24..32].try_into().unwrap()));
        let (shares, body, amount) = (word(&record[32..64]).filter(|s| *s > 0)?, &record[64..96], word(&record[96..128])?);
        for &fee in fees.iter().filter(|f| **f <= shares) {
            for n in nonces.clone() {
                let mut d = self.build(&self.deposit_plan(asset, shares, amount, fee, n)).ok()?;
                if d.spend.body[..] == *body {
                    d.deposit = Some(DepositCall { asset: asset_word(asset), shares, amount, body: d.spend.body, refund });
                    return Some(d);
                }
            }
        }
        None
    }

    fn deposit_plan(&self, asset: u32, dep: u64, amount: u64, fee: u64, nonce: u64) -> Plan {
        let me = self.address().clone();
        Plan { asset, inputs: vec![], outputs: [(me.clone(), dep - fee), (me, 0)], dep, exit: 0, fee, dest: Dest::None, amounts: [amount, 0], nonce }
    }

    /// Up to two unspent notes of `asset` worth at least `need`, and what is left over: the smallest note that covers it alone, else
    /// the two largest.
    fn select(&self, asset: u32, need: u64) -> Result<(Vec<usize>, u64), String> {
        let mut c: Vec<usize> = (0..self.notes.len()).filter(|&i| self.notes[i].asset == asset && self.notes[i].spent.is_none() && self.notes[i].value > 0).collect();
        let value = |i: usize| self.notes[i].value as u128;
        let pick = match c.iter().copied().filter(|&i| value(i) >= need as u128).min_by_key(|&i| value(i)) {
            Some(i) => vec![i],
            None => {
                c.sort_by_key(|&i| std::cmp::Reverse(value(i)));
                c.truncate(2);
                c
            }
        };
        let total: u128 = pick.iter().map(|&i| value(i)).sum();
        let change = total.checked_sub(need as u128).filter(|_| !pick.is_empty()).ok_or("not enough in two notes of the asset")?;
        Ok((pick, u64::try_from(change).map_err(|_| "change past u64")?))
    }

    /// The randomness of one spend: prf(spend key, "tacit-v2-spend" ‖ everything the spend does).
    fn spend_key(&self, p: &Plan) -> [u8; 32] {
        let mut intent = Vec::with_capacity(32 + 32 + 64 + 2 * (crate::keys::ADDRESS_LEN + 8) + 24 + 21 + 16 + 8);
        intent.extend_from_slice(&self.chain);
        intent.extend_from_slice(&asset_word(p.asset));
        for k in 0..2 {
            intent.extend_from_slice(&p.inputs.get(k).map_or([0u8; 32], |&i| self.notes[i].nullifier));
        }
        for (to, value) in &p.outputs {
            intent.extend(to.to_bytes());
            intent.extend_from_slice(&value.to_be_bytes());
        }
        for v in [p.dep, p.exit, p.fee] {
            intent.extend_from_slice(&v.to_be_bytes());
        }
        let mut dest = [0u8; 21];
        dest[..p.dest.to_bytes().len()].copy_from_slice(&p.dest.to_bytes());
        intent.extend_from_slice(&dest);
        for a in p.amounts {
            intent.extend_from_slice(&a.to_be_bytes());
        }
        intent.extend_from_slice(&p.nonce.to_be_bytes());
        prf(&self.keys.spend_key, b"tacit-v2-spend", &[&intent])
    }

    fn build(&self, p: &Plan) -> Result<Draft, String> {
        let k = self.spend_key(p);
        let asset = F::from_u32(p.asset);
        let mut memos: [Vec<u8>; 2] = Default::default();
        let mut outs: [Option<Output>; 2] = [None, None];
        for (slot, (to, value)) in p.outputs.iter().enumerate() {
            let (memo, s) = seal(to, *value, &prf(&k, b"tacit-v2-memo-entropy", &[&[slot as u8]]));
            memos[slot] = memo;
            outs[slot] = Some(Output { owner: to.owner(), rho: rho(&s), value: *value });
        }
        let inputs: [Option<Input>; 2] = [0, 1].map(|k| {
            p.inputs.get(k).map(|&i| {
                let n = &self.notes[i];
                Input { secret: self.keys.secret, rho: n.rho, value: n.value, index: n.position as u32, path: n.path }
            })
        });
        let root = if p.inputs.is_empty() { [F::ZERO; 8] } else { self.tree.root };
        let nf = [0, 1].map(|k| p.inputs.get(k).map_or([0u8; 32], |&i| self.notes[i].nullifier));
        let out = [0, 1].map(|k| outs[k].as_ref().map_or([F::ZERO; 8], |o| leaf(&o.owner, &o.rho, asset, o.value)));
        let mut spend = Spend { root: word_of(&root), body: [0u8; 32], asset: asset_word(p.asset), nf, out: out.map(|o| word_of(&o)), dep: p.dep, exit: p.exit, fee: p.fee };
        let data = SpendData { memo_hashes: [blk::memo_hash(&memos[0]), blk::memo_hash(&memos[1])], dest: p.dest, amounts: p.amounts, salt: prf(&k, b"tacit-v2-salt", &[]) };
        spend.body = blk::body_hash(&blk::body_bytes(&self.chain, &spend, &data));
        let statement = Statement {
            root,
            body: digest_of(&spend.body).expect("a body hash is eight KoalaBear elements"),
            asset,
            nf: nf.map(|w| digest_of(&w).expect("a nullifier the wallet worked out")),
            out,
            dep: p.dep,
            exit: p.exit,
            fee: p.fee,
        };
        let d = Draft { spend, data, memos, deposit: None, inputs, outputs: outs, statement };
        d.check()?;
        Ok(d)
    }
}
