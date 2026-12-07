//! Exodus: what a wallet sends once its chain is frozen (`TacitBlocksV2.freeze`), when every note leaves on its own with no proof
//! system.
//!
//! 1. `commit(c)`, at any time, before the freeze or after it: c = keccak256(abi.encode(lander, secret, to)), three 32-byte words,
//!    the landing contract's address, the spend secret (`word_of(secret)`) and the address the notes are to pay (`commitment`).
//! 2. `bind(secret, to)`, after the freeze, once the commitment is REVEAL_DELAY (1 hour) old: the contract works out the owner key
//!    (`owner_of(secret)`) and binds it to `to`.
//! 3. `exit(owner, notes)`, once the binding is BIND_SETTLE (1 day) old, for each unspent note worth anything: its opening, its
//!    position and its 32 siblings in the frozen note tree, and the frozen nullifier tree's record just below its nullifier, which
//!    shows the nullifier never entered (`NfLow`, from the node's `GET /exodus` or the wallet's own `NfTree`). Each pays its
//!    shares at the frozen pool's rate into `owed`, which `withdraw(asset, to)` pays out. One call carries at most EXITS_PER_CALL
//!    notes (each costs about 2.8 million gas; a transaction takes at most 2^24).
//!
//! Binding reveals the spend secret, which the seed's notes share on every TacitBlocks v2 deployment (one address serves them all):
//! from then on anyone can work out the nullifier of each of the wallet's notes on every one of them (its spends there are linked),
//! and can commit to bind its notes on any other deployment that freezes later. The earliest commitment revealed always holds a
//! binding, so a commitment made before the secret is out keeps every binding the owner's: `exodus_commit_calls` gives the `commit`
//! for every deployment the seed holds notes on, sent before binding on any. A copier who binds first somewhere (the owner's own
//! bind not yet sent) is overtaken whenever the owner binds; until then a note whose opening the copier knows (one it sent) could
//! pay it once that binding is BIND_SETTLE old, so the owner binds on each deployment once it freezes. `exodus_exit_calls` makes
//! exits only while the chain binds the wallet's notes to the wallet's own address: an exit pays whoever is bound.

use p3_field::PrimeField32;
use tacit_block_v2::nf_tree::{nf_absent, NfLow};
use tacit_block_v2::{Pool, State, ASSETS, VIRTUAL};
use tacit_spend_v2::relation::word_of;
use tacit_spend_v2::DEPTH;

use crate::boxes::keccak;
use crate::wallet::{Note, Wallet};

/// The most notes one `exit` call carries: each costs about 2.8 million gas, and a transaction takes at most 2^24.
pub const EXITS_PER_CALL: usize = 5;
/// `NfLow` as the wasm bindings take it: nullifier ‖ low value ‖ low next ‖ low index (u64 BE) ‖ low path (32 words).
pub const WITNESS_LEN: usize = 32 * 3 + 8 + 32 * 32;

const COMMIT: &str = "commit(bytes32)";
const BIND: &str = "bind(bytes32,address)";
const EXIT: &str = "exit(bytes32,(bytes32,uint256[3],uint256,uint256,bytes32[32],bytes32,bytes32,uint256,bytes32[32])[])";

/// What the frozen state says that every exit is checked against: the note root and count, the nullifier tree's root and record
/// count, and each asset's pool and shares (the bytes `freeze` took, the last landed state's, as the node's `GET /exodus` serves them).
#[derive(Clone, Debug, PartialEq)]
pub struct Frozen {
    pub note_root: [u8; 32],
    pub note_count: u64,
    pub nf_root: [u8; 32],
    pub nf_size: u64,
    pub pools: [Pool; ASSETS],
}

impl Frozen {
    pub fn from_state(bytes: &[u8]) -> Option<Frozen> {
        let s = State::from_bytes(bytes)?;
        Some(Frozen { note_root: s.notes.root, note_count: s.notes.len, nf_root: s.nf_root, nf_size: s.nf_size, pools: s.pools })
    }

    /// The value units a note of `value` shares of `asset` (1 to 4) pays at the frozen rate, as `exit` works it out before any
    /// shortfall: value × (pool + VIRTUAL) / (shares + VIRTUAL), rounded down.
    pub fn units(&self, asset: u32, value: u64) -> u64 {
        let a = asset as usize - 1;
        let p = &self.pools[a];
        (value as u128 * (p.pool as u128 + VIRTUAL[a]) / (p.shares as u128 + VIRTUAL[a])) as u64
    }
}

/// One note's exit, as `exit` takes it (`TacitBlocksV2.ExodusNote`).
#[derive(Clone, Debug, PartialEq)]
pub struct Exit {
    pub asset: u32,
    pub rho: [u32; 3],
    pub value: u64,
    pub position: u64,
    pub siblings: [[u8; 32]; DEPTH],
    pub nullifier: [u8; 32],
    pub low: NfLow,
}

fn word_u64(x: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&x.to_be_bytes());
    w
}

fn word_address(a: &[u8; 20]) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[12..].copy_from_slice(a);
    w
}

fn selector(sig: &str) -> [u8; 4] {
    keccak(&[sig.as_bytes()])[..4].try_into().unwrap()
}

impl Exit {
    /// The exit of note `n` with `low`, the record that shows its nullifier absent.
    pub fn of(n: &Note, low: NfLow) -> Exit {
        Exit {
            asset: n.asset,
            rho: n.rho.map(|r| r.as_canonical_u32()),
            value: n.value,
            position: n.position,
            siblings: n.path().map(|d| word_of(&d)),
            nullifier: n.nullifier,
            low,
        }
    }

    /// The note's ABI encoding: 73 words, every member static.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(73 * 32);
        b.extend_from_slice(&word_u64(self.asset as u64));
        for r in self.rho {
            b.extend_from_slice(&word_u64(r as u64));
        }
        b.extend_from_slice(&word_u64(self.value));
        b.extend_from_slice(&word_u64(self.position));
        for s in &self.siblings {
            b.extend_from_slice(s);
        }
        b.extend_from_slice(&self.low.value);
        b.extend_from_slice(&self.low.next);
        b.extend_from_slice(&word_u64(self.low.index));
        for s in &self.low.path {
            b.extend_from_slice(s);
        }
        b
    }
}

/// The commitment `commit` takes: keccak256(abi.encode(lander, secret, to)).
pub fn commitment(lander: &[u8; 20], secret: &[u8; 32], to: &[u8; 20]) -> [u8; 32] {
    keccak(&[&word_address(lander), secret, &word_address(to)])
}

pub fn commit_call(c: &[u8; 32]) -> Vec<u8> {
    [&selector(COMMIT)[..], c].concat()
}

pub fn bind_call(secret: &[u8; 32], to: &[u8; 20]) -> Vec<u8> {
    [&selector(BIND)[..], secret, &word_address(to)].concat()
}

/// `exit(owner, notes)`: the owner key, the array's offset (two words in), its length and each note.
pub fn exit_call(owner: &[u8; 32], notes: &[Exit]) -> Vec<u8> {
    let mut b = selector(EXIT).to_vec();
    b.extend_from_slice(owner);
    b.extend_from_slice(&word_u64(64));
    b.extend_from_slice(&word_u64(notes.len() as u64));
    for n in notes {
        b.extend_from_slice(&n.encode());
    }
    b
}

/// A witness from WITNESS_LEN bytes: the nullifier it is for, and the record.
pub fn witness_from_bytes(b: &[u8]) -> Option<([u8; 32], NfLow)> {
    if b.len() != WITNESS_LEN {
        return None;
    }
    let w = |at: usize| -> [u8; 32] { b[at..at + 32].try_into().unwrap() };
    let path = (0..32).map(|d| w(104 + 32 * d)).collect();
    Some((w(0), NfLow { value: w(32), next: w(64), index: u64::from_be_bytes(b[96..104].try_into().unwrap()), path }))
}

pub fn witness_to_bytes(nullifier: &[u8; 32], w: &NfLow) -> Vec<u8> {
    let mut b = Vec::with_capacity(WITNESS_LEN);
    b.extend_from_slice(nullifier);
    b.extend_from_slice(&w.value);
    b.extend_from_slice(&w.next);
    b.extend_from_slice(&w.index.to_be_bytes());
    for s in &w.path {
        b.extend_from_slice(s);
    }
    b
}

impl Wallet {
    /// The spend secret as `bind` takes it. Revealing it is final: see the module's note.
    pub fn exodus_secret(&self) -> [u8; 32] {
        word_of(&self.keys.secret)
    }

    /// The owner key every note of the wallet's names, which `exit` takes.
    pub fn exodus_owner(&self) -> [u8; 32] {
        word_of(&self.keys.owner)
    }

    /// The commitment to bind the wallet's notes to `to`, which must be an address a payout can leave (`Lander`): the wallet must
    /// be made for its landing contract (`Wallet::at`).
    pub fn exodus_commitment(&self, to: [u8; 20]) -> Result<[u8; 32], String> {
        self.payable(&to)?;
        let l = self.lander().ok_or("a wallet made for its landing contract (`Wallet::at`)")?;
        Ok(commitment(&l.lander, &self.exodus_secret(), &to))
    }

    pub fn exodus_commit_call(&self, to: [u8; 20]) -> Result<Vec<u8>, String> {
        Ok(commit_call(&self.exodus_commitment(to)?))
    }

    /// The `commit` call for each deployment the seed's notes are on, each to send to its landing contract: this wallet's first, then
    /// each of `elsewhere` (other TacitBlocks v2 deployments' landing contracts, each once). Send them all before binding on any:
    /// binding reveals the secret they share, and a commitment made after that comes too late. `commit` takes them while a chain is
    /// live as well as frozen, and a commitment reveals nothing.
    pub fn exodus_commit_calls(&self, to: [u8; 20], elsewhere: &[[u8; 20]]) -> Result<Vec<([u8; 20], Vec<u8>)>, String> {
        self.exodus_commitment(to)?;
        let mut landers = vec![self.lander().ok_or("a wallet made for its landing contract (`Wallet::at`)")?.lander];
        for l in elsewhere {
            if *l == to {
                return Err("the address to pay is a landing contract".into());
            }
            if *l != [0u8; 20] && !landers.contains(l) {
                landers.push(*l);
            }
        }
        let secret = self.exodus_secret();
        Ok(landers.into_iter().map(|l| (l, commit_call(&commitment(&l, &secret, &to)))).collect())
    }

    pub fn exodus_bind_call(&self, to: [u8; 20]) -> Result<Vec<u8>, String> {
        self.exodus_commitment(to)?;
        Ok(bind_call(&self.exodus_secret(), &to))
    }

    /// The wallet's notes an exodus pays out: unspent, worth something. Their nullifiers are what `low` is asked for.
    pub fn exodus_notes(&self) -> impl Iterator<Item = &Note> {
        self.notes().iter().filter(|n| n.spent.is_none() && n.value > 0)
    }

    /// Each unspent note's exit against the frozen state, `low` giving the nullifier tree's record below each note's nullifier. The
    /// wallet must have scanned exactly to the frozen state (its tree at the frozen root and count), and each record must show its
    /// nullifier absent from the frozen nullifier tree: a nullifier with no such record was spent in a block the wallet has not
    /// scanned.
    pub fn exodus_exits(&self, frozen: &Frozen, mut low: impl FnMut(&[u8; 32]) -> Option<NfLow>) -> Result<Vec<Exit>, String> {
        let tree = self.tree();
        if tree.len != frozen.note_count || word_of(&tree.root) != frozen.note_root {
            return Err(format!("the wallet's note tree ({} notes) is not the frozen one ({} notes)", tree.len, frozen.note_count));
        }
        let mut out = vec![];
        for n in self.exodus_notes() {
            let w = low(&n.nullifier).ok_or_else(|| format!("no record shows the nullifier of the note at {} absent: spent in a block not scanned?", n.position))?;
            if !nf_absent(&frozen.nf_root, frozen.nf_size, &n.nullifier, &w) {
                return Err(format!("the record given for the note at {} does not show its nullifier absent from the frozen tree", n.position));
            }
            out.push(Exit::of(n, w));
        }
        Ok(out)
    }

    /// The `exit` calls for `exits`, EXITS_PER_CALL notes each, made only while the chain binds the wallet's notes to `to`: `bound` is
    /// `bindings(owner).to` as read from the chain. An exit pays whoever is bound and the openings it carries are public once sent,
    /// so with another address bound (a copier's) the wallet sends its `bind` again first: its earlier commitment takes the binding
    /// back.
    pub fn exodus_exit_calls(&self, exits: &[Exit], bound: [u8; 20], to: [u8; 20]) -> Result<Vec<Vec<u8>>, String> {
        if bound == [0u8; 20] {
            return Err("the wallet's notes are not bound yet: send the bind call first".into());
        }
        if bound != to {
            return Err("the chain binds the wallet's notes to another address: send the bind call again (the earlier commitment takes the binding back) before any exit".into());
        }
        Ok(exits.chunks(EXITS_PER_CALL).map(|c| exit_call(&self.exodus_owner(), c)).collect())
    }
}
