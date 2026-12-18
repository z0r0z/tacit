//! The SP1 leg's pin: the SHA-256 of the block program's ELF, as this host's build makes it (`build.rs`), and its program key, the
//! value `SP1BlockVerifier` pins, and the spend relation's id (`relation_id`, which the deploy script requires to be `RELATION_ID` on mainnet), as the JSON `../../programs/pins.json` records under "sp1". `cargo run --release --locked --bin pin`.
use sha2::{Digest, Sha256};
use tacit_block_v2::Relation;
use tacit_spend_v2::relation::SpendRelation;
use sp1_sdk::{include_elf, HashableKey, Prover, ProverClient, ProvingKey};

const ELF: sp1_sdk::Elf = include_elf!("tacit-block-v2-sp1");

#[tokio::main]
async fn main() {
    let client = ProverClient::builder().cpu().build().await;
    let pk = client.setup(ELF).await.unwrap();
    let sum: String = Sha256::digest(&*ELF).iter().map(|b| format!("{b:02x}")).collect();
    let relation: String = SpendRelation::ID.iter().map(|b| format!("{b:02x}")).collect();
    println!("{{ \"elf_sha256\": \"{sum}\", \"vkey\": \"{}\", \"relation_id\": \"{relation}\" }}", pk.verifying_key().bytes32());
}
