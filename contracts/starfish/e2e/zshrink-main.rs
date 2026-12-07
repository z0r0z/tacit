//! Ziren main's compact shrink of a saved compressed proof, checked by Ziren's own verifier, saved for `export_fixture replay`.
use std::path::Path;
use zkm_core_machine::reduce::ZKMReduceProof;
use zkm_pcs::{
    shrink::{CompactShrink, Keccak256Suite, ShrinkVerifierData},
    ZKMProverOpts,
};
use zkm_primitives::io::ZKMPublicValues;
use zkm_prover::{components::DefaultProverComponents, CompressedSC, ZKMProver};

type Shrink = CompactShrink<Keccak256Suite>;

fn main() -> anyhow::Result<()> {
    let a: Vec<String> = std::env::args().skip(1).collect();
    anyhow::ensure!(a.len() == 4, "zshrink <proof.bin> <program.elf> <public_values.bin> <out dir>");
    let out = Path::new(&a[3]);
    std::fs::create_dir_all(out)?;
    let t = std::time::Instant::now();
    let prover = ZKMProver::<DefaultProverComponents>::uninitialized_with(Some(true));
    let bytes = std::fs::read(&a[0])?;
    // the SDK's saved proof: the ZKMProof tag (1 = compressed), then the reduce proof
    let tag = u32::from_le_bytes(bytes[..4].try_into()?);
    let compressed: ZKMReduceProof<CompressedSC> = match tag {
        1 => bincode::deserialize(&bytes[4..])?,
        _ => bincode::deserialize(&bytes)?,
    };
    let (_, _, _, vk) = prover.setup(&std::fs::read(&a[1])?);
    let raw = std::fs::read(&a[2])?;
    let public_values = bincode::deserialize::<ZKMPublicValues>(&raw).unwrap_or_else(|_| ZKMPublicValues::from(&raw));
    eprintln!("setup done in {:?}", t.elapsed());
    let shrink = prover.shrink_with::<Shrink>(compressed, ZKMProverOpts::default())?;
    eprintln!("shrunk in {:?}", t.elapsed());
    let trusted = ShrinkVerifierData::from_trusted_key(shrink.vk.clone());
    prover.verify_shrink_with::<Shrink>(&shrink, &vk, &trusted, &public_values).map_err(|e| anyhow::anyhow!("{e:?}"))?;
    eprintln!("native verification passed in {:?}", t.elapsed());
    std::fs::write(out.join("shrink.bin"), bincode::serialize(&shrink)?)?;
    std::fs::write(out.join("application_vk.bin"), bincode::serialize(&vk)?)?;
    std::fs::write(out.join("public_values.bin"), bincode::serialize(&public_values)?)?;
    eprintln!("saved to {}", out.display());
    Ok(())
}
