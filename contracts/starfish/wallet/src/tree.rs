//! The note tree as a wallet keeps it: the frontier the block program carries (`tacit_block_v2::Notes`, here over the spend relation's
//! Poseidon2 node), and a Merkle path for each note the wallet owns, kept current as blocks append leaves, so a wallet never stores
//! the whole tree.
//!
//! Appending a block's leaves computes, level by level, every node over the new leaves (about k + 32 hashes for k leaves). A path's
//! left siblings never change once its leaf is in; a right sibling changes only when the new leaves fall under it, and then it is one
//! of the nodes just computed, with the empty subtree's root standing for leaves not yet there.

use tacit_spend_v2::{node, zeros, Digest, DEPTH, F};

use p3_field::PrimeCharacteristicRing;

/// The note tree's frontier: the node at each level that a later leaf pairs with on its left, the leaf count and the root.
#[derive(Clone, Debug, PartialEq)]
pub struct Tree {
    filled: [Digest; DEPTH],
    pub len: u64,
    pub root: Digest,
}

/// The nodes one append computed: at level d (0 the leaves, DEPTH the root), those from index `first[d]` on; and the frontier before it.
pub(crate) struct Touched {
    first: [u64; DEPTH + 1],
    nodes: Vec<Vec<Digest>>,
    before: [Digest; DEPTH],
}

impl Default for Tree {
    fn default() -> Tree {
        Tree { filled: [[F::ZERO; 8]; DEPTH], len: 0, root: zeros()[DEPTH] }
    }
}

impl Tree {
    /// Appends `leaves` in order, as the block program does.
    #[allow(clippy::needless_range_loop)]
    pub(crate) fn append(&mut self, leaves: &[Digest]) -> Result<Touched, &'static str> {
        let end = self.len.checked_add(leaves.len() as u64).filter(|e| *e <= 1u64 << DEPTH).ok_or("note tree full")?;
        let z = zeros();
        let mut t = Touched { first: [0; DEPTH + 1], nodes: Vec::with_capacity(DEPTH + 1), before: self.filled };
        if leaves.is_empty() {
            return Ok(t);
        }
        let mut pos = self.len;
        let mut level = leaves.to_vec();
        for d in 0..DEPTH {
            let mut up = Vec::with_capacity(level.len() / 2 + 1);
            let mut i = 0;
            if pos & 1 == 1 {
                up.push(node(&self.filled[d], &level[0]));
                i = 1;
            }
            while i < level.len() {
                self.filled[d] = level[i];
                up.push(node(&level[i], if i + 1 < level.len() { &level[i + 1] } else { &z[d] }));
                i += 2;
            }
            t.first[d] = pos;
            t.nodes.push(std::mem::replace(&mut level, up));
            pos >>= 1;
        }
        t.first[DEPTH] = 0;
        t.nodes.push(level);
        self.root = t.nodes[DEPTH][0];
        self.len = end;
        Ok(t)
    }
}

impl Touched {
    fn at(&self, d: usize, i: u64) -> Option<Digest> {
        let nodes = self.nodes.get(d)?;
        i.checked_sub(self.first[d]).and_then(|k| nodes.get(k as usize)).copied()
    }

    /// The path of a leaf this append put at `position`.
    pub(crate) fn path(&self, position: u64) -> [Digest; DEPTH] {
        core::array::from_fn(|d| {
            let s = (position >> d) ^ 1;
            match self.at(d, s) {
                Some(n) => n,
                // a left sibling older than the append: the frontier's node at that level
                None if s < self.first[d] => self.before[d],
                // a right sibling over no leaf yet
                None => zeros()[d],
            }
        })
    }

    /// Moves the path of a leaf from before the append to the tree after it: each right sibling the append computed is replaced.
    pub(crate) fn update(&self, position: u64, path: &mut [Digest; DEPTH]) {
        for (d, sib) in path.iter_mut().enumerate() {
            if (position >> d) & 1 == 0 {
                if let Some(n) = self.at(d, (position >> d) + 1) {
                    *sib = n;
                }
            }
        }
    }
}

/// The root a leaf at `position` with `path` hashes up to.
pub fn root_of(leaf: &Digest, position: u64, path: &[Digest; DEPTH]) -> Digest {
    let mut cur = *leaf;
    for (d, sib) in path.iter().enumerate() {
        cur = if (position >> d) & 1 == 0 { node(&cur, sib) } else { node(sib, &cur) };
    }
    cur
}
