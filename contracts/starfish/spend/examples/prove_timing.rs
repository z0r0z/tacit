//! Times proving and verifying spends on one thread, as a wallet would in a browser: build for `wasm32-wasip1` (with
//! `-C target-feature=+simd128`, as browsers run WebAssembly) and run under wasmtime, or natively for comparison.
//! `cargo run --release --example prove_timing --features bench`

use std::time::Instant;

fn main() {
    let t = Instant::now();
    let (deposits, spends) = tacit_spend_v2::bench::blocks(2);
    let secs = t.elapsed().as_secs_f64();
    // 2 deposits (no inputs) and 2 spends of those notes (one input, two outputs), each proven once
    println!("4 spend proofs in {secs:.2} s: {:.2} s each", secs / 4.0);
    let t = Instant::now();
    for s in deposits.own.iter().chain(&spends.own) {
        assert!(<tacit_spend_v2::relation::SpendRelation as tacit_block_v2::Relation>::verify(&s.publics, &s.proof));
    }
    println!("4 verified in {:.3} s; proof sizes {:?} bytes", t.elapsed().as_secs_f64(), spends.own.iter().map(|s| s.proof.len()).collect::<Vec<_>>());
}
