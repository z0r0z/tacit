//! Exodus: what a wallet sends once its chain is frozen (`TacitBlocksV2.freeze`), when every note leaves on its own with no proof
//! system.
//!
//! 1. `commit(c)`, at any time, before the freeze or after it: c = keccak256(abi.encode(chainid, lander, bind, nk, to)), five
//!    32-byte words, the chain id, the landing contract's address, the bind key, the nullifier key (`word_of` each) and the address the notes
//!    are to pay (`commitment`).
//! 2. `bind(bind, nk, to)`, after the freeze, once the commitment is REVEAL_DELAY (1 hour) old: the contract works out the owner
//!    key (`owner_from(bind_hash(bind), nk)`) and binds it to `to`.
//! 3. `exit(owner, notes)`, once the binding is BIND_SETTLE (1 day) old, for each unspent note worth anything: its opening, its
//!    position and its 32 siblings in the frozen note tree, and the frozen nullifier tree's record just below its nullifier, which
//!    shows the nullifier never entered (`NfLow`, from the node's `GET /exodus` or the wallet's own `NfTree`). Each pays its
//!    shares at the frozen pool's rate into `owed`, which `withdraw(asset, to)` pays out. One call carries at most EXITS_PER_CALL
//!    notes (each costs about 2.7 million gas; a transaction takes at most 2^24).
//!
//! Binding reveals the bind key and the nullifier key, which the seed's notes share on every TacitBlocks v2 deployment (one address
//! serves them all). Neither spends a note anywhere: a spend proves knowledge of the spend secret, which never leaves the wallet,
//! and the nullifier key is only its hash. But from then on anyone can work out the nullifier of each of the wallet's notes on every
//! deployment (its spends there are linked), and can commit to bind its notes on any other deployment that freezes later. The earliest commitment revealed always holds a
//! binding, so a commitment made before the keys are out keeps every binding the owner's: `exodus_commit_calls` gives the `commit`
//! for every deployment the seed holds notes on (chain id and landing contract), and `exodus_bind_call` refuses until each chain
//! shows its commitment mined in a block before the one read. A deployment with no such commitment (one left out, or one the seed's
//! notes reach only after it has bound) is lost to the first copier to commit there. A copier who binds first somewhere (the owner's own
//! bind not yet sent) is overtaken whenever the owner binds; until then a note whose opening the copier knows (one it sent) could
//! pay it once that binding is BIND_SETTLE old, so the owner binds on each deployment once it freezes. `exodus_exit_calls` makes
//! exits only while the chain binds the wallet's notes to the wallet's own address: an exit pays whoever is bound.

use p3_field::PrimeField32;
use tacit_block_v2::nf_tree::{nf_absent, NfLow};
use tacit_block_v2::{Pool, State, ASSETS, VIRTUAL};
use tacit_spend_v2::relation::word_of;
use tacit_spend_v2::{DEPTH, RHO};

use crate::boxes::keccak;
use crate::wallet::{Note, Wallet};

/// The most notes one `exit` call carries: each costs about 2.7 million gas, and a transaction takes at most 2^24.
pub const EXITS_PER_CALL: usize = 5;
/// `NfLow` as the wasm bindings take it: nullifier ‖ low value ‖ low next ‖ low index (u64 BE) ‖ low path (32 words).
pub const WITNESS_LEN: usize = 32 * 3 + 8 + 32 * 32;
/// The contract's REVEAL_DELAY: `bind` takes a commitment at least this old (seconds).
pub const REVEAL_DELAY: u64 = 3_600;

/// A TacitBlocks v2 deployment the seed's notes may be on: its chain id and its landing contract. One CREATE3 address on two chains
/// is two deployments.
pub type Deployment = (u64, [u8; 20]);

/// Another deployment the seed's notes are on, with the addresses its `bind` refuses a payout to (it refuses zero, the landing
/// contract itself and the tokens it holds: TAC before and after a switch, DAI and wstETH): they differ from this deployment's, so a
/// payout fit for one chain may be refused on another, and a commitment to it would be made and counted ready with no `bind` ever
/// able to use it. A deployment is not accepted without them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Elsewhere {
    pub chain_id: u64,
    pub lander: [u8; 20],
    pub tac: [u8; 20],
    pub switched_tac: [u8; 20],
    pub dai: [u8; 20],
    pub wsteth: [u8; 20],
}

impl Elsewhere {
    pub fn deployment(&self) -> Deployment {
        (self.chain_id, self.lander)
    }

    /// Why that chain's `bind` refuses `to`, when it does.
    fn refuses(&self, to: &[u8; 20]) -> Option<&'static str> {
        [
            (self.lander, "a landing contract"),
            (self.tac, "TAC, a token a landing contract holds"),
            (self.switched_tac, "the switched TAC, a token a landing contract holds"),
            (self.dai, "DAI, a token a landing contract holds"),
            (self.wsteth, "wstETH, a token a landing contract holds"),
        ]
        .into_iter()
        .find(|(a, _)| a == to)
        .map(|(_, what)| what)
    }
}

/// What one deployment says of the wallet's commitment there, all read at one block that chain has settled (some confirmations,
/// never a pending block, so a reorganisation cannot take the commitment back).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct CommitRead {
    pub chain_id: u64,
    pub lander: [u8; 20],
    /// `commits(c)`, c the commitment for this deployment (`commitment(chain_id, lander, bind, nk, to)`): when it was made, 0 if never
    pub committed: u64,
    /// the time of the block read
    pub now: u64,
    /// `frozen()` at that block
    pub frozen: bool,
}

const COMMIT: &str = "commit(bytes32)";
const BIND: &str = "bind(bytes32,bytes32,address)";
const EXIT: &str = "exit(bytes32,(bytes32,uint256[6],uint256,uint256,bytes32[32],bytes32,bytes32,uint256,bytes32[32])[])";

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
    pub rho: [u32; RHO],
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

    /// The note's ABI encoding: 76 words, every member static.
    pub fn encode(&self) -> Vec<u8> {
        let mut b = Vec::with_capacity(76 * 32);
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

/// The commitment `commit` takes: keccak256(abi.encode(chainid, lander, bind, nk, to)). The chain id keeps a copy of a deployment at one
/// address on another chain from taking the place of the owner's commitment there.
pub fn commitment(chain_id: u64, lander: &[u8; 20], bind: &[u8; 32], nk: &[u8; 32], to: &[u8; 20]) -> [u8; 32] {
    keccak(&[&word_u64(chain_id), &word_address(lander), bind, nk, &word_address(to)])
}

pub fn commit_call(c: &[u8; 32]) -> Vec<u8> {
    [&selector(COMMIT)[..], c].concat()
}

pub fn bind_call(bind: &[u8; 32], nk: &[u8; 32], to: &[u8; 20]) -> Vec<u8> {
    [&selector(BIND)[..], bind, nk, &word_address(to)].concat()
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
    /// The bind key and the nullifier key, as `bind` takes them. Revealing them spends nothing but links the seed's spends on every
    /// deployment, and is final: see the module's note. The spend secret is never revealed.
    pub fn exodus_keys(&self) -> ([u8; 32], [u8; 32]) {
        (word_of(&self.keys.bind), word_of(&self.keys.nk))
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
        let (bind, nk) = self.exodus_keys();
        Ok(commitment(l.chain_id, &l.lander, &bind, &nk, &to))
    }

    pub fn exodus_commit_call(&self, to: [u8; 20]) -> Result<Vec<u8>, String> {
        Ok(commit_call(&self.exodus_commitment(to)?))
    }

    /// Every deployment the seed's notes are on: this wallet's first, then each of `elsewhere` (other TacitBlocks v2 deployments,
    /// chain id and landing contract, which may share this one's address on another chain) once. A zero landing contract is skipped.
    pub fn exodus_deployments(&self, to: [u8; 20], elsewhere: &[Elsewhere]) -> Result<Vec<Deployment>, String> {
        self.exodus_commitment(to)?;
        let l = self.lander().ok_or("a wallet made for its landing contract (`Wallet::at`)")?;
        let mut out = vec![(l.chain_id, l.lander)];
        for e in elsewhere {
            if e.lander == [0u8; 20] {
                continue;
            }
            if e.chain_id == 0 {
                return Err("a deployment with no chain id".into());
            }
            // the payout must be one every deployment's `bind` takes: checked here, before a commitment is made on any chain and
            // again before the first key is revealed (`exodus_bind_call` asks for the deployments too)
            if let Some(what) = e.refuses(&to) {
                return Err(format!("the address to pay is {what} on chain {}, whose `bind` refuses it", e.chain_id));
            }
            if !out.contains(&e.deployment()) {
                out.push(e.deployment());
            }
        }
        Ok(out)
    }

    /// The `commit` call for each of `exodus_deployments(to, elsewhere)`, each to send on its own chain to its landing contract.
    /// Every one must be mined, on a block its chain has settled, before binding on any (`exodus_bind_call` checks it): binding
    /// reveals the keys they share, and a commitment made after that, or tied in time with a copier's, comes too late. `commit`
    /// takes them while a chain is live as well as frozen, and a commitment reveals nothing.
    pub fn exodus_commit_calls(&self, to: [u8; 20], elsewhere: &[Elsewhere]) -> Result<Vec<(Deployment, Vec<u8>)>, String> {
        let (bind, nk) = self.exodus_keys();
        Ok(self.exodus_deployments(to, elsewhere)?.into_iter().map(|d| (d, commit_call(&commitment(d.0, &d.1, &bind, &nk, &to)))).collect())
    }

    /// The `bind` call, which reveals the bind key and the nullifier key, made only once `reads` (one `CommitRead` for each of
    /// `exodus_deployments(to, elsewhere)`) show every deployment holding the wallet's commitment from a time before the block read,
    /// and this wallet's own chain frozen with its commitment REVEAL_DELAY old. A copier commits only once it has seen the keys, in
    /// a block after the one read: so each commitment is strictly earlier than any copier's, and holds the binding on its chain
    /// whenever that chain freezes. A commitment timed like the block read could tie with a copier's on a chain whose blocks share a
    /// time, and a tie keeps whoever binds first: the wallet waits for a later block.
    pub fn exodus_bind_call(&self, to: [u8; 20], elsewhere: &[Elsewhere], reads: &[CommitRead]) -> Result<Vec<u8>, String> {
        let at = |(chain, lander): Deployment| format!("the landing contract 0x{} on chain {chain}", crate::hex(&lander));
        for (i, d) in self.exodus_deployments(to, elsewhere)?.into_iter().enumerate() {
            let r = reads.iter().find(|r| (r.chain_id, r.lander) == d).ok_or_else(|| format!("no reading of the commitment at {}", at(d)))?;
            if r.committed == 0 {
                return Err(format!("the commit call to {} is not mined in the block read: send it and bind once it has settled", at(d)));
            }
            if r.committed >= r.now {
                return Err(format!("the commitment at {} is timed like the block read: bind once a later block has settled", at(d)));
            }
            if i == 0 && !r.frozen {
                return Err("the chain is not frozen: binding would reveal the nullifier key, linking its spends, while its notes can still be spent".into());
            }
            if i == 0 && r.now < r.committed + REVEAL_DELAY {
                return Err(format!("the commitment is not REVEAL_DELAY old yet: bind at {} or after", r.committed + REVEAL_DELAY));
            }
        }
        let (bind, nk) = self.exodus_keys();
        Ok(bind_call(&bind, &nk, &to))
    }

    /// The wallet's notes an exodus asks the chain about: every one worth something, whatever a node's nullifier lists said (a lying
    /// node could mark a note spent). Their nullifiers are what `low` is asked for; only the frozen tree says which are spent.
    pub fn exodus_notes(&self) -> impl Iterator<Item = &Note> {
        self.notes().iter().filter(|n| n.value > 0)
    }

    /// Each unspent note's exit against the frozen state, `low` giving the nullifier tree's record below each note's nullifier. The
    /// wallet must have scanned exactly to the frozen state (its tree at the frozen root and count), and each record must show its
    /// nullifier absent from the frozen nullifier tree. A note with no record, or a record that does not show its nullifier absent, is
    /// left out: its nullifier is in the frozen tree, so the chain spent it (a bad record cannot make a note exit, only skip one).
    pub fn exodus_exits(&self, frozen: &Frozen, mut low: impl FnMut(&[u8; 32]) -> Option<NfLow>) -> Result<Vec<Exit>, String> {
        let tree = self.tree();
        if tree.len != frozen.note_count || word_of(&tree.root) != frozen.note_root {
            return Err(format!("the wallet's note tree ({} notes) is not the frozen one ({} notes)", tree.len, frozen.note_count));
        }
        let mut out = vec![];
        for n in self.exodus_notes() {
            let Some(w) = low(&n.nullifier) else { continue };
            if !nf_absent(&frozen.nf_root, frozen.nf_size, &n.nullifier, &w) {
                continue;
            }
            out.push(Exit::of(n, w));
        }
        Ok(out)
    }

    /// The `exit` calls for `exits`, EXITS_PER_CALL notes each, made only while the chain binds the wallet's notes to `to`: `bound` is
    /// `bindings(owner).to` as read from the chain. An exit pays whoever is bound and the openings it carries are public once sent.
    /// With another address bound, the earliest commitment revealed holds the binding: the wallet's `bind` takes it back only if its
    /// commitment to `to` (`commits(c)`) is earlier than the bound one (`bindings(owner).committedAt`), as it is against a copier's.
    /// A commitment of the seed's own to another address made earlier still (`to` changed later) holds the binding for good: anyone
    /// can reveal it once the keys are out, so the first address a seed commits to on a deployment is the one its notes pay.
    pub fn exodus_exit_calls(&self, exits: &[Exit], bound: [u8; 20], to: [u8; 20]) -> Result<Vec<Vec<u8>>, String> {
        if bound == [0u8; 20] {
            return Err("the wallet's notes are not bound yet: send the bind call first".into());
        }
        if bound != to {
            return Err("the chain binds the wallet's notes to another address: the bind call takes the binding back only if the wallet's commitment to this address is earlier than the bound one (`commits(c)` below `bindings(owner).committedAt`); an earlier commitment to the bound address holds it for good".into());
        }
        Ok(exits.chunks(EXITS_PER_CALL).map(|c| exit_call(&self.exodus_owner(), c)).collect())
    }
}
