//! The pool's depth-32 Poseidon note tree as the replay keeps it (`worker/src/btc-shielded-pool.js` PoseidonTree):
//! circomlib Poseidon(2) nodes, zero leaf 0, `zeros[i+1] = H(zeros[i], zeros[i])`. Kept as an incremental frontier
//! (one complete left node per level) plus the current root, so the fold's state is O(depth).

use bn::Fr;
use btc_pool_zk_core::{fr_to_be, poseidon};

pub const DEPTH: usize = 32;

fn h2(a: Fr, b: Fr) -> Fr {
    poseidon(&[a, b])
}

pub fn zeros() -> Vec<Fr> {
    let mut z = vec![Fr::zero(); DEPTH + 1];
    for i in 1..=DEPTH {
        z[i] = h2(z[i - 1], z[i - 1]);
    }
    z
}

fn fr(b: &[u8; 32]) -> Option<Fr> {
    Fr::from_slice(b).ok()
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Frontier {
    pub size: u64,
    pub left: Vec<[u8; 32]>,
    pub root: [u8; 32],
}

impl Default for Frontier {
    fn default() -> Self {
        Self::new()
    }
}

impl Frontier {
    pub fn new() -> Self {
        Frontier { size: 0, left: vec![[0u8; 32]; DEPTH], root: fr_to_be(&zeros()[DEPTH]) }
    }

    /// Append a leaf; returns its index. None when the tree is full or a node is not a field element.
    pub fn append(&mut self, leaf: &[u8; 32]) -> Option<u64> {
        let idx = self.size;
        if idx >= 1u64 << DEPTH {
            return None;
        }
        let z = zeros();
        let mut node = fr(leaf)?;
        let mut k = idx;
        for (i, zi) in z.iter().enumerate().take(DEPTH) {
            if k & 1 == 0 {
                self.left[i] = fr_to_be(&node);
                node = h2(node, *zi);
            } else {
                node = h2(fr(&self.left[i])?, node);
            }
            k >>= 1;
        }
        self.size += 1;
        self.root = fr_to_be(&node);
        Some(idx)
    }
}
