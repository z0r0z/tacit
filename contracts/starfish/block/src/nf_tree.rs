//! The nullifier tree kept in full (feature `tree`): what whoever builds blocks or answers for queued entries needs, the witness for
//! each nullifier a block enters and the record of each one already in. The block program itself carries only the root and the
//! record count.

use crate::*;
use std::collections::BTreeMap;

/// The nullifier tree kept in full: every record (value, next value), the records by value, every level's nodes (a missing node is
/// that level's empty subtree).
#[derive(Clone)]
pub struct NfTree {
    pub records: Vec<([u8; 32], [u8; 32])>,
    pub by_value: BTreeMap<[u8; 32], u64>,
    levels: Vec<Vec<[u8; 32]>>,
}

impl Default for NfTree {
    fn default() -> Self {
        let mut t = NfTree { records: vec![], by_value: BTreeMap::new(), levels: vec![vec![]; NF_LEVELS + 1] };
        t.put(0, [0u8; 32], [0u8; 32]);
        t
    }
}

impl NfTree {
    fn node(&self, d: usize, i: u64) -> [u8; 32] {
        self.levels[d].get(i as usize).copied().unwrap_or(nf_zeros()[d])
    }

    pub fn root(&self) -> [u8; 32] {
        self.node(NF_LEVELS, 0)
    }

    pub fn path(&self, i: u64) -> Vec<[u8; 32]> {
        (0..NF_LEVELS).map(|d| self.node(d, (i >> d) ^ 1)).collect()
    }

    fn put(&mut self, i: u64, value: [u8; 32], next: [u8; 32]) {
        if i as usize == self.records.len() {
            self.records.push((value, next));
        } else {
            self.records[i as usize] = (value, next);
        }
        self.by_value.insert(value, i);
        let mut cur = nf_record(&value, &next);
        let mut idx = i;
        for d in 0..=NF_LEVELS {
            {
                let level = &mut self.levels[d];
                if level.len() <= idx as usize {
                    level.resize(idx as usize + 1, nf_zeros()[d]);
                }
                level[idx as usize] = cur;
            }
            if d == NF_LEVELS {
                break;
            }
            let sib = self.node(d, idx ^ 1);
            cur = if idx & 1 == 1 { h64(&sib, &cur) } else { h64(&cur, &sib) };
            idx >>= 1;
        }
    }

    /// Enters `v` and returns the witness a block carries for it.
    pub fn insert(&mut self, v: &[u8; 32]) -> NfWitness {
        let (&low_value, &low_index) = self.by_value.range(..*v).next_back().expect("the head record is below every nullifier");
        let low_next = self.records[low_index as usize].1;
        let low_path = self.path(low_index);
        self.put(low_index, low_value, *v);
        let size = self.records.len() as u64;
        let slot_path = self.path(size);
        self.put(size, *v, low_next);
        NfWitness { low_value, low_next, low_index, low_path, slot_path }
    }

    /// The record that shows `v` entered, when it has.
    pub fn member(&self, v: &[u8; 32]) -> Option<NfMember> {
        self.by_value.get(v).map(|&i| NfMember { next: self.records[i as usize].1, index: i, path: self.path(i) })
    }
}
