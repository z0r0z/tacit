//! encode the verifier of an SP1 BLS12-381 key and check a real SP1 proof against the equations
//!   cargo run --release --example sp1proof -- export.txt sp1proof.json
use ark_bls12_381::Fr;
use tacit_praxis::enc::Builder;
use tacit_praxis::g16_bls::{encode, p_big};
use tacit_praxis::sp1::{proof_from_export, public_from_json, vk_from_export};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    assert_eq!(args.len(), 2, "usage: sp1proof export.txt sp1proof.json");
    let text = std::fs::read_to_string(&args[0]).unwrap();
    let (vk, proof) = (vk_from_export(&text), proof_from_export(&text));
    let public = public_from_json(&std::fs::read_to_string(&args[1]).unwrap());
    assert!(vk.verify(&public, &proof), "the proof does not verify natively");
    println!("native verification: ok");

    let mut wrong = public.clone();
    wrong[1] += Fr::from(1u64);
    for (label, x, want_ok) in [("the proof's own inputs", &public, true), ("a changed public input", &wrong, false)] {
        let started = std::time::Instant::now();
        let mut b = Builder::<Fr>::new(p_big(), 8);
        b.keep = false;
        encode(&mut b, &vk, x, Some(&proof));
        let s = b.stats.clone();
        println!(
            "{label}: {} unknowns, {} constraints, {} nonzeros, {} unsatisfied ({:.0} s)",
            b.unknowns(), s.constraints, s.nonzeros, s.unsatisfied, started.elapsed().as_secs_f64()
        );
        assert_eq!(s.unsatisfied == 0, want_ok);
    }
}
