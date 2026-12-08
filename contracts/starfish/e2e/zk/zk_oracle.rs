//! Native oracle for the EVM zk shrink verifier's differential and mutation tests (copied into the zk fork as
//! `crates/prover/examples/zk_oracle.rs`, built with `--features zk`).
//!
//!   zk_oracle <genuine zk_shrink.bin> <application_vk.bin> <public_values.bin> <candidate>...
//!
//! The trusted key is the genuine proof's own key (what the EVM verifier pins), the statement is the genuine
//! public values' digest. Each candidate prints one line: `ACCEPT <path>` or `REJECT <path> <reason>`, where the
//! verdict is `decode_zk_shrink_strict` followed by `verify_zk_shrink_with`, the full native check.
use zkm_core_executor::ZKMReduceProof;
use zkm_pcs::shrink::{Keccak256Suite, ZkShrinkVerifierData};
use zkm_primitives::io::ZKMPublicValues;
use zkm_prover::{components::DefaultProverComponents, shrink::zk::decode_zk_shrink_strict, ZKMProver, ZKMVerifyingKey};

type Zk = zkm_pcs::ZkCompactShrink<Keccak256Suite>;

fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    anyhow::ensure!(a.len() >= 3, "zk_oracle <genuine> <application_vk.bin> <public_values.bin> <candidate>...");
    let prover = ZKMProver::<DefaultProverComponents>::uninitialized_with(Some(true));
    let genuine: ZKMReduceProof<Zk> = decode_zk_shrink_strict::<Keccak256Suite>(&std::fs::read(&a[0])?)
        .map_err(|e| anyhow::anyhow!("genuine: {e}"))?;
    let trusted = ZkShrinkVerifierData::from_trusted_key(genuine.vk.clone());
    let vk: ZKMVerifyingKey = bincode::deserialize(&std::fs::read(&a[1])?)?;
    let raw = std::fs::read(&a[2])?;
    let public_values =
        bincode::deserialize::<ZKMPublicValues>(&raw).unwrap_or_else(|_| ZKMPublicValues::from(&raw));
    println!("KEY {}", hex::encode(trusted.id()));
    println!("DIGEST {}", hex::encode(public_values.hash()));
    for path in &a[3..] {
        let verdict = std::fs::read(path)
            .map_err(|e| format!("read: {e}"))
            .and_then(|bytes| decode_zk_shrink_strict::<Keccak256Suite>(&bytes).map_err(|e| format!("decode: {e}")))
            .and_then(|proof| {
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    prover.verify_zk_shrink_with::<Keccak256Suite>(&proof, &vk, &trusted, &public_values)
                }))
                .map_err(|_| "panic".to_string())?
                .map_err(|e| format!("{e:?}").replace('\n', " "))
            });
        match verdict {
            Ok(()) => println!("ACCEPT {path}"),
            Err(why) => println!("REJECT {path} {}", why.chars().take(300).collect::<String>()),
        }
    }
    Ok(())
}
