//! A wallet on one chain: its keys, the note tree's frontier, the notes it owns with their paths, and the spends it builds.
//!
//! Scanning (`Wallet::scan`) takes each landed block's published lists in order: it opens every memo, and where one opens, recomputes
//! the leaf for each asset with the wallet's owner key, the memo's value and the rho its shared secret gives; a match at output i is
//! a note of that asset at the tree's length before the block plus i. Each note's nullifier is `nullifier(nk, position)`; a note
//! is spent when its nullifier is published. The keys are the seed's for the wallet's deployment (`Keys::for_chain`), and everything
//! scanning keeps follows from them and the published lists, so a wallet restored from the seed, the deployment's chain id and its
//! landing contract reaches the same state.
//!
//! Building (`Wallet::send`, `Wallet::exit`, `Wallet::deposit`): every spend has two outputs, each with a memo sealed the same way
//! (change and a zero-value note to oneself included), so no output says what it is. A spend's salt and memo randomness derive from
//! the spend key and everything the spend does:
//!
//! ```text
//! k        = prf(spend key, "tacit-v2-spend" ‖ chain ‖ asset ‖ input nullifiers ‖ (address ‖ value) per output ‖ deposit ‖ exit ‖ fee
//!                ‖ destination ‖ amounts ‖ nonce)
//! salt     = prf(k, "tacit-v2-salt")
//! entropy  = prf(k, "tacit-v2-memo-entropy" ‖ output's place in the plan)
//! flip     = prf(k, "tacit-v2-slots")[0] & 1
//! ```
//!
//! An output's place in the plan (the payment first, then the change) is its slot XOR flip, so a slot's position says nothing of
//! which output is which.
//!
//! so building one spend twice gives the same spend, byte for byte, and two different spends never share a memo's randomness. A
//! deposit names its spend's body hash before the spend lands; its nonce makes each deposit's body new, and `Wallet::find_deposit`
//! rebuilds the spend from the deposit's record.

use std::collections::{HashMap, HashSet};
use std::ops::Range;

use p3_field::PrimeCharacteristicRing;
use tacit_block_v2::{self as blk, BlockData, Dest, Spend, SpendData, SpendIn, DEPOSIT_LEN, MEMO_LEN};
use tacit_spend_v2::relation::{digest_of, word_of};
use tacit_spend_v2::{bind_hash, check, leaf, nullifier, Digest, Input, Output, Statement, DEPTH, F, RHO};

use crate::boxes::{sign, BoxComplete, BoxReclaim, BoxRef, BoxesContract};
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
    pub rho: [F; RHO],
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

    /// `prove`, made again until the payload is at most `limit` bytes, `attempts` times at most. A proof's size follows its own randomness
    /// (the paths its queries share), so a few in ten thousand do not fit the landing contract's queue (`tacit_block_v2::MAX_FORCED_LEN`)
    /// and another proof of the same spend does. Use it for a spend that must stay one its owner can force.
    #[cfg(feature = "prove")]
    pub fn prove_fitting(&self, limit: usize, attempts: u32) -> Result<Built, String> {
        fitting(limit, attempts, || self.prove())
    }

    /// The spend with `proof`.
    pub fn finish(&self, proof: Vec<u8>) -> Built {
        let payload = blk::forced_payload(&self.spend, &proof, [&self.memos[0], &self.memos[1]], &self.data);
        Built { spend: SpendIn { publics: self.spend.publics(), proof, data: self.data.clone() }, memos: self.memos.clone(), payload, deposit: self.deposit }
    }
}

/// The first of up to `attempts` proven spends whose payload is at most `limit` bytes; never a longer one.
#[cfg(any(feature = "prove", test))]
pub(crate) fn fitting(limit: usize, attempts: u32, mut prove: impl FnMut() -> Result<Built, String>) -> Result<Built, String> {
    let mut sizes = vec![];
    for _ in 0..attempts {
        let built = prove()?;
        if built.payload.len() <= limit {
            return Ok(built);
        }
        sizes.push(built.payload.len());
    }
    Err(format!("no proof in {attempts} fits {limit} bytes: {sizes:?}"))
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

/// The contracts a wallet is made for (`Wallet::at`): the landing contract on its chain, and the addresses beside it that none of the
/// wallet's exits, refunds or reclaims pays, because what reaches them stays there: the landing contract (which pays nothing out
/// to itself), the tokens it holds (TAC, the TAC it switches to, DAI, wstETH: an exit credited to one is never withdrawn, a refund
/// to one is refused) and the boxes contract, which moves only what its boxes hold.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Lander {
    pub chain_id: u64,
    pub lander: [u8; 20],
    pub tac: [u8; 20],
    /// Where `switchTac` puts the TAC it makes: the landing contract's `SWITCHED_TAC` (CREATE2 under the salt fixed when it was
    /// deployed), known before the switch, read from the chain.
    pub switched_tac: [u8; 20],
    pub dai: [u8; 20],
    pub wsteth: [u8; 20],
    /// The boxes contract and its `BOX_CODE_HASH`.
    pub boxes: [u8; 20],
    pub box_code_hash: [u8; 32],
}

impl Lander {
    pub fn boxes_contract(&self) -> BoxesContract {
        BoxesContract { chain_id: self.chain_id, address: self.boxes, code_hash: self.box_code_hash }
    }

    /// What `to` is, when it is one of the addresses nothing should be paid to.
    fn dead_end(&self, to: &[u8; 20]) -> Option<&'static str> {
        [
            (self.lander, "the landing contract, which pays nothing out to itself"),
            (self.tac, "TAC, a token the landing contract holds"),
            (self.switched_tac, "the switched TAC, a token the landing contract holds"),
            (self.dai, "DAI, a token the landing contract holds"),
            (self.wsteth, "wstETH, a token the landing contract holds"),
            (self.boxes, "the boxes contract, which moves only what its boxes hold"),
        ]
        .into_iter()
        .find(|(a, _)| a == to)
        .map(|(_, what)| what)
    }
}

pub struct Wallet {
    pub keys: Keys,
    /// The chain's binding (`chain_binding`), which every spend's body carries.
    pub chain: [u8; 32],
    /// The contracts the wallet was made for (`Wallet::at`), none of which an exit, refund or reclaim of the wallet's pays.
    lander: Option<Lander>,
    tree: Tree,
    notes: Vec<Note>,
    by_nullifier: HashMap<[u8; 32], usize>,
    /// The body hashes of the deposits landed blocks took in, and of those the landing contract holds pending.
    deposits_landed: HashSet<[u8; 32]>,
    deposits_pending: HashSet<[u8; 32]>,
    /// The next deposit nonce and the next box index to hand out: counters that only rise, which a wallet keeps (`counters`) and a
    /// restored one rebuilds (`recover`), so no two deposits it hands out share a body.
    next_nonce: u64,
    next_box: u32,
    height: u64,
}

impl Wallet {
    /// A wallet for the chain bound to `chain` that has scanned no block, with the seed's keys for that deployment (`Keys::for_chain`).
    pub fn new(seed: &[u8; 32], chain: [u8; 32]) -> Wallet {
        Wallet {
            keys: Keys::for_chain(seed, &chain),
            chain,
            lander: None,
            tree: Tree::default(),
            notes: vec![],
            by_nullifier: HashMap::new(),
            deposits_landed: HashSet::new(),
            deposits_pending: HashSet::new(),
            next_nonce: 0,
            next_box: 0,
            height: 0,
        }
    }

    /// A wallet for the landing contract `l.lander` on chain `l.chain_id` that has scanned no block. None of its exits, deposit
    /// refunds or box reclaims pays the contract, a token it holds or the boxes contract (`Lander`).
    pub fn at(seed: &[u8; 32], l: &Lander) -> Wallet {
        Wallet { lander: Some(*l), ..Wallet::new(seed, blk::chain_binding(l.chain_id, &l.lander)) }
    }

    /// The contracts the wallet was made for, when it was (`Wallet::at`).
    pub fn lander(&self) -> Option<&Lander> {
        self.lander.as_ref()
    }

    /// Whether the wallet's spends may pay `to` on Ethereum: an address, and none of those `Lander` names.
    pub(crate) fn payable(&self, to: &[u8; 20]) -> Result<(), String> {
        if *to == [0u8; 20] {
            return Err("the zero address".into());
        }
        match self.lander.and_then(|l| l.dead_end(to)) {
            Some(what) => Err(what.into()),
            None => Ok(()),
        }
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
            let nf = word_of(&nullifier(&self.keys.nk, position as u32));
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

    /// Opens the new notes a leader is holding before a block lands without changing the wallet's tree. This is only a preview for the
    /// recipient's UI; the notes become real and spendable only after `scan` sees their landed block.
    pub fn pending_notes(&self, leaves: &[[u8; 32]], memos: &[Vec<u8>]) -> Result<Vec<(u32, u64)>, String> {
        if memos.len() != leaves.len() {
            return Err(format!("{} memos for {} leaves", memos.len(), leaves.len()));
        }
        let leaves = leaves.iter().map(|w| digest_of(w).ok_or("a leaf that is not eight KoalaBear elements")).collect::<Result<Vec<Digest>, _>>()?;
        let mut found = vec![];
        for (lf, memo) in leaves.iter().zip(memos) {
            let Some(o) = open(&self.keys, memo) else { continue };
            let rho = o.rho();
            if let Some(asset) = ASSETS.into_iter().find(|a| leaf(&self.keys.owner, &rho, F::from_u32(*a), o.value) == *lf) {
                found.push((asset, o.value));
            }
        }
        Ok(found)
    }

    /// Sends `value` shares of the terms' asset to `to`, paying `fee` shares (at least the asset's least, the rest a tip): up to two
    /// of the wallet's notes in, the payment and the change out.
    pub fn send(&self, terms: &Terms, to: &Address, value: u64, fee: u64) -> Result<Draft, String> {
        let asset = terms.asset;
        if to.deployment() != self.address().deployment() {
            return Err("a payment to an address of another v2 deployment: ask the recipient for their address on this one".into());
        }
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

    /// Moves `shares` of the terms' asset to the successor chain at `to`, as `note` there (the successor's own format, which the
    /// successor's wallet makes and this chain never reads): paid out as an exit would be, less the same exit fee, but the block shows
    /// only the move's item, which hides the note and the amount, and the successor's total for the asset. Name only the successor
    /// the landing contract records (`successor`). The change and a zero-value note come back to the wallet.
    pub fn migrate(&self, terms: &Terms, to: [u8; 20], note: [u8; 32], shares: u64, fee: u64) -> Result<Draft, String> {
        let asset = terms.asset;
        terms.tip(fee, true)?;
        self.payable(&to).map_err(|e| format!("a move to {e}"))?;
        let paid = terms.paid_out(shares);
        if shares == 0 || paid == 0 {
            return Err("a move that pays out nothing".into());
        }
        let need = shares.checked_add(fee).ok_or("the move and its fee overflow")?;
        let (inputs, change) = self.select(asset, need)?;
        let me = self.address().clone();
        self.build(&Plan { asset, inputs, outputs: [(me.clone(), change), (me, 0)], dep: 0, exit: shares, fee, dest: Dest::Move { to, note }, amounts: [0, paid], nonce: 0 })
    }

    /// Deposits `amount` units of the terms' asset for `shares`, less `fee` shares (all of it a tip: a deposit alone has no least),
    /// into a note to the wallet beside a zero-value one; `refund` (an address `Lander` does not name) gets the deposit back if no
    /// block takes it in. `nonce` makes the spend's body new (`take_nonce`); the landing contract refuses a second deposit of a body
    /// still pending, and a block never takes in a body twice.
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

    /// Hands out the nonce for a deposit of these terms: the counter's next, past any whose body a landed block took in or the
    /// landing contract holds pending, and moves the counter past it. A nonce is handed out once, so two deposits prepared before
    /// either lands never share a body (the second would be a deposit no block can take in).
    pub fn take_nonce(&mut self, asset: u32, shares: u64, amount: u64, fee: u64) -> Result<u64, String> {
        if fee > shares {
            return Err("a deposit whose fee is more than it buys".into());
        }
        let mut n = self.next_nonce;
        loop {
            let body = self.build(&self.deposit_plan(asset, shares, amount, fee, n))?.spend.body;
            if !self.deposits_landed.contains(&body) && !self.deposits_pending.contains(&body) {
                break;
            }
            n += 1;
        }
        self.next_nonce = n + 1;
        Ok(n)
    }

    /// The counters a wallet keeps between sessions: the next deposit nonce and the next box index.
    pub fn counters(&self) -> (u64, u32) {
        (self.next_nonce, self.next_box)
    }

    /// Takes back counters `counters` gave; they only rise.
    pub fn restore_counters(&mut self, nonce: u64, next_box: u32) {
        self.next_nonce = self.next_nonce.max(nonce);
        self.next_box = self.next_box.max(next_box);
    }

    /// A deposit the landing contract holds pending (its record, as its `Deposited` event gives it): no nonce whose body it names is
    /// handed out.
    pub fn pending(&mut self, record: &[u8; DEPOSIT_LEN]) {
        self.deposits_pending.insert(record[64..96].try_into().unwrap());
    }

    /// What a wallet restored from its seed rebuilds of what it handed out: `pending` gives every deposit the landing contract holds
    /// pending (each one's record), `fees` the fees the wallet makes deposits with, `refund` whom their spends name for a refund,
    /// and `funded(b)` whether box `b` holds anything or was ever used. Returns the spends of the pending deposits that are the
    /// wallet's (`find_deposit`, over the nonces up to `gap` past the highest found) and, for a wallet made for its landing contract,
    /// the boxes found (`find_boxes`); the nonce counter moves `gap` past the highest nonce found, so a deposit handed out but not
    /// yet sent keeps its body to itself.
    pub fn recover(&mut self, pending: &[[u8; DEPOSIT_LEN]], fees: &[u64], refund: [u8; 20], gap: u32, funded: impl FnMut(&BoxRef) -> bool) -> Result<(Vec<Draft>, Vec<BoxRef>), String> {
        for r in pending {
            self.pending(r);
        }
        let (mut found, mut rest) = (vec![], pending.to_vec());
        let (mut searched, mut upto, mut next) = (0u64, gap as u64, 0u64);
        while searched < upto && !rest.is_empty() {
            let nonces = searched..upto;
            searched = upto;
            rest.retain(|r| match self.locate(r, fees, nonces.clone()) {
                Some((fee, n)) => {
                    upto = upto.max(n + 1 + gap as u64);
                    next = next.max(n + 1);
                    found.push(self.deposit_of(r, fee, n, refund).expect("a deposit just located"));
                    false
                }
                None => true,
            });
        }
        self.next_nonce = self.next_nonce.max(next + gap as u64);
        let boxes = if self.lander.is_some() { self.find_boxes(gap, funded)? } else { vec![] };
        Ok((found, boxes))
    }

    /// The spend that takes in a deposit of this wallet's, rebuilt from the deposit's record (asset ‖ shares ‖ body ‖ amount, as the
    /// landing contract's `Deposited` event gives it), with each fee in `fees` and each nonce in `nonces`.
    pub fn find_deposit(&self, record: &[u8; DEPOSIT_LEN], fees: &[u64], nonces: Range<u64>, refund: [u8; 20]) -> Option<Draft> {
        let (fee, n) = self.locate(record, fees, nonces)?;
        self.deposit_of(record, fee, n, refund)
    }

    /// The fee and nonce of the wallet's deposit `record` names, among `fees` and `nonces`.
    fn locate(&self, record: &[u8; DEPOSIT_LEN], fees: &[u64], nonces: Range<u64>) -> Option<(u64, u64)> {
        let (asset, shares, body, amount) = Self::record_parts(record)?;
        for &fee in fees.iter().filter(|f| **f <= shares) {
            for n in nonces.clone() {
                if self.build(&self.deposit_plan(asset, shares, amount, fee, n)).ok()?.spend.body == body {
                    return Some((fee, n));
                }
            }
        }
        None
    }

    fn deposit_of(&self, record: &[u8; DEPOSIT_LEN], fee: u64, nonce: u64, refund: [u8; 20]) -> Option<Draft> {
        let (asset, shares, _, amount) = Self::record_parts(record)?;
        let mut d = self.build(&self.deposit_plan(asset, shares, amount, fee, nonce)).ok()?;
        d.deposit = Some(DepositCall { asset: asset_word(asset), shares, amount, body: d.spend.body, refund });
        Some(d)
    }

    /// A deposit record's asset, shares, body and amount.
    fn record_parts(record: &[u8; DEPOSIT_LEN]) -> Option<(u32, u64, [u8; 32], u64)> {
        let asset = asset_of(record[..32].try_into().unwrap())?;
        let word = |w: &[u8]| (w[..24] == [0u8; 24]).then(|| u64::from_be_bytes(w[24..32].try_into().unwrap()));
        Some((asset, word(&record[32..64]).filter(|s| *s > 0)?, record[64..96].try_into().unwrap(), word(&record[96..128])?))
    }

    // ──────────────────── deposit boxes ────────────────────

    fn boxes_contract(&self) -> Result<BoxesContract, String> {
        self.lander.map(|l| l.boxes_contract()).ok_or_else(|| "only a wallet made for its landing contract (`Wallet::at`) has boxes".into())
    }

    /// The wallet's box `index` of `asset`: its owner (the address of the key the seed gives for the index) and its address.
    pub fn box_at(&self, index: u32, asset: u32) -> Result<BoxRef, String> {
        if !ASSETS.contains(&asset) {
            return Err("an asset the chain does not hold".into());
        }
        let owner = crate::boxes::eth_address(self.keys.box_root.key(index).verifying_key());
        Ok(BoxRef { index, asset, owner, address: self.boxes_contract()?.box_of(&asset_word(asset), &owner) })
    }

    /// A new box of `asset`, at the next index; anything paid to its address is the wallet's to complete or reclaim.
    pub fn new_box(&mut self, asset: u32) -> Result<BoxRef, String> {
        let b = self.box_at(self.next_box, asset)?;
        self.next_box += 1;
        Ok(b)
    }

    /// The wallet's boxes that `funded` says hold anything or were used, found by deriving them index by index in every asset until
    /// `gap` indices in a row have none; the box counter moves past the last index found.
    pub fn find_boxes(&mut self, gap: u32, mut funded: impl FnMut(&BoxRef) -> bool) -> Result<Vec<BoxRef>, String> {
        let (mut found, mut unused, mut index) = (vec![], 0, 0u32);
        while unused < gap {
            let mut used = false;
            for asset in ASSETS {
                let b = self.box_at(index, asset)?;
                if funded(&b) {
                    found.push(b);
                    used = true;
                }
            }
            if used {
                unused = 0;
                self.next_box = self.next_box.max(index + 1);
            } else {
                unused += 1;
            }
            index = index.checked_add(1).ok_or("the last box index")?;
        }
        Ok(found)
    }

    /// Completes box `b` into a deposit of `amount` units for `shares`, less `fee` shares, at a nonce `take_nonce` hands out: the
    /// deposit's spend and the call, signed by the box's owner and good until `valid_until` (unix seconds). `refund` gets the
    /// deposit back if no block takes it in, and may queue its spend (`force`). The box pays `tip` base units of the asset's token
    /// (1e-18 of a token) to `tip_to`, or to whoever sends the call when `tip_to` is zero, so it must hold `amount` × 1e10 + `tip`.
    #[allow(clippy::too_many_arguments)]
    pub fn complete_box(&mut self, b: &BoxRef, terms: &Terms, shares: u64, amount: u64, fee: u64, refund: [u8; 20], tip: u128, tip_to: [u8; 20], valid_until: u64, epoch: u64) -> Result<(Draft, BoxComplete), String> {
        if terms.asset != b.asset {
            return Err("terms of another asset than the box's".into());
        }
        let contract = self.boxes_contract()?;
        self.payable(&refund).map_err(|e| format!("a deposit refunded to {e}"))?;
        if tip_to != [0u8; 20] {
            self.payable(&tip_to).map_err(|e| format!("a tip to {e}"))?;
        }
        let nonce = self.take_nonce(b.asset, shares, amount, fee)?;
        let d = self.deposit(terms, shares, amount, fee, nonce, refund)?;
        let mut call = BoxComplete { asset: asset_word(b.asset), owner: b.owner, shares, amount, body: d.spend.body, refund, tip, tip_to, valid_until, epoch, signature: [0; 65] };
        call.signature = sign(&self.keys.box_root.key(b.index), &contract.complete_digest(&call));
        Ok((d, call))
    }

    /// Reclaims box `b`'s whole balance of `token` (zero: ETH) to `to`, signed by the box's owner and good until `valid_until`.
    pub fn reclaim_box(&self, b: &BoxRef, token: [u8; 20], to: [u8; 20], valid_until: u64, epoch: u64) -> Result<BoxReclaim, String> {
        let contract = self.boxes_contract()?;
        self.payable(&to).map_err(|e| format!("a reclaim to {e}"))?;
        let mut call = BoxReclaim { asset: asset_word(b.asset), owner: b.owner, token, to, valid_until, epoch, signature: [0; 65] };
        call.signature = sign(&self.keys.box_root.key(b.index), &contract.reclaim_digest(&call));
        Ok(call)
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
        // the destination padded to 21 bytes (a move's 53 are longer; its tag byte keeps it apart from the others)
        let d = p.dest.to_bytes();
        let mut dest = vec![0u8; d.len().max(21)];
        dest[..d.len()].copy_from_slice(&d);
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
        // each output's slot: its place in the plan, flipped or not by the spend's own randomness
        let flip = (prf(&k, b"tacit-v2-slots", &[])[0] & 1) as usize;
        for (place, (to, value)) in p.outputs.iter().enumerate() {
            let slot = place ^ flip;
            let (memo, s) = seal(to, *value, &prf(&k, b"tacit-v2-memo-entropy", &[&[place as u8]]));
            memos[slot] = memo;
            outs[slot] = Some(Output { owner: to.owner(), rho: rho(&s), value: *value });
        }
        let inputs: [Option<Input>; 2] = [0, 1].map(|k| {
            p.inputs.get(k).map(|&i| {
                let n = &self.notes[i];
                Input { spend: self.keys.secret, bind_hash: bind_hash(&self.keys.bind), rho: n.rho, value: n.value, index: n.position as u32, path: n.path }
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
