//! TacitBlocks v2's node: the chain's state rebuilt from what landed blocks publish on Ethereum alone, the full trees whoever builds
//! blocks needs, and the input of the next block.
//!
//! A leader runs one to build blocks; an indexer runs one to serve the lists wallets scan (whole, so no query names a note); anyone runs
//! one to check that each landed block moved the state the way its proof says. `Node::land` takes a landed block's eighteen public words
//! and the lists its `land` calldata carries (`Published`), checks every list against the hash the words commit, replays them (the leaves
//! into the note tree in order, the nullifiers into the nullifier tree in order, the root into the recent roots, the queue's position and
//! every asset's pool from the words) and refuses a block whose replay does not reach the state digest its proof committed. So what the
//! node serves is what the block's proof committed, or the node stops. `Node::build` makes the block program's input (`BlockIn`) for the
//! next block of spends and the queue's next entries.

pub mod addresses;
pub mod http;
pub mod relation;
pub mod serve;
#[cfg(feature = "sham")]
pub mod sham;

use relation::Remembered;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::marker::PhantomData;
use tacit_block_v2::nf_tree::NfTree;
use tacit_block_v2::{
    apply, forced_spend, h64, list_hash, memo_hash, nf_record, plan, run, BlockData, BlockIn, BlockOut, NfMember, NfWitness, Relation, SpendIn, State,
    ASSETS, BLOCK_WORDS, DEPOSIT_LEN, EXIT_LEN, MEMO_LEN, MIGRATION_LEN, MIGRATION_TOTAL_LEN, NO_CAP, TREE_DEPTH,
};

/// The note tree kept in full: every level's nodes (a missing node is that level's empty subtree), for the path of any leaf.
pub struct NoteTree<R> {
    levels: Vec<Vec<[u8; 32]>>,
    _r: PhantomData<R>,
}

impl<R> Clone for NoteTree<R> {
    fn clone(&self) -> Self {
        NoteTree { levels: self.levels.clone(), _r: PhantomData }
    }
}

impl<R: Relation> Default for NoteTree<R> {
    fn default() -> Self {
        NoteTree { levels: vec![vec![]; TREE_DEPTH + 1], _r: PhantomData }
    }
}

impl<R: Relation> NoteTree<R> {
    fn node(&self, d: usize, i: u64) -> [u8; 32] {
        self.levels[d].get(i as usize).copied().unwrap_or(R::zeros()[d])
    }

    pub fn len(&self) -> u64 {
        self.levels[0].len() as u64
    }

    pub fn is_empty(&self) -> bool {
        self.levels[0].is_empty()
    }

    pub fn root(&self) -> [u8; 32] {
        self.node(TREE_DEPTH, 0)
    }

    pub fn leaves(&self) -> &[[u8; 32]] {
        &self.levels[0]
    }

    /// The path of leaf `i`, its siblings from the bottom up.
    pub fn path(&self, i: u64) -> Option<Vec<[u8; 32]>> {
        (i < self.len()).then(|| (0..TREE_DEPTH).map(|d| self.node(d, (i >> d) ^ 1)).collect())
    }

    /// Appends `leaves` in order: the nodes over them are worked out level by level, about k + 32 hashes for k leaves.
    pub fn append(&mut self, leaves: &[[u8; 32]]) {
        if leaves.is_empty() {
            return;
        }
        let (mut lo, mut hi) = (self.len(), self.len() + leaves.len() as u64);
        self.levels[0].extend_from_slice(leaves);
        for d in 0..TREE_DEPTH {
            let (plo, phi) = (lo >> 1, (hi + 1) >> 1);
            for p in plo..phi {
                let v = R::node(&self.node(d, 2 * p), &self.node(d, 2 * p + 1));
                let up = &mut self.levels[d + 1];
                if (p as usize) < up.len() {
                    up[p as usize] = v;
                } else {
                    up.push(v);
                }
            }
            (lo, hi) = (plo, phi);
        }
    }
}

/// The nullifier tree with a few keys entered on top of it, the tree itself left as it is: the records and nodes the entries change are
/// kept here and every other one is read from the tree, so a trial block costs what its own keys cost, not a copy of the tree.
struct NfOverlay<'a> {
    base: &'a NfTree,
    size: u64,
    records: HashMap<u64, ([u8; 32], [u8; 32])>,
    /// The values entered here, with their records' indices.
    entered: BTreeMap<[u8; 32], u64>,
    nodes: HashMap<(usize, u64), [u8; 32]>,
}

impl<'a> NfOverlay<'a> {
    fn new(base: &'a NfTree) -> NfOverlay<'a> {
        NfOverlay { base, size: base.records.len() as u64, records: HashMap::new(), entered: BTreeMap::new(), nodes: HashMap::new() }
    }

    fn path(&self, i: u64) -> Vec<[u8; 32]> {
        let mut p = self.base.path(i);
        for (d, sib) in p.iter_mut().enumerate() {
            if let Some(n) = self.nodes.get(&(d, (i >> d) ^ 1)) {
                *sib = *n;
            }
        }
        p
    }

    fn put(&mut self, i: u64, value: [u8; 32], next: [u8; 32]) {
        self.records.insert(i, (value, next));
        let mut cur = nf_record(&value, &next);
        for (d, sib) in self.path(i).iter().enumerate() {
            let at = i >> d;
            self.nodes.insert((d, at), cur);
            cur = if at & 1 == 1 { h64(sib, &cur) } else { h64(&cur, sib) };
        }
    }

    /// Enters `v`, which is not in the tree, and returns the witness a block carries for it: `NfTree::insert`'s.
    fn insert(&mut self, v: &[u8; 32]) -> NfWitness {
        let below = |m: &BTreeMap<[u8; 32], u64>| m.range(..*v).next_back().map(|(k, i)| (*k, *i));
        let (low_value, low_index) = below(&self.base.by_value).max(below(&self.entered)).expect("the head record is below every nullifier");
        let low_next = self.records.get(&low_index).map_or_else(|| self.base.records[low_index as usize].1, |r| r.1);
        let low_path = self.path(low_index);
        self.put(low_index, low_value, *v);
        let slot_path = self.path(self.size);
        self.put(self.size, *v, low_next);
        self.entered.insert(*v, self.size);
        self.size += 1;
        NfWitness { low_value, low_next, low_index, low_path, slot_path }
    }
}

/// What a landed block publishes: its eighteen public words and the lists its `land` calldata carries, in the block program's
/// committed order.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Published {
    pub words: Vec<[u8; 32]>,
    pub leaves: Vec<[u8; 32]>,
    pub memos: Vec<Vec<u8>>,
    pub nullifiers: Vec<[u8; 32]>,
    pub anchors: Vec<[u8; 32]>,
    pub deposits: Vec<[u8; DEPOSIT_LEN]>,
    pub exits: Vec<[u8; EXIT_LEN]>,
    pub migrations: Vec<[u8; MIGRATION_LEN]>,
    pub migration_totals: Vec<[u8; MIGRATION_TOTAL_LEN]>,
}

fn chunks<const N: usize>(b: &[u8], what: &str) -> Result<Vec<[u8; N]>, String> {
    if !b.len().is_multiple_of(N) {
        return Err(format!("{what} that are not {N} bytes each"));
    }
    Ok(b.chunks(N).map(|c| c.try_into().expect("N bytes")).collect())
}

impl Published {
    /// From the public values and the landing contract's `Lists` as its calldata carries them: leaves 32 bytes each, memos MEMO_LEN
    /// bytes each, nullifiers and anchors as words, deposit records 128 bytes each, exit records 96, moves 52 and successors' totals
    /// 96.
    #[allow(clippy::too_many_arguments)]
    pub fn from_lists(public_values: &[u8], leaves: &[u8], memos: &[u8], nullifiers: Vec<[u8; 32]>, anchors: Vec<[u8; 32]>, deposits: &[u8], exits: &[u8], migrations: &[u8], migration_totals: &[u8]) -> Result<Published, String> {
        let memos = chunks::<MEMO_LEN>(memos, "memos")?.into_iter().map(|m| m.to_vec()).collect();
        Ok(Published {
            words: chunks::<32>(public_values, "public values")?,
            leaves: chunks::<32>(leaves, "leaves")?,
            memos,
            nullifiers,
            anchors,
            deposits: chunks::<DEPOSIT_LEN>(deposits, "deposits")?,
            exits: chunks::<EXIT_LEN>(exits, "exits")?,
            migrations: chunks::<MIGRATION_LEN>(migrations, "moves")?,
            migration_totals: chunks::<MIGRATION_TOTAL_LEN>(migration_totals, "successors' totals")?,
        })
    }

    /// What the block program publishes for a block it applied, with the memo of each new note in output order.
    pub fn from_block(out: &BlockOut, data: &BlockData, memos: Vec<Vec<u8>>) -> Published {
        Published {
            words: out.words().to_vec(),
            leaves: data.outputs.iter().map(|o| o[..32].try_into().expect("a leaf")).collect(),
            memos,
            nullifiers: data.nullifiers.clone(),
            anchors: data.anchors.clone(),
            deposits: data.deposits.clone(),
            exits: data.exits.clone(),
            migrations: data.migrations.clone(),
            migration_totals: data.migration_totals.clone(),
        }
    }
}

/// A block the chain landed, as the node keeps it: its words, where its leaves start in the note tree and how many there are (the
/// leaves and memos are the tree's), and its other lists.
#[derive(Clone, Debug)]
pub struct Landed {
    pub out: BlockOut,
    // Position in the append-only nullifier tree, including its initial sentinel.
    pub(crate) first_nf: u64,
    pub first_leaf: u64,
    pub leaves: u64,
    pub nullifiers: Vec<[u8; 32]>,
    pub anchors: Vec<[u8; 32]>,
    pub deposits: Vec<[u8; DEPOSIT_LEN]>,
    pub exits: Vec<[u8; EXIT_LEN]>,
    /// Its moves to successors and each successor's totals, which a successor makes notes from.
    pub migrations: Vec<[u8; MIGRATION_LEN]>,
    pub migration_totals: Vec<[u8; MIGRATION_TOTAL_LEN]>,
}

/// A block built: the block program's input, what it commits and publishes, which queued entries it takes, and the state after it.
#[derive(Clone, Debug)]
pub struct Built {
    pub input: BlockIn,
    pub out: BlockOut,
    pub data: BlockData,
    pub taken: Vec<bool>,
    pub next: State,
}

/// The chain as its landed blocks left it.
pub struct Node<R> {
    pub state: State,
    pub nf: NfTree,
    pub notes: NoteTree<R>,
    /// The memo published with each leaf, in tree order.
    pub memos: Vec<Vec<u8>>,
    /// Every note root a block ended at: what the landing contract takes an old anchor to be (`knownRoot`).
    pub roots: BTreeSet<[u8; 32]>,
    pub blocks: Vec<Landed>,
    /// The caps the next block takes deposits in under, in asset order: the deployment's at first, then those the last block landed
    /// named, or those the landing contract holds in force when a leader sets them before building (`caps`, its governance's).
    pub caps: [u64; ASSETS],
}

impl<R> Clone for Node<R> {
    fn clone(&self) -> Self {
        Node {
            state: self.state.clone(),
            nf: self.nf.clone(),
            notes: self.notes.clone(),
            memos: self.memos.clone(),
            roots: self.roots.clone(),
            blocks: self.blocks.clone(),
            caps: self.caps,
        }
    }
}

impl<R: Relation> Node<R> {
    /// The chain before any block, bound to `chain`, capping no asset.
    pub fn genesis(chain: [u8; 32]) -> Node<R> {
        Node::genesis_capped(chain, [NO_CAP; ASSETS])
    }

    /// The chain before any block, bound to `chain`, its first block taking deposits in under `caps` value units of each asset (in
    /// asset order): the landing contract's genesis, with the caps it was deployed with.
    pub fn genesis_capped(chain: [u8; 32], caps: [u64; ASSETS]) -> Node<R> {
        let state = State::genesis::<R>(chain);
        let nf = NfTree::default();
        assert_eq!(nf.root(), state.nf_root, "the nullifier tree starts where the state does");
        Node { state, nf, notes: NoteTree::default(), memos: vec![], roots: BTreeSet::new(), blocks: vec![], caps }
    }

    pub fn height(&self) -> u64 {
        self.blocks.len() as u64
    }

    /// Whether a spend of notes may name `root`: the state's note root, one of its recent roots, or a root a block ended at (which the
    /// block lists as an anchor and the landing contract checks).
    pub fn knows_root(&self, root: &[u8; 32]) -> bool {
        *root == self.state.notes.root || self.state.knows(root) || self.roots.contains(root)
    }

    /// Whether `key` (a nullifier, or a deposit's) has entered the tree.
    pub fn spent(&self, key: &[u8; 32]) -> bool {
        self.nf.by_value.contains_key(key)
    }

    /// The note root and the path of leaf `index`.
    pub fn path(&self, index: u64) -> Option<([u8; 32], Vec<[u8; 32]>)> {
        self.notes.path(index).map(|p| (self.notes.root(), p))
    }

    /// Replays a landed block from what it publishes: each list must be the one its words commit, and the replay must reach the state
    /// digest and the note root its proof committed. A block refused changes nothing.
    pub fn land(&mut self, b: &Published) -> Result<(), String> {
        if b.words.len() != BLOCK_WORDS {
            return Err(format!("{} public words", b.words.len()));
        }
        let out = BlockOut::decode(&b.words.concat()).ok_or("public words that no block commits")?;
        if out.prev != self.state.digest() || out.prev_root != self.state.notes.root {
            return Err("the block is not on top of this node's state".into());
        }
        if out.relation != R::ID {
            return Err("a block of another spend relation".into());
        }
        if b.memos.len() != b.leaves.len() || b.memos.iter().any(|m| m.len() != MEMO_LEN) {
            return Err("a memo for every leaf".into());
        }
        let outputs: Vec<Vec<u8>> = b.leaves.iter().zip(&b.memos).map(|(l, m)| [&l[..], &memo_hash(m)].concat()).collect();
        let lists = [
            (list_hash(1, &outputs), out.outputs_hash, "leaves and memos"),
            (list_hash(2, &b.nullifiers), out.nullifiers_hash, "nullifiers"),
            (list_hash(3, &b.anchors), out.anchors_hash, "anchors"),
            (list_hash(4, &b.deposits), out.deposits_hash, "deposits"),
            (list_hash(5, &b.exits), out.exits_hash, "exits"),
            (list_hash(6, &b.migrations), out.migrations_hash, "moves"),
            (list_hash(7, &b.migration_totals), out.migration_totals_hash, "successors' totals"),
        ];
        if let Some((_, _, what)) = lists.iter().find(|(got, want, _)| got != want) {
            return Err(format!("the {what} are not the ones the block commits"));
        }
        if b.leaves.iter().any(|l| !R::canonical(l)) {
            return Err("a leaf that is not the relation's".into());
        }
        if b.nullifiers.iter().any(|n| *n == [0u8; 32] || self.spent(n)) || b.nullifiers.windows(2).any(|w| w[0] >= w[1]) {
            return Err("nullifiers that are not new and in ascending order".into());
        }
        if let Some(a) = b.anchors.iter().find(|a| !self.roots.contains(*a)) {
            return Err(format!("an anchor no block ended at: {}", hex::encode(a)));
        }
        let mut next = self.state.clone();
        next.notes.append::<R>(&b.leaves)?;
        let mut nf = self.nf.clone();
        for n in &b.nullifiers {
            nf.insert(n);
        }
        next.nf_root = nf.root();
        next.nf_size = nf.records.len() as u64;
        next.remember(next.notes.root);
        next.queue_len = out.queue_len;
        next.queue_hash = out.queue_hash;
        next.pools = out.pools;
        if next.digest() != out.next || next.notes.root != out.next_root {
            return Err("the block's lists do not lead to the state its proof committed".into());
        }
        let first_leaf = self.notes.len();
        let caps = out.caps;
        self.notes.append(&b.leaves);
        assert_eq!(self.notes.root(), next.notes.root, "the full note tree and the state's frontier agree");
        self.memos.extend(b.memos.iter().cloned());
        self.roots.insert(next.notes.root);
        self.blocks.push(Landed { out, first_nf: self.state.nf_size, first_leaf, leaves: b.leaves.len() as u64, nullifiers: b.nullifiers.clone(), anchors: b.anchors.clone(), deposits: b.deposits.clone(), exits: b.exits.clone(), migrations: b.migrations.clone(), migration_totals: b.migration_totals.clone() });
        self.nf = nf;
        self.state = next;
        self.caps = caps;
        Ok(())
    }

    /// The builder's answers for a queued entry: for each key of the spend it carries, its record when that key is spent.
    pub fn answers(&self, payload: &[u8]) -> Vec<Option<NfMember>> {
        match forced_spend::<R>(payload) {
            None => vec![],
            Some((s, _)) => s.spent_keys().iter().map(|k| self.nf.member(k)).collect(),
        }
    }

    /// The next block of `own` spends, passing over the queue's next entries by their payload hashes `skipped` unread and reading the
    /// entries after them, `queued`, at `time`, its tips paid to `fee_to`, taking deposits in under `caps`: the block program's input
    /// and what the program commits and publishes for it.
    pub fn build(&self, own: &[SpendIn], skipped: &[[u8; 32]], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20]) -> Result<Built, String> {
        let members: Vec<Vec<Option<NfMember>>> = queued.iter().map(|p| self.answers(p)).collect();
        let (taken, keys) = plan::<Remembered<R>>(&self.state, &self.caps, own, skipped, queued, &members)?;
        if keys.iter().any(|k| self.spent(k)) {
            return Err("a note or deposit it spends is spent".into());
        }
        let mut nf = NfOverlay::new(&self.nf);
        let nfw: Vec<NfWitness> = keys.iter().map(|k| nf.insert(k)).collect();
        let input = BlockIn { prev: self.state.clone(), own: own.to_vec(), skipped: skipped.to_vec(), queued: queued.to_vec(), members, nfw, time, fee_to, caps: self.caps };
        let (next, out, data) = apply::<Remembered<R>>(&input.prev, &input.own, &input.skipped, &input.queued, &input.members, &input.nfw, time, fee_to, self.caps)?;
        Ok(Built { input, out, data, taken, next })
    }

    /// `build`, with the block program run on the input's bytes as a prover runs it: it must commit the block's words.
    pub fn build_checked(&self, own: &[SpendIn], skipped: &[[u8; 32]], queued: &[Vec<u8>], time: u64, fee_to: [u8; 20]) -> Result<Built, String> {
        let b = self.build(own, skipped, queued, time, fee_to)?;
        if run::<Remembered<R>>(&b.input.to_bytes())? != b.out.encode() {
            return Err("the block program run on the block's input commits other words".into());
        }
        Ok(b)
    }
}

#[cfg(test)]
mod tests;
