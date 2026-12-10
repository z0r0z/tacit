//! The hash leg's zero-knowledge compact shrink of a saved compressed block proof (prove-ziren-zk-leg.sh). Built as an example of our
//! Ziren fork (zk-main, pinned in programs/pins.json `ziren_zk`), copied in as `crates/prover/examples/zkshrink_leg.rs`:
//!
//!   zkshrink_leg --build-info   (prints the feature set; the leg refuses to run with zk-test-hooks on)
//!   zkshrink_leg <proof.bin> <program.elf> <public_values.bin> <out dir> <zk shrink key id, hex>
//!
//! It shrinks with `ZkCompactShrink<Keccak256Suite>` and requires the shrink key's id to be the pinned one (never trusting the key the
//! proof carries), then checks the bytes it wrote as a stranger would: reads `zk_shrink.bin` back from disk, decodes it with
//! `decode_zk_shrink_strict`, refuses it with one byte appended, and verifies it natively with `verify_zk_shrink_for_digest` against
//! SHA-256 of the committed public values (the digest ZirenBlockVerifier computes) under the pinned id. Only then are the files left
//! in <out dir>: zk_shrink.bin, application_vk.bin, public_values.bin (the committed bytes, unframed), key_id.
use std::path::Path;
use std::time::Instant;

use zkm_core_executor::ZKMReduceProof;
use zkm_pcs::shrink::{Keccak256Suite, ZkShrinkVerifierData};
use zkm_pcs::ZKMProverOpts;
use zkm_primitives::io::ZKMPublicValues;
use zkm_prover::{components::DefaultProverComponents, shrink::zk::decode_zk_shrink_strict, CompressedSC, ZKMProver};

type Zk = zkm_pcs::ZkCompactShrink<Keccak256Suite>;

/// The features this binary was built with, one `name on|off` word each: the test hooks fix the prover's randomness and must never
/// be in a shipped prover (the pcs crate also refuses to build them without ZKM_ZK_TEST_HOOKS=1).
const HOOKS: bool = cfg!(feature = "zk-test-hooks");

fn main() -> anyhow::Result<()> {
    if std::env::args().nth(1).as_deref() == Some("--build-info") {
        println!("features: zk");
        println!("zk-test-hooks {}", if HOOKS { "on" } else { "off" });
        return Ok(());
    }
    anyhow::ensure!(!HOOKS, "zkshrink_leg: built with zk-test-hooks (a fixed prover seed); build it without that feature");
    let a: Vec<String> = std::env::args().skip(1).collect();
    anyhow::ensure!(a.len() == 5, "zkshrink_leg <proof.bin> <program.elf> <public_values.bin> <out dir> <zk shrink key id>");
    let out = Path::new(&a[3]);
    let pinned: [u8; 32] = hex::decode(a[4].trim_start_matches("0x"))?
        .try_into()
        .map_err(|_| anyhow::anyhow!("the zk shrink key id is not 32 bytes"))?;
    std::fs::create_dir_all(out)?;
    let t = Instant::now();
    let prover = ZKMProver::<DefaultProverComponents>::uninitialized_with(Some(true));
    let bytes = std::fs::read(&a[0])?;
    // the SDK's saved proof: the ZKMProof tag (1 = compressed), then the reduce proof
    let tag = u32::from_le_bytes(bytes[..4].try_into()?);
    let compressed: ZKMReduceProof<CompressedSC> = match tag {
        1 => bincode::deserialize(&bytes[4..])?,
        _ => bincode::deserialize(&bytes)?,
    };
    let (_, _, _, vk) = prover.setup(&std::fs::read(&a[1])?);
    // prove_input writes the committed bytes as they are
    let committed = std::fs::read(&a[2])?;
    let public_values = ZKMPublicValues::from(&committed);
    let digest: [u8; 32] = public_values.hash().try_into().map_err(|_| anyhow::anyhow!("digest"))?;

    let zk = prover.shrink_with::<Zk>(compressed, ZKMProverOpts::default())?;
    eprintln!("== zk compact shrink in {:.1?}", t.elapsed());
    let id = zkm_pcs::shrink::zk_shrink_key_digest(&zk.vk);
    anyhow::ensure!(
        id == pinned,
        "the zk shrink key is {}, not the pinned {}: another fork, toolchain or program shape",
        hex::encode(id),
        hex::encode(pinned)
    );
    let path = out.join("zk_shrink.bin");
    std::fs::write(&path, bincode::serialize(&zk)?)?;
    drop(zk);

    // the written bytes, checked from nothing but the pinned id, the application key and the digest
    let t1 = Instant::now();
    let written = std::fs::read(&path)?;
    let mut longer = written.clone();
    longer.push(0);
    anyhow::ensure!(decode_zk_shrink_strict::<Keccak256Suite>(&longer).is_err(), "the strict decoder took a trailing byte");
    let again = decode_zk_shrink_strict::<Keccak256Suite>(&written).map_err(|e| anyhow::anyhow!("strict decode: {e}"))?;
    let trusted = ZkShrinkVerifierData::<Keccak256Suite>::from_trusted_key(again.vk.clone());
    anyhow::ensure!(*trusted.id() == pinned, "the written key is not the pinned one");
    prover
        .verify_zk_shrink_for_digest::<Keccak256Suite>(&again, &vk, &trusted, &digest)
        .map_err(|e| anyhow::anyhow!("native zk verification: {e:?}"))?;
    eprintln!(
        "== {} bytes strictly decoded and natively verified for digest {} in {:.1?}",
        written.len(),
        hex::encode(digest),
        t1.elapsed()
    );
    std::fs::write(out.join("application_vk.bin"), bincode::serialize(&vk)?)?;
    std::fs::write(out.join("public_values.bin"), &committed)?;
    std::fs::write(out.join("key_id"), hex::encode(id) + "\n")?;
    eprintln!("== saved to {} ({:.1?} in all)", out.display(), t.elapsed());
    Ok(())
}
