//! what one equation of the encoder costs, per limb width
use ark_bls12_381::{Fq, Fr};
use ark_ff::{BigInteger, PrimeField};
use num_bigint::BigUint;
use tacit_praxis::enc::{Builder, Lin};

fn main() {
    let p = BigUint::from_bytes_le(&Fq::MODULUS.to_bytes_le());
    println!("limb  words-in  unknowns/eq  overhead  constraints  products(max)  nonzeros");
    for limb in [4usize, 8, 16] {
        // one equation: k products of words, one output word
        for k in [1usize, 4, 8] {
            let mut b = Builder::<Fr>::new(p.clone(), limb);
            let v = &p - 12345u32;
            let words: Vec<_> = (0..2 * k).map(|_| b.alloc(&v)).collect();
            let before = b.unknowns();
            let products: Vec<(Lin, Lin)> = (0..k).map(|i| (Lin::word(words[2 * i]), Lin::word(words[2 * i + 1]))).collect();
            let value = products.iter().map(|(x, y)| b.eval(x) * b.eval(y)).sum::<BigUint>() % &p;
            let out = b.alloc(&value);
            let minus = Lin::default().add_scaled(&Lin::word(out), &(&p - 1u32), &p);
            b.enforce(&products, &minus);
            let added = b.unknowns() - before;
            let f_max = b.constraints.iter().map(|c| c.products.len()).max().unwrap();
            let nz: usize = b.constraints.iter().map(|c| c.c.len() + c.products.iter().map(|(a, b)| a.len() + b.len()).sum::<usize>()).sum();
            let n = b.constraints.len();
            let (sys, w) = b.finish();
            assert!(sys.is_witness(&w));
            println!("{limb:>4}  {:>8}  {added:>11}  {:>8}  {n:>11}  {f_max:>13}  {nz:>8}", 2 * k, added - 254);
        }
    }
}
