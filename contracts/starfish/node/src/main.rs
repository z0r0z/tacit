//! tacit-node-v2 serve CHAINID LANDER@HOST:PORT   serves the node for the TacitBlocksV2 at LANDER on chain CHAINID (`serve.rs`), whose caps
//!                                                TACIT_NODE_CAPS gives (`ETH,TAC,DAI,WSTETH` in value units, the contract's ETH_CAP and the
//!                                                rest; none for no caps): the genesis the contract commits holds them
//! tacit-node-v2 genesis CHAINID LANDER [CAPS]    the chain before any block: its binding, the empty note root, the state digest and the
//!                                                relation id, as TacitBlocksV2's constructor takes and derives them
//! tacit-node-v2 forced FILE                      reads posted bytes (hex in FILE) as the block program does: the header, the spend's
//!                                                public values, the proof's size and whether a block may take them
//! tacit-node-v2 native INPUT OUT                 runs the block program natively on a block's input (`BlockIn` bytes in INPUT) and
//!                                                writes OUT as a prover command does: a stand-in proof (SHA-256 of the input) and the
//!                                                public values, each a 0x-hex line
//!
//! TACIT_NODE_RELATION names the spend relation: `spend` (the default, the Plonky3 relation) or, in a build with the `sham` feature
//! (tests only), `checked` or `sham`.

use serde_json::json;
use sha2::{Digest, Sha256};
use std::process::exit;
use tacit_block_v2::{self as blk, Relation, ASSETS, NO_CAP};
use tacit_node_v2::serve::{serve, Leader};
use tacit_spend_v2::relation::SpendRelation;

fn fail(msg: &str) -> ! {
    eprintln!("tacit-node-v2: {msg}");
    exit(2)
}

fn hx(b: &[u8]) -> String {
    format!("0x{}", hex::encode(b))
}

fn address(s: &str) -> [u8; 20] {
    hex::decode(s.trim_start_matches("0x")).ok().and_then(|b| b.try_into().ok()).unwrap_or_else(|| fail("an address is 20 bytes of hex"))
}

fn chain_id(s: &str) -> u64 {
    s.parse().unwrap_or_else(|_| fail("the chain id is a number"))
}

/// Each asset's cap from `ETH,TAC,DAI,WSTETH` (value units), or none.
fn caps(s: Option<&str>) -> [u64; ASSETS] {
    match s.map(str::trim).filter(|s| !s.is_empty() && *s != "none") {
        None => [NO_CAP; ASSETS],
        Some(s) => {
            let v: Vec<u64> = s.split(',').map(|x| x.trim().parse().unwrap_or_else(|_| fail("a cap is a number of value units"))).collect();
            v.try_into().unwrap_or_else(|_| fail("caps are four numbers: ETH,TAC,DAI,WSTETH"))
        }
    }
}

fn read_hex(path: &str) -> Vec<u8> {
    let text = std::fs::read_to_string(path).unwrap_or_else(|e| fail(&format!("{path}: {e}")));
    hex::decode(text.trim().trim_start_matches("0x")).unwrap_or_else(|_| fail(&format!("{path} holds hex")))
}

fn cli<R: Relation>(args: &[String]) {
    match args.first().map(String::as_str) {
        Some("serve") if args.len() == 3 => {
            let (lander, addr) = args[2].split_once('@').unwrap_or_else(|| fail("serve CHAINID LANDER@HOST:PORT"));
            let leader = Leader::<R>::new(blk::chain_binding(chain_id(&args[1]), &address(lander)), caps(std::env::var("TACIT_NODE_CAPS").ok().as_deref()));
            serve(addr, leader).unwrap_or_else(|e| fail(&e));
        }
        Some("genesis") if args.len() == 3 || args.len() == 4 => {
            let chain = blk::chain_binding(chain_id(&args[1]), &address(&args[2]));
            let s = blk::State::genesis_capped::<R>(chain, caps(args.get(3).map(String::as_str)));
            println!("{}", json!({ "chain": hx(&chain), "emptyRoot": hx(&R::zeros()[blk::TREE_DEPTH]), "state": hx(&s.digest()), "relation": hx(&R::ID), "nfGenesisRoot": hx(&blk::nf_genesis_root()) }));
        }
        Some("forced") if args.len() == 2 => {
            let p = read_hex(&args[1]);
            let f = blk::forced_parts(&p).unwrap_or_else(|| fail("not posted bytes a block reads"));
            let spend = blk::forced_spend::<R>(&p).map(|(s, _)| s);
            println!(
                "{}",
                json!({
                    "anchor": hx(&f.anchor), "asset": hx(&f.asset), "flags": f.flags,
                    "deposit": f.deposit.map(|(shares, amount, body)| json!({ "shares": shares, "amount": amount, "body": hx(&body) })),
                    "publics": f.publics.iter().map(|w| hx(w)).collect::<Vec<_>>(), "proofBytes": f.proof.1 - f.proof.0,
                    "data": hx(&f.data.to_bytes()), "spend": spend.is_some(), "keys": spend.map(|s| s.spent_keys().iter().map(|k| hx(k)).collect::<Vec<_>>()),
                    "hash": hx(&blk::payload_hash(&p)), "bytes": p.len(),
                })
            );
        }
        Some("native") if args.len() == 3 => {
            let input = std::fs::read(&args[1]).unwrap_or_else(|e| fail(&format!("{}: {e}", args[1])));
            let words = blk::run::<R>(&input).unwrap_or_else(|e| fail(&format!("no block: {e}")));
            let proof: [u8; 32] = Sha256::digest(&input).into();
            std::fs::write(&args[2], format!("{}\n{}\n", hx(&proof), hx(&words))).unwrap_or_else(|e| fail(&format!("{}: {e}", args[2])));
        }
        _ => fail("usage: tacit-node-v2 serve CHAINID LANDER@HOST:PORT | genesis CHAINID LANDER [CAPS] | forced FILE | native INPUT OUT"),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let relation = std::env::var("TACIT_NODE_RELATION").unwrap_or_else(|_| "spend".into());
    match relation.as_str() {
        "spend" => cli::<SpendRelation>(&args),
        #[cfg(feature = "sham")]
        "checked" => {
            eprintln!("tacit-node-v2: TACIT_NODE_RELATION=checked: proofs here prove nothing (tests only)");
            cli::<tacit_node_v2::sham::Checked>(&args)
        }
        #[cfg(feature = "sham")]
        "sham" => {
            eprintln!("tacit-node-v2: TACIT_NODE_RELATION=sham: proofs here prove nothing (tests only)");
            cli::<tacit_node_v2::sham::Sham>(&args)
        }
        _ => fail("TACIT_NODE_RELATION is `spend` (or, in a test build, `checked` or `sham`)"),
    }
}
