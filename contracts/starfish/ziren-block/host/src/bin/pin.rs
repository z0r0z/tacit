//! The hash leg's pin: the SHA-256 of the block program's ELF, as this host's build makes it (`build.rs`), and its program key (the
//! key the shrink verifier's generated contracts fix), and the spend relation's id (`relation_id`, which the deploy script requires to be
//! `RELATION_ID` on mainnet), as the JSON `../../programs/pins.json` records under "ziren".
//! `cargo run --release --locked --bin pin`.
use sha2::{Digest, Sha256};
use tacit_block_v2::Relation;
use tacit_spend_v2::relation::SpendRelation;
use zkm_sdk::{include_elf, HashableKey, ProverClient};

const ELF: &[u8] = include_elf!("tacit-block-v2-ziren");

fn main() {
    let (_, vk) = ProverClient::new().setup(ELF);
    let sum: String = Sha256::digest(ELF).iter().map(|b| format!("{b:02x}")).collect();
    let relation: String = SpendRelation::ID.iter().map(|b| format!("{b:02x}")).collect();
    println!("{{ \"elf_sha256\": \"{sum}\", \"program_vkey\": \"{}\", \"relation_id\": \"{relation}\" }}", vk.bytes32());
}
