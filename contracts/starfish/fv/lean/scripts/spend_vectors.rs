//! Differential evaluator of the pinned repository's existing S1 transcription.
//! This executes fv/s1/balance.rs; it does not execute SpendAir::eval.
use std::{env, fs};

#[allow(dead_code)]
mod pinned {
    include!("../../s1/balance.rs");
}

fn main() {
    let path = env::args().nth(1).expect("corpus.csv");
    let text = fs::read_to_string(path).expect("read corpus");
    for line in text.lines().filter(|line| !line.is_empty()) {
        let n: Vec<u64> = line.split(',').map(|s| s.parse().unwrap()).collect();
        assert_eq!(n.len(), 8);
        assert!(n[7] < 512);
        let limbs: Vec<_> = n[..7].iter().map(|v| pinned::limbs_of(*v)).collect();
        let cb: [u64; 9] = core::array::from_fn(|i| (n[7] >> i) & 1);
        let acc = core::array::from_fn(|k|
            pinned::md(limbs[0][k] as i128 + limbs[1][k] as i128
                - limbs[2][k] as i128 - limbs[3][k] as i128));
        let residues = pinned::balance_residues(&acc, &limbs[4], &limbs[5], &limbs[6], &cb);
        let mut values: Vec<u64> = limbs.iter().flat_map(|v| v.iter().copied()).collect();
        values.extend((0..3).map(|i| pinned::carry(&cb, i)));
        values.extend(residues);
        values.push((n[0] as u128 + n[1] as u128 + n[4] as u128
            == n[2] as u128 + n[3] as u128 + n[5] as u128 + n[6] as u128) as u64);
        println!("{}", values.iter().map(|v| v.to_string()).collect::<Vec<_>>().join(","));
    }
}
