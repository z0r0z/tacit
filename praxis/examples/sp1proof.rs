//! encode the verifier of a gnark Solidity key and check a real SP1 proof against the equations
//!   cargo run --release --example sp1proof -- Groth16Verifier.sol sample-proof.json
use ark_bn254::Fr;
use tacit_praxis::enc::Builder;
use tacit_praxis::g16::{encode, p_big};
use tacit_praxis::sp1::{proof_from_json, vk_from_solidity};

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    assert_eq!(args.len(), 2, "usage: sp1proof Groth16Verifier.sol sample-proof.json");
    let vk = vk_from_solidity(&std::fs::read_to_string(&args[0]).unwrap());
    let (public, proof) = proof_from_json(&std::fs::read_to_string(&args[1]).unwrap());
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
