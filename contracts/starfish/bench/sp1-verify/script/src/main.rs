//! Makes one real spend proof natively, then runs the guest that verifies it in SP1's executor and prints the cycles.
use p3_field::PrimeCharacteristicRing;
use sp1_sdk::{include_elf, SP1Stdin};
use tacit_spend_v2::relation::word_of;
use tacit_spend_v2::*;

const ELF: sp1_sdk::Elf = include_elf!("spend-verify-guest");

fn main() {
    let eth = F::from_u32(1);
    let d = |seed: u32| -> Digest { core::array::from_fn(|i| F::from_u32(seed * 31 + i as u32 + 1)) };
    // each owner's spend key and bind key
    let (alice, bob, alice_bind, bob_bind) = (d(1), d(2), d(3), d(4));
    let rho: [F; RHO] = core::array::from_fn(|i| F::from_u32(5 + i as u32));
    let leaf0 = leaf(&owner_of(&alice_bind, &alice), &rho, eth, 100);
    let mut cur = leaf0;
    for z in zeros().iter().take(DEPTH) {
        cur = node(&cur, z);
    }
    let path: [Digest; DEPTH] = core::array::from_fn(|i| zeros()[i]);
    let inputs = [Some(Input { spend: alice, bind_hash: bind_hash(&alice_bind), rho, value: 100, index: 0, path }), None];
    let outputs = [Some(Output { owner: owner_of(&bob_bind, &bob), rho, value: 60 }), Some(Output { owner: owner_of(&alice_bind, &alice), rho: [F::ONE; RHO], value: 30 })];
    let body: Digest = core::array::from_fn(|i| F::from_u32(i as u32 + 9));
    let s = Statement::of(&inputs, &outputs, cur, body, eth, 0, 10, 0);
    let proof = prove(&inputs, &outputs, &s).unwrap();
    assert!(verify(&proof, &s));
    let value_word = |v: u64| -> [u8; 32] {
        let mut w = [0u8; 32];
        w[24..].copy_from_slice(&v.to_be_bytes());
        w
    };
    let words: Vec<u8> = [word_of(&s.root), word_of(&s.body), value_word(1), word_of(&s.nf[0]), word_of(&s.nf[1]), word_of(&s.out[0]), word_of(&s.out[1]), value_word(0), value_word(10), value_word(0)].concat();
    println!("spend proof: {} bytes", proof.len());
    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        use sp1_sdk::{Prover, ProverClient};
        let client = ProverClient::builder().cpu().build().await;
        for mode in 0u32..4 {
            let mut stdin = SP1Stdin::new();
            stdin.write(&mode);
            stdin.write_vec(proof.clone());
            stdin.write_vec(words.clone());
            let (out, report) = client.execute(ELF, stdin).await.unwrap();
            let ok: bool = { let mut o = out; o.read() };
            println!("mode {mode}: {} instructions, ok {ok}", report.total_instruction_count());
        }
    });
}
